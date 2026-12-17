import type { Server } from "bun";
import { z } from "zod";
import type { AllayDeps } from "../../agent/allay";
import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { logger } from "../../shared/logging/logger";
import { jsonError } from "../../shared/lib/http";
import { clientAddress, rateKey } from "../../shared/lib/address";
import { API_ERRORS, type ApiError, apierror } from "../../shared/types/errors";
import { licenseTenant } from "../auth/caller";
import { settings } from "../settings/settings";
import { trustOf } from "../settings/trust";
import { botUrl, licenseName, sha256, statusOf } from "./billing";
import { CheckoutRefused, createCheckout } from "./card/checkout";
import { PolarFailure } from "./card/polar.client";
import { TransferRefused, transferSubscription } from "./card/transfer";
import { methodOf } from "./methods";
import { renewing, subscriptionOf } from "./payments";
import { type Plan, kindOf, plans, soloOn } from "./plans";
import { sells } from "./providers";
import { releaseAt, releaseSolo } from "./solo";
import { trialWait } from "./trial/trial";

/**
 * The site's pay page (since 6.37): `https://allay.chat/pay/<claim>/` asks the backend everything it shows, by the
 * claim code /allay link gave an operator. The code in the path is the key, as an export link's token is: it lasts 24
 * hours, reading never uses it up, and a new /allay link replaces it. Nothing here shows a secret, the payer's email,
 * a Telegram id, or a server's address, and nothing cancels a subscription: that happens in Polar's customer portal.
 *
 * - GET /api/v2/pay/{claim}: the server, its status, the plans with their prices, the license's servers, the bot's link
 * - POST /api/v2/pay/{claim}/checkout `{ plan, locale? }`: a Polar checkout, back to the page when paid
 * - POST /api/v2/pay/{claim}/release: a Solo license goes to the next player who asks
 * - POST /api/v2/pay/{claim}/transfer `{ email, order }`: a lost license's card subscription moves to this one
 */

const CLAIM = /^[A-Za-z0-9_-]{16}$/;

const failure = (code: string, message: string, statusCode: number, extra: Partial<ApiError> = {}): ApiError => ({ code, message, statusCode, ...extra });

const NOT_FOUND = failure("CLAIM_INVALID", "This link expired or never existed; run /allay link on the server again", 404);

const noStore = (response: Response) => {
  response.headers.set("Cache-Control", "no-store");
  return response;
};

const checkoutSchema = z.object({ plan: z.string().max(32), locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).optional().catch(undefined) });
const transferSchema = z.object({ email: z.string().trim().min(3).max(320).regex(/^[^\s@]+@[^\s@]+$/), order: z.string().trim().min(1).max(100) });

/** What the plans cost for this license now: Stars in the bot, euros by card; null where that way doesn't sell it now. */
const offer = async (deps: AllayDeps, license: LicenseRecord) => {
  const { billing } = deps;
  // A Solo license buys only while SOLO_PLANS is on, a blocked one nothing; one subscription at a time, as the bot.
  const sold: Plan[] = license.blocked_at || (kindOf(license) === "solo" && !soloOn()) ? [] : plans(kindOf(license));
  const busy = await renewing(billing, license);
  const stars = !!billing.bot.username && sells("stars");
  const card = !!billing.polar && sells("polar") && !busy;
  return sold.map((plan) => ({
    id: plan.id,
    days: plan.days,
    stars: stars && plan.stars !== null && !(busy && plan.subscription) ? plan.stars : null,
    eur: card && plan.eur !== null && plan.product ? plan.eur : null,
    // Since 6.37, a plan of your own from allay.toml: its names by language and about how many questions it buys.
    ...(plan.custom ? { name: plan.names ?? { en: plan.id }, questions: plan.questions ?? null } : {}),
    // Stars renew a month only; a card renews a month and a year (decision-7).
    stars_renews: plan.subscription,
    card_renews: true,
  }));
};

/** Everything the page shows, and only that. */
const view = async (deps: AllayDeps, license: LicenseRecord, code: string) => {
  const { billing } = deps;
  const known = (await deps.servers?.list(licenseTenant(license.id))) ?? [];
  const status = await statusOf(billing, license);
  const subscription = await subscriptionOf(billing, license);
  const kind = kindOf(license);
  const plans = await offer(deps, license);
  return {
    server: { name: licenseName(license, known), kind },
    status: {
      active: status.active,
      blocked: !!license.blocked_at,
      plan: status.plan,
      paid_until: status.paid_until,
      renews: status.renews,
      // How the subscription that renews it is paid, which says where it stops: the bot, or Polar's portal.
      method: subscription && license.renews ? methodOf(subscription) : null,
      quota: status.quota,
      trial: status.trial,
      // Since 6.37: a license that would start a trial but finds none fits now, and when one will, as TRIAL_BUSY says.
      trial_busy: await trialWait(billing, license),
      last_payment_at: status.last_payment_at,
      ...(status.manage_url ? { manage_url: status.manage_url } : {}),
    },
    plans,
    // A network shares one license: every server that asked on it, without its address or id.
    servers: known.map((s) => ({
      name: s.name ?? null,
      software: s.software ?? null,
      version: s.version ?? null,
      loader: s.loader ?? null,
      last_seen: s.last_seen.toISOString(),
    })),
    stars_url: botUrl(billing, code),
    card: plans.some((p) => p.eur !== null),
    // Moving a card subscription from a lost license needs Polar to check the receipt.
    transfer: !!billing.polar && !license.blocked_at,
    ...(kind === "solo" ? { solo: { bound: license.player !== undefined, release_at: releaseAt(license)?.toISOString() ?? null } } : {}),
    expires_at: license.claim_expires?.toISOString() ?? null,
  };
};

