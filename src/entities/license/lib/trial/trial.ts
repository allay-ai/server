import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { type GrantRecord, type LicenseRecord, windowsOf } from "../../../../infrastructure/billing/licenses";
import type { PrintRecord, PrintStore } from "../../../../infrastructure/billing/prints";
import type { ServerDirectory } from "../../../../infrastructure/servers/servers";
import { rateKey } from "../../../../shared/lib/address";
import { logger } from "../../../../shared/logging/logger";
import { settings } from "../../../../shared/infra/settings/settings";
import type { Billing } from "../billing";
import { type Described, type Print, type ScoreConfig, printOf, score, wordsOf } from "./score";

/** The vault label of the key that hashes trial addresses. */
export const TRIAL_ADDRESS_LABEL = "allay-trial-address-v1";

const DAY = 86_400_000;

/** What trials need besides the licenses: the servers' fingerprints, and how an address becomes one. */
export interface Trials {
  prints: PrintStore;
  /** HMAC of an IPv4 address or an IPv6 /64; undefined for anything that isn't an address. */
  address(ip: string): string | undefined;
}

export const trialsWith = (key: Buffer | string, prints: PrintStore): Trials => ({
  prints,
  address: (ip) => {
    const bare = ip.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
    if (!isIP(bare)) return undefined;
    return createHmac("sha256", key).update(rateKey(bare)).digest("hex").slice(0, 32);
  },
});

/** Where a question came from: its address, and what its server said about itself when it registered. */
export interface Origin {
  address: string;
  /** Read only when a trial may start, which is once per license. */
  server: () => Promise<Described>;
}

export const trialOn = () => settings.get("TRIAL_BUDGET") > 0;

export const scoreConfig = (): ScoreConfig => ({
  commonWords: wordsOf(settings.get("TRIAL_COMMON_WORDS") ?? ""),
  defaultMotds: (settings.get("TRIAL_DEFAULT_MOTDS") ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
  defaultMaxPlayers: settings.get("TRIAL_DEFAULT_MAX_PLAYERS"),
  lanMaxPlayers: settings.get("TRIAL_LAN_MAX_PLAYERS"),
  minLength: settings.get("TRIAL_MIN_LENGTH"),
  high: settings.get("TRIAL_SIMILAR_HIGH"),
  low: settings.get("TRIAL_SIMILAR_LOW"),
  nameHigh: settings.get("TRIAL_NAME_POINTS"),
  nameLow: settings.get("TRIAL_NAME_PARTIAL_POINTS"),
  motdHigh: settings.get("TRIAL_MOTD_POINTS"),
  motdLow: settings.get("TRIAL_MOTD_PARTIAL_POINTS"),
  players: settings.get("TRIAL_PLAYERS_POINTS"),
  match: settings.get("TRIAL_MATCH_SCORE"),
});

/** The trials' shared windows, newest first in size: the last 24 hours, 7 days, and 30 days. */
export const trialWindows = () => [
  { days: 1, cap: settings.get("TRIAL_WINDOW_DAY") },
  { days: 7, cap: settings.get("TRIAL_WINDOW_WEEK") },
  { days: 30, cap: settings.get("TRIAL_WINDOW_MONTH") },
];

const LONGEST = 30 * DAY;

/**
 * What a trial holds against the windows at [at]: all of its budget while it runs (so a trial already given always
 * runs to its end), only what it spent once it ended (the rest goes back). A run's overshoot counts too.
 */
const held = (grant: GrantRecord, at: number) => (grant.ends.getTime() > at ? Math.max(grant.budget, grant.spent) : grant.spent);

/** How much of each window the trials take at [at]; a trial counts in the windows that hold its start. */
export const windowUse = (trials: GrantRecord[], at: number) =>
  trialWindows().map((window) => ({
    ...window,
    used: trials.filter((g) => g.starts.getTime() > at - window.days * DAY && g.starts.getTime() <= at).reduce((sum, g) => sum + held(g, at), 0),
  }));

const fits = (trials: GrantRecord[], size: number, at: number) => windowUse(trials, at).every((w) => w.used + size <= w.cap + 1e-9);

/**
 * When a new trial of [size] fits every window: now, the first moment an older trial leaves a window or ends with
 * money left, or null when it never will (a window smaller than one trial).
 */
export const fitsAt = (trials: GrantRecord[], size: number, now: Date): Date | null => {
  const at = now.getTime();
  if (fits(trials, size, at)) return now;
  const moments = new Set<number>();
  for (const grant of trials) {
    for (const window of trialWindows()) moments.add(grant.starts.getTime() + window.days * DAY);
    if (grant.ends.getTime() > at) moments.add(grant.ends.getTime());
  }
  for (const moment of [...moments].filter((m) => m > at).sort((a, b) => a - b)) {
    if (fits(trials, size, moment)) return new Date(moment);
  }
  return null;
};

/** Trials start one at a time, so two first questions can't both take the last room in a window. */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
};

