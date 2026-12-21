import { type ByokProvider, OPENROUTER_URL, openrouterToken } from "../../infrastructure/providers/openrouter/openrouter.client";
import { API_ERRORS, ApiFailure, apierror } from "../../shared/types/errors";
import type { QuotaNote, RunPayer } from "../../agent/allay";
import { type Billing, charge, refusal, trialOf } from "../../entities/license/lib/billing";
import { windowsOf } from "../../infrastructure/billing/licenses";
import { quotaOf } from "../../entities/license/lib/plans";
import { type TierModels, modelsOf, runningTier } from "../../entities/license/lib/tiers";
import { type Origin, mayStartTrial, startTrial } from "../../entities/license/lib/trial/trial";
import { checkUrl, guardedFetch, preflight } from "../../entities/license/lib/byok";
import { type Caller, licenseTenant } from "../../entities/license/lib/caller";
import type { Take } from "../../entities/license/lib/limits";

/** The provider block of a v2 request; the key itself comes in a header. */
export interface ProviderBlock {
  base_url?: string;
  model?: string;
  search_model?: string;
}

/** Who pays for a run that may start: its provider (none means the backend's), where its costs go, and its slot to give back. */
export interface Admission {
  provider?: ByokProvider;
  /** The plugin's model on the backend's own key: honored only with billing off. */
  model?: string;
  /** Since 7.0: the tier a license's money buys now; the run takes its models and pays from its windows. */
  tier?: TierModels;
  spend?: (usd: number) => void;
  /** A hosted license's limit once the run's costs landed (since 7.0). */
  quota?: () => Promise<QuotaNote>;
  /**
   * Since 7.0 (TASK-16): a place in work for a question on a license's money, which may mean a wait in its server's
   * line. [waiting] hears its place in line once it starts to wait; [signal] takes it out. Undefined means the place is
   * there, and a failure means the run must not start. Absent: nothing to wait for (BYOK, self-hosted).
   */
  enter?: (signal?: AbortSignal, waiting?: (position: number) => void) => Promise<ApiFailure | undefined>;
  /** Gives back whatever the run holds, a place in line too; safe to call more than once. */
  release: () => void;
  /** Who pays, as the statistics name it. */
  payer: RunPayer;
}

const nothing = () => {};

const limited = (take: Take): ApiFailure | undefined =>
  take.ok ? undefined : new ApiFailure({ ...apierror(API_ERRORS.RATE_LIMITED), retry_after: take.retryAfter });

/** The server's own key, from X-Provider-Key with the body's block, or the v1 X-OpenRouter-Token. */
const byokOf = (headers: Headers, block?: ProviderBlock): ByokProvider | undefined => {
  const key = headers.get("X-Provider-Key")?.trim();
  if (key) {
    return {
      baseURL: block?.base_url?.trim() || OPENROUTER_URL,
      apiKey: key,
      model: block?.model?.trim() || undefined,
      searchModel: block?.search_model?.trim() || undefined,
    };
  }
  const token = headers.get("X-OpenRouter-Token")?.trim();
  return token ? openrouterToken(token) : undefined;
};

/** Takes from each limiter in turn; a refusal gives back what the earlier ones took. */
const takeAll = (takes: Array<() => Take>): { ok: true; release: () => void } | { ok: false; error: ApiFailure } => {
  const taken: Array<() => void> = [];
  for (const take of takes) {
    const result = take();
    if (!result.ok) {
      for (const release of taken) release();
      return { ok: false, error: limited(result)! };
    }
    taken.push(result.release);
  }
  return { ok: true, release: () => taken.forEach((release) => release()) };
};

/**
 * Decides who pays before a run starts, for a caller `identify` already let in. A server's own key wins; without one,
 * a backend with billing on wants the caller's license to have money left, and a self-hosted one runs everyone on its
 * own key, as before 5.0. A new license's first question on our models starts its trial (since 7.0), which [origin]
 * tells apart from servers that had one. Limits count per tenant, never per anything the request body claims, except
 * that a license's questions count per [serverId] too, so a network's servers don't wait on each other. Since 7.0
 * (TASK-16) a hosted question past its server's rate is refused here, and one past its places waits in `enter`.
 */