const provider = (error: unknown) => {
  logger.warn(`Pay page: Polar failed: ${String(error)}`);
  return jsonError(failure("PROVIDER_FAILED", "The card provider didn't answer; try again in a minute", 502));
};

const checkout = async (deps: AllayDeps, license: LicenseRecord, code: string, req: Request) => {
  const { billing } = deps;
  const body = checkoutSchema.safeParse(await req.json().catch(() => undefined));
  if (!body.success) return jsonError(apierror(API_ERRORS.BAD_REQUEST));
  if (!(await offer(deps, license)).some((p) => p.id === body.data.plan && p.eur !== null)) {
    return jsonError(failure("PLAN_UNAVAILABLE", "This plan can't be paid by card for this server now", 409));
  }
  const take = billing.limits.checkouts.take(license.id, billing.now().getTime());
  if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), message: "Too many checkouts for this server", retry_after: take.retryAfter });
  take.release();
  const page = `${settings.get("PAY_URL")}${code}/`;
  try {
    // Polar puts the checkout's id where {CHECKOUT_ID} stands, so the page knows the payment came from it.
    const made = await createCheckout(billing, license, body.data.plan, { successUrl: `${page}?checkout={CHECKOUT_ID}`, returnUrl: page, locale: body.data.locale });
    return Response.json({ url: made.url, expires_at: made.expires_at });
  } catch (error) {
    if (error instanceof CheckoutRefused) return jsonError(failure(error.code, "This plan can't be paid by card for this server now", error.code === "CARD_OFF" ? 503 : 409));
    return provider(error);
  }
};

const release = async (deps: AllayDeps, license: LicenseRecord) => {
  if (kindOf(license) !== "solo") return jsonError(failure("NOT_SOLO", "Only a Solo license has a player to hand on", 409));
  const done = await releaseSolo(deps.billing, license);
  if (done.kind === "wait") {
    return jsonError(failure("RELEASE_WAIT", "This Solo license went to a new player recently", 409, { retry_at: done.until.toISOString() }));
  }
  return Response.json({ released: done.kind === "released" });
};

const transfer = async (deps: AllayDeps, license: LicenseRecord, code: string, req: Request, server?: Server<undefined>) => {
  const { billing } = deps;
  const body = transferSchema.safeParse(await req.json().catch(() => undefined));
  if (!body.success) return jsonError(apierror(API_ERRORS.BAD_REQUEST));
  // A few tries an hour per license and per address: an email and an order number aren't guessed that way.
  const now = billing.now().getTime();
  for (const key of [`license:${license.id}`, `address:${rateKey(clientAddress(req, server, trustOf(settings)))}`]) {
    const take = billing.limits.transfers.take(key, now);
    if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), message: "Too many tries; try again later", retry_after: take.retryAfter });
    take.release();
  }
  try {
    await transferSubscription(billing, license, body.data);
  } catch (error) {
    if (!(error instanceof TransferRefused)) return provider(error);
    if (error.code === "NOT_FOUND") return jsonError(failure("TRANSFER_NOT_FOUND", "No card subscription matches this email and order number", 404));
    if (error.code === "CARD_OFF") return jsonError(failure("CARD_OFF", "Card payments aren't set up on this backend", 503));
    return jsonError(failure(`TRANSFER_${error.code}`, "This subscription can't move to this server", 409));
  }
  const moved = await billing.licenses.get(license.id);
  return Response.json({ transferred: true, ...(await view(deps, moved ?? license, code)) });
};

export const handlePay = (deps: AllayDeps) => async (req: Request & { params?: { claim?: string } }, server?: Server<undefined>): Promise<Response> => {
  const { billing } = deps;
  const code = req.params?.claim ?? "";
  const action = new URL(req.url).pathname.split("/")[5] ?? "";
  if (req.method !== (action ? "POST" : "GET")) return jsonError(apierror(API_ERRORS.METHOD_NOT_SUPPORTED));
  if (!billing.enabled || !CLAIM.test(code)) return noStore(jsonError(NOT_FOUND));
  const license = await billing.licenses.byClaim(sha256(code), billing.now());
  if (!license || license.revoked_at) return noStore(jsonError(NOT_FOUND));
  if (action === "checkout") return noStore(await checkout(deps, license, code, req));
  if (action === "release") return noStore(await release(deps, license));
  if (action === "transfer") return noStore(await transfer(deps, license, code, req, server));
  return noStore(Response.json(await view(deps, license, code)));
};