/**
 * The fingerprint that makes [print] the same server: the same address at once, else the best score past the mark.
 * [by] says which: a name and a MOTD are public in server lists, so only an address shares what's left of a trial.
 */
const recognise = async (prints: PrintStore, address: string | undefined, print: Print, config: ScoreConfig, now: Date): Promise<{ print: PrintRecord; by: "address" | "name" } | null> => {
  if (address) {
    const same = await prints.byAddress(address, now);
    if (same) return { print: same, by: "address" };
  }
  if (!print.name && !print.motd) return null;
  let best: { print: PrintRecord; points: number } | null = null;
  for (const known of await prints.scored(now)) {
    const points = score(print, known, config);
    if (points >= config.match && (!best || points > best.points)) best = { print: known, points };
  }
  return best ? { print: best.print, by: "name" } : null;
};

export type TrialStart = { ok: true } | { ok: false; retryAt: Date | null };

/**
 * A license's first question on our models: it joins the trial of the server it's recognised as, or gets a trial of
 * its own if one fits every shared window, or hears when to come back. Neither the fingerprint nor the score reach
 * the log.
 */
export const startTrial = (billing: Billing, license: LicenseRecord, origin: Origin): Promise<TrialStart> =>
  serial(async () => {
    const fresh = await billing.licenses.get(license.id);
    if (!fresh || fresh.trial_grant) return { ok: true };
    const now = billing.now();
    const config = scoreConfig();
    const address = billing.trials.address(origin.address);
    const described = await origin.server().catch(() => ({}) as Described);
    const print = printOf({ ...described, max_players: described.max_players ?? fresh.max_players }, config);
    const known = await recognise(billing.trials.prints, address, print, config, now);
    if (known?.by === "address") {
      await billing.licenses.update(license.id, { trial_grant: known.print.grant });
      await billing.trials.prints.add({ license: license.id, grant: known.print.grant, ...(address ? { address } : {}), ...print, at: now });
      logger.info(`License ${license.id} shares the trial of a server it was recognised as`);
      return { ok: true };
    }
    if (known) {
      // The owner's call (TASK-11, Q2): a name and a MOTD anyone can copy don't reach another server's trial. The server
      // gets none of its own either: a trial that ended as it began, without money, so it counts in no window. An admin
      // gives a trial by hand when scoring was wrong.
      const none = await billing.licenses.grant(license.id, { budget: 0, starts: now, ends: now, trial: true });
      await billing.licenses.update(license.id, { trial_grant: none.id });
      await billing.trials.prints.add({ license: license.id, grant: none.id, ...(address ? { address } : {}), ...print, at: now });
      logger.info(`License ${license.id} gets no trial: its server was recognised by name`);
      return { ok: true };
    }
    const size = settings.get("TRIAL_BUDGET");
    const recent = await billing.licenses.trialGrants(new Date(now.getTime() - LONGEST));
    const when = fitsAt(recent, size, now);
    if (!when || when.getTime() > now.getTime()) return { ok: false, retryAt: when };
    const grant = await billing.licenses.grant(license.id, { budget: size, starts: now, ends: new Date(now.getTime() + settings.get("TRIAL_DAYS") * DAY), trial: true });
    await billing.licenses.update(license.id, { trial_grant: grant.id });
    await billing.trials.prints.add({ license: license.id, grant: grant.id, ...(address ? { address } : {}), ...print, at: now });
    logger.info(`License ${license.id} starts a trial`);
    return { ok: true };
  });