export const admit = async (
  billing: Billing,
  headers: Headers,
  block: ProviderBlock | undefined,
  caller: Caller,
  origin?: Origin,
  serverId = "",
): Promise<{ ok: true; admission: Admission } | { ok: false; error: ApiFailure }> => {
  const byok = byokOf(headers, block);
  const license = caller.license;
  // A blocked server is blocked whoever pays: its own key doesn't buy its way past an operator's decision.
  if (billing.enabled && (!license || license.blocked_at)) return { ok: false, error: new ApiFailure(apierror(license ? API_ERRORS.SUBSCRIPTION_INACTIVE : API_ERRORS.LICENSE_REQUIRED)) };
  if (byok) {
    let release = nothing;
    if (billing.enabled) {
      const rejected = await checkUrl(byok.baseURL, billing.net);
      if (rejected) return { ok: false, error: rejected };
      // Every later request to that host goes through the same check, without redirects: no way into our network.
      byok.fetch = guardedFetch(billing.net);
      // Before the check, which calls the provider: a server over its limit shouldn't make us call anyone.
      const now = billing.now().getTime();
      const took = takeAll([() => billing.limits.byok.take(caller.tenant, now), () => billing.limits.byokTotal.take("all", now)]);
      if (!took.ok) return took;
      release = took.release;
    }
    const failure = await preflight(byok, billing.net);
    if (failure) {
      release();
      return { ok: false, error: failure };
    }
    return { ok: true, admission: { provider: byok, release, payer: { kind: "byok" } } };
  }
  // A self-hosted backend serves its own servers, so their plugin may pick a model per player; a hosted one keeps its own.
  if (!billing.enabled) return { ok: true, admission: { release: nothing, payer: { kind: "self" }, ...(block?.model?.trim() ? { model: block.model.trim() } : {}) } };

  let paying = license!;
  let grants = await windowsOf(billing.licenses, paying);
  if (origin && (await mayStartTrial(billing, paying, grants))) {
    const started = await startTrial(billing, paying, origin);
    if (!started.ok) {
      return { ok: false, error: new ApiFailure({ ...apierror(API_ERRORS.TRIAL_BUSY), ...(started.retryAt ? { retry_at: started.retryAt.toISOString() } : {}) }) };
    }
    paying = (await billing.licenses.get(paying.id)) ?? paying;
    grants = await windowsOf(billing.licenses, paying);
  }
  const now = billing.now();
  const refused = refusal(quotaOf(grants, now), trialOf(paying, grants, now));
  if (refused) return { ok: false, error: refused };
  // A license that runs on a trial alone takes one of the trials' shared slots too.
  const trial = grants.filter((g) => g.starts <= now && now < g.ends && g.spent < g.budget).every((g) => g.trial);
  const tenant = licenseTenant(paying.id);
  const rate = billing.limits.hostedRate.take(`${tenant}\n${serverId}`, now.getTime());
  if (!rate.ok) return { ok: false, error: limited(rate)! };
  rate.release();
  const held: Array<() => void> = [];
  // A trial's shared slot is taken at once, as before 7.0: a trial that can't answer now hears it before any wait.
  if (trial) {
    const slot = billing.limits.trial.take("all", now.getTime());
    if (!slot.ok) return { ok: false, error: limited(slot)! };
    held.push(slot.release);
  }
  const leaving = new AbortController();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    leaving.abort();
    for (const give of held) give();
  };
  const enter = async (signal?: AbortSignal, waiting?: (position: number) => void): Promise<ApiFailure | undefined> => {
    const stop = signal ? AbortSignal.any([signal, leaving.signal]) : leaving.signal;
    const entered = await billing.limits.line.enter(tenant, serverId, stop, waiting);
    if (!entered.ok) return entered.reason === "cancelled" ? new ApiFailure(apierror(API_ERRORS.CANCELLED)) : new ApiFailure({ ...apierror(API_ERRORS.LINE_BUSY), retry_after: 10 });
    if (released) {
      entered.release();
      return new ApiFailure(apierror(API_ERRORS.CANCELLED));
    }
    held.push(entered.release);
    return undefined;
  };
  // The best tier with money left: an Advanced month runs on its model until it's spent, then on Basic money if any.
  const tier = runningTier(grants, now);
  // Charges land one after another, so the limit `done` reports counts every one of them.
  let charged: Promise<unknown> = Promise.resolve();
  return {
    ok: true,
    admission: {
      enter,
      release,
      payer: { kind: "license", id: paying.id },
      tier: modelsOf(tier),
      spend: (usd) => {
        if (usd > 0) charged = charged.then(() => charge(billing, paying, usd, tier.id));
      },
      quota: async () => {
        await charged;
        const windows = await windowsOf(billing.licenses, paying);
        const at = billing.now();
        return { used_percent: quotaOf(windows, at).usedPercent, trial: trialOf(paying, windows, at) !== null };
      },
    },
  };
};

/** Logs who pays without the key or the license secret. */
export const payer = (admission: Admission) =>
  admission.provider
    ? `own key at ${new URL(admission.provider.baseURL).host}`
    : admission.spend
      ? "subscription"
      : `backend key${admission.model ? ` with ${admission.model}` : ""}`;