/**
 * A trial an admin gives by hand, for a server that scoring mistook for another: no scoring, no fingerprint, and no
 * check of the windows, but it counts against them like any other.
 */
export const grantTrial = (billing: Billing, license: LicenseRecord, usd = settings.get("TRIAL_BUDGET"), days = settings.get("TRIAL_DAYS")) =>
  serial(async () => {
    const now = billing.now();
    const grant = await billing.licenses.grant(license.id, { budget: usd, starts: now, ends: new Date(now.getTime() + days * DAY), trial: true });
    await billing.licenses.update(license.id, { trial_grant: grant.id });
    return grant;
  });

/** Whether this license may still get a trial: never had one, never paid, never had a budget. */
export const mayStartTrial = async (billing: Billing, license: LicenseRecord, grants: GrantRecord[]) =>
  trialOn() &&
  !license.trial_grant &&
  grants.length === 0 &&
  (await billing.licenses.payments({ license: license.id, limit: 1 })).length === 0;

/**
 * When a license that may still start a trial would get one (since 7.0, for the site's pay page): null when it may
 * not or a trial fits now, else `retry_at` as `TRIAL_BUSY` would say it, null when no trial ever fits the windows.
 * A server recognised as one that had a trial shares that one instead, which only its first question can tell.
 */
export const trialWait = async (billing: Billing, license: LicenseRecord): Promise<{ retry_at: string | null } | null> => {
  if (license.blocked_at || !(await mayStartTrial(billing, license, await windowsOf(billing.licenses, license)))) return null;
  const now = billing.now();
  const when = fitsAt(await billing.licenses.trialGrants(new Date(now.getTime() - LONGEST)), settings.get("TRIAL_BUDGET"), now);
  if (when && when.getTime() <= now.getTime()) return null;
  return { retry_at: when?.toISOString() ?? null };
};

/** What a license's server said about itself: the server the question names, else its newest with a name or MOTD. */
export const describedOf = async (servers: ServerDirectory | undefined, tenant: string, serverId?: string): Promise<Described> => {
  const known = (await servers?.list(tenant)) ?? [];
  const server = known.find((s) => serverId !== undefined && s.server_id === serverId) ?? known.find((s) => s.name || s.motd) ?? known[0];
  if (!server) return {};
  return {
    ...(server.name ? { name: server.name } : {}),
    ...(server.motd ? { motd: server.motd } : {}),
    ...(server.max_players ? { max_players: server.max_players } : {}),
    ...(server.side ? { side: server.side } : {}),
  };
};

/** The trials' windows as the panel shows them, with when a new trial would fit. */
export const trialPressure = async (billing: Billing) => {
  const now = billing.now();
  const recent = await billing.licenses.trialGrants(new Date(now.getTime() - LONGEST));
  const size = settings.get("TRIAL_BUDGET");
  const next = trialOn() ? fitsAt(recent, size, now) : null;
  return {
    on: trialOn(),
    budget: size,
    days: settings.get("TRIAL_DAYS"),
    windows: windowUse(recent, now.getTime()).map((w) => ({ days: w.days, cap: w.cap, used: Math.round(w.used * 1_000_000) / 1_000_000 })),
    active: recent.filter((g) => g.ends > now && g.spent < g.budget).length,
    started: recent.length,
    fits_at: next ? next.toISOString() : null,
  };
};
