import type { Server } from "bun";
import { z } from "zod";
import type { AllayDeps } from "../../agent/allay";
import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { logger } from "../../shared/logging/logger";
import { jsonError } from "../../shared/lib/http";
import { clientAddress, fromProxy, rateKey } from "../../shared/lib/address";
import { API_ERRORS, type ApiError, apierror } from "../../shared/types/errors";
import { licenseTenant } from "../../entities/license/lib/caller";
import type { Limiter } from "../../entities/license/lib/limits";
import { settings } from "../../shared/infra/settings/settings";
import { trustOf } from "../../shared/infra/settings/trust";
import { botUrl, licenseName, sha256 } from "../../entities/license/lib/billing";
import { STARS_ONLY, accountOf, countryOf } from "./account";
import { CheckoutRefused, createCheckout, createTopupCheckout } from "./card/checkout";
import { PolarFailure } from "../../infrastructure/polar/polar.client";
import { ORDER_ID, TransferRefused, emailKey, transferSubscription } from "./card/transfer";
import { type Plan, kindOf } from "../../entities/license/lib/plans";
import { resolvePlan } from "./offers";
import { type Checked, checkPromo, eurWith, promoView, redeemGift } from "./promos";
import { tiers } from "../../entities/license/lib/tiers";
import type { PromoRecord } from "../../infrastructure/billing/commerce";
import { releaseAt, releaseSolo } from "./solo";
import { trialWait } from "../../entities/license/lib/trial/trial";

/**
 * The pay page's API (since 7.0), by the claim code /allay link gave an operator. allay.chat sends
 * `https://allay.chat/pay/<claim>/` on to the server control panel, which reads the same view through `/api/panel/billing`. The code in the path is the key, as an export link's token is: it lasts 24
 * hours, reading never uses it up, and a new /allay link replaces it. Nothing here shows a secret, the payer's email,
 * a Telegram id, or a server's address, and nothing cancels a subscription: that happens in Polar's customer portal.
 *
 * - GET /api/v2/pay/{claim}: the server, its status, the plans with their prices, the license's servers, the bot's link
 * - POST /api/v2/pay/{claim}/checkout `{ plan, locale? }`: a Polar checkout, back to the page when paid; since 7.0
 *   `{ topup: <euros>, locale? }` a top-up's (TASK-10.6)
 * - POST /api/v2/pay/{claim}/release: a Solo license goes to the next player who asks
 * - POST /api/v2/pay/{claim}/transfer `{ email, order }`: a lost license's card subscription moves to this one
 * - Since 7.0: `GET …?promo=<code>` prices the plans with a promo code, `checkout` takes `promo`, and
 *   POST /api/v2/pay/{claim}/redeem `{ promo }` redeems a gift code. Personal offers come among the plans.
 */

/** A claim code: 12 random bytes, base64url. */
export const CLAIM = /^[A-Za-z0-9_-]{16}$/;

/**
 * Where a visitor comes in (since 7.0, TASK-10.7): the pay page by the claim code in its path, or the server's cabinet by
 * its session. Both reach the same license and the same actions; only the page a checkout comes back to differs, and
 * only the pay page holds a code for the bot's link.
 */
export interface Door {
  /** The page a checkout returns to. */
  page: string;
  /** The pay page's claim code; the cabinet has none and asks for a Stars invoice link instead (POST /api/panel/billing/stars). */
  code?: string;
}

/** The pay page's door for [code]. */
const payDoor = (code: string): Door => ({ page: `${settings.get("PAY_URL")}${code}/`, code });

const failure = (code: string, message: string, statusCode: number, extra: Partial<ApiError> = {}): ApiError => ({ code, message, statusCode, ...extra });

const NOT_FOUND = failure("CLAIM_INVALID", "This link expired or never existed; run /allay link on the server again", 404);

const noStore = (response: Response) => {
  response.headers.set("Cache-Control", "no-store");
  return response;
};

const checkoutSchema = z.object({
  plan: z.string().max(40).optional(),
  /** Since 7.0 (TASK-10.6): a top-up of this many euros instead of a plan. */
  topup: z.number().positive().max(100_000).optional(),
  locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).optional().catch(undefined),
  promo: z.string().trim().min(1).max(40).optional(),
});
const redeemSchema = z.object({ promo: z.string().trim().min(1).max(40) });
const transferSchema = z.object({ email: z.string().trim().min(3).max(320).regex(/^[^\s@]+@[^\s@]+$/), order: z.string().trim().regex(ORDER_ID) });

/** A code someone tried on the page, a few an hour per license and per address: codes aren't guessed one by one. */
export const tryPromo = async (deps: AllayDeps, license: LicenseRecord, code: string, req: Request, server?: Server<undefined>, plan?: Plan): Promise<Checked | Response> => {
  const { billing } = deps;
  const now = billing.now().getTime();
  for (const key of [`license:${license.id}`, `address:${rateKey(clientAddress(req, server, trustOf(settings)))}`]) {
    const take = billing.limits.promos.take(key, now);
    if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), message: "Too many promo codes tried; try again later", retry_after: take.retryAfter });
    take.release();
  }
  return checkPromo(billing, code, license, plan);
};

/** Everything the page shows, and only that. A [promo] the page asked about prices the plans and says what it does. */
export const view = async (deps: AllayDeps, license: LicenseRecord, door: Door, promo?: Checked & { code: string }, country?: string) => {
  const { billing } = deps;
  const known = (await deps.servers?.list(licenseTenant(license.id))) ?? [];
  const kind = kindOf(license);
  const valid = promo?.ok ? promo.promo : undefined;
  // Since 7.0 (TASK-10.4): the same account the plugin's GET /api/v2/license and the bot read.
  const account = await accountOf(billing, license, { promo: valid, country });
  const { status, plans } = account;
  return {
    server: { name: licenseName(license, known), kind },
    // Since 7.0: the tiers the plans buy, the best last, and the one this license's questions run on now.
    tiers: tiers()
      .filter((tier) => plans.some((plan) => plan.tier === tier.id))
      .map((tier) => ({ id: tier.id, rank: tier.rank, name: tier.names })),
    ...(promo ? { promo: promo.ok ? { valid: true, ...promoView(promo.promo) } : { valid: false, code: promo.code, problem: promo.problem } } : {}),
    status: {
      active: status.active,
      blocked: !!license.blocked_at,
      plan: status.plan,
      paid_until: status.paid_until,
      renews: status.renews,
      // How the subscription that renews it is paid, which says where it stops: the bot, or Polar's portal.
      method: account.method,
      quota: status.quota,
      trial: status.trial,
      // Since 7.0: a license that would start a trial but finds none fits now, and when one will, as TRIAL_BUSY says.
      trial_busy: await trialWait(billing, license),
      tier: account.tier,
      // Since 7.0 (TASK-10.5): a switch's bonus open now, “+N %” on top of the plan's limit.
      bonus_percent: account.bonus_percent,
      // Since 7.0 (TASK-10.6): the top-ups' money left, “+N %” on top of the plan's limit.
      topup_percent: account.topup_percent,
      trial_ends_at: account.trial_ends_at,
      last_payment_at: status.last_payment_at,
      ...(status.manage_url ? { manage_url: status.manage_url } : {}),
    },
    plans,
    // Since 7.0: top-ups as “+N % to the limit”, and the ways to pay, the default first (RU and BY: Stars only).
    topups: account.topups,
    methods: account.methods,
    method_default: account.method_default,
    // A network shares one license: every server that asked on it, without its address or id.
    servers: known.map((s) => ({
      name: s.name ?? null,
      software: s.software ?? null,
      version: s.version ?? null,
      loader: s.loader ?? null,
      last_seen: s.last_seen.toISOString(),
    })),
    // A discount code rides along to the bot, which prices its invoices with it (the start parameter: the claim, then the code).
    // The cabinet keeps no code: its Stars buttons ask POST /api/panel/billing/stars for an invoice link (TASK-10.12).
    stars_url: door.code ? botUrl(billing, valid && valid.kind !== "gift" ? `${door.code}${valid.code}` : door.code) : null,
    // Since 7.0: whether a Telegram account manages the server in the bot, never which one.
    in_bot: license.telegram_user_id !== undefined,
    card: plans.some((p) => p.eur !== null),
    // Moving a card subscription from a lost license needs Polar to check the receipt.
    transfer: !!billing.polar && !license.blocked_at,
    ...(kind === "solo" ? { solo: { bound: license.player !== undefined, release_at: releaseAt(license)?.toISOString() ?? null } } : {}),
    expires_at: door.code ? (license.claim_expires?.toISOString() ?? null) : null,
  };
};

const provider = (error: unknown) => {
  logger.warn(`Pay page: Polar failed: ${String(error)}`);
  return jsonError(failure("PROVIDER_FAILED", "The card provider didn't answer; try again in a minute", 502));
};

export const checkout = async (deps: AllayDeps, license: LicenseRecord, door: Door, req: Request, server?: Server<undefined>) => {
  const { billing } = deps;
  const body = checkoutSchema.safeParse(await req.json().catch(() => undefined));
  if (!body.success || (body.data.plan === undefined) === (body.data.topup === undefined)) return jsonError(apierror(API_ERRORS.BAD_REQUEST));
  // RU and BY see no card (decision-10); the page hides it, and a checkout asked for directly is refused too. Only
  // Cloudflare's country counts here, never the page's own `?country=`, which anyone sets (TASK-11).
  const country = countryOf(fromProxy(req, server, trustOf(settings), "cf-ipcountry"));
  if (country && STARS_ONLY.has(country)) return jsonError(failure("CARD_OFF", "Card payments aren't available in this country", 409));
  if (body.data.topup !== undefined) return topup(deps, license, door, body.data.topup, body.data.locale);
  if (!(await accountOf(billing, license)).plans.some((p) => p.id === body.data.plan && p.eur !== null)) {
    return jsonError(failure("PLAN_UNAVAILABLE", "This plan can't be paid by card for this server now", 409));
  }
  const plan = await resolvePlan(billing, body.data.plan!);
  let promo: PromoRecord | undefined;
  if (body.data.promo) {
    const checked = await tryPromo(deps, license, body.data.promo, req, server, plan);
    if (checked instanceof Response) return checked;
    if (!checked.ok || eurWith(plan!, checked.promo) === null) return jsonError(failure("PROMO_INVALID", "This promo code doesn't lower this plan by card", 409, { problem: checked.ok ? "plan" : checked.problem }));
    promo = checked.promo;
  }
  const take = billing.limits.checkouts.take(license.id, billing.now().getTime());
  if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), message: "Too many checkouts for this server", retry_after: take.retryAfter });
  take.release();
  const { page } = door;
  try {
    // Polar puts the checkout's id where {CHECKOUT_ID} stands, so the page knows the payment came from it.
    const made = await createCheckout(billing, license, plan, { successUrl: `${page}?checkout={CHECKOUT_ID}`, returnUrl: page, locale: body.data.locale, promo });
    return Response.json({ url: made.url, expires_at: made.expires_at });
  } catch (error) {
    if (error instanceof CheckoutRefused) return jsonError(failure(error.code, "This plan can't be paid by card for this server now", error.code === "CARD_OFF" ? 503 : 409));
    return provider(error);
  }
};

const TOPUP_REFUSED: Record<string, string> = {
  CARD_OFF: "Card payments aren't set up on this backend",
  LICENSE_BLOCKED: "This server can't buy a top-up now",
  TOPUP_NO_PLAN: "A top-up goes on top of a paid plan; this server has none running",
  TOPUP_AMOUNT: "This amount isn't a top-up this backend sells",
  TOPUP_LIMIT: "This server topped up as much as 30 days allow",
};

/** A card top-up (since 7.0, TASK-10.6): a checkout for [eur], back to the page when paid. */
const topup = async (deps: AllayDeps, license: LicenseRecord, door: Door, eur: number, locale?: string) => {
  const { billing } = deps;
  const take = billing.limits.checkouts.take(license.id, billing.now().getTime());
  if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), message: "Too many checkouts for this server", retry_after: take.retryAfter });
  take.release();
  const { page } = door;
  try {
    const made = await createTopupCheckout(billing, license, eur, { successUrl: `${page}?checkout={CHECKOUT_ID}`, returnUrl: page, locale });
    return Response.json({ url: made.url, expires_at: made.expires_at });
  } catch (error) {
    if (error instanceof CheckoutRefused) return jsonError(failure(error.code, TOPUP_REFUSED[error.code] ?? "This top-up can't be paid now", error.code === "CARD_OFF" ? 503 : 409));
    return provider(error);
  }
};

/** A gift code (since 7.0): its days and budget go to this license at once, without a payment. */
export const redeem = async (deps: AllayDeps, license: LicenseRecord, door: Door, req: Request, server?: Server<undefined>) => {
  const body = redeemSchema.safeParse(await req.json().catch(() => undefined));
  if (!body.success) return jsonError(apierror(API_ERRORS.BAD_REQUEST));
  if (license.blocked_at) return jsonError(failure("LICENSE_BLOCKED", "This server can't take a gift now", 409));
  const checked = await tryPromo(deps, license, body.data.promo, req, server);
  if (checked instanceof Response) return checked;
  if (!checked.ok) return jsonError(failure("PROMO_INVALID", "This promo code doesn't work for this server", 409, { problem: checked.problem }));
  if (checked.promo.kind !== "gift") return jsonError(failure("PROMO_NOT_GIFT", "This promo code lowers a price; pick a plan to use it", 409));
  const done = await redeemGift(deps.billing, body.data.promo, license);
  if (!done.ok) return jsonError(failure("PROMO_INVALID", "This promo code doesn't work for this server", 409, { problem: done.problem }));
  const fresh = (await deps.billing.licenses.get(license.id)) ?? license;
  return Response.json({ redeemed: true, ...(await view(deps, fresh, door)) });
};

export const release = async (deps: AllayDeps, license: LicenseRecord) => {
  if (kindOf(license) !== "solo") return jsonError(failure("NOT_SOLO", "Only a Solo license has a player to hand on", 409));
  const done = await releaseSolo(deps.billing, license);
  if (done.kind === "wait") {
    return jsonError(failure("RELEASE_WAIT", "This Solo license went to a new player recently", 409, { retry_at: done.until.toISOString() }));
  }
  return Response.json({ released: done.kind === "released" });
};

export const transfer = async (deps: AllayDeps, license: LicenseRecord, door: Door, req: Request, server?: Server<undefined>) => {
  const { billing } = deps;
  const body = transferSchema.safeParse(await req.json().catch(() => undefined));
  if (!body.success) return jsonError(apierror(API_ERRORS.BAD_REQUEST));
  // A few tries an hour per license and per address: an email and an order id aren't guessed that way.
  const now = billing.now().getTime();
  // And a few a day per payer's email, however many licenses and addresses ask (TASK-11).
  const tries: Array<[Limiter, string]> = [
    [billing.limits.transfers, `license:${license.id}`],
    [billing.limits.transfers, `address:${rateKey(clientAddress(req, server, trustOf(settings)))}`],
    [billing.limits.transferEmails, sha256(emailKey(body.data.email))],
  ];
  for (const [limiter, key] of tries) {
    const take = limiter.take(key, now);
    if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), message: "Too many tries; try again later", retry_after: take.retryAfter });
    take.release();
  }
  try {
    await transferSubscription(billing, license, body.data);
  } catch (error) {
    if (!(error instanceof TransferRefused)) return provider(error);
    if (error.code === "NOT_FOUND") return jsonError(failure("TRANSFER_NOT_FOUND", "No card subscription matches this email and order number", 404));
    if (error.code === "CARD_OFF") return jsonError(failure("CARD_OFF", "Card payments aren't set up on this backend", 503));
    if (error.code === "RELEASE_WAIT" && error.until) {
      return jsonError(failure("TRANSFER_RELEASE_WAIT", "This Solo license went to a new player recently", 409, { retry_at: error.until.toISOString() }));
    }
    return jsonError(failure(`TRANSFER_${error.code}`, "This subscription can't move to this server", 409));
  }
  const moved = await billing.licenses.get(license.id);
  return Response.json({ transferred: true, ...(await view(deps, moved ?? license, door)) });
};

/**
 * GET of the page: the view, priced with a promo code when the page asks (`?promo=`, a few tries an hour), the ways to
 * pay by the visitor's country: the page's own `?country=`, else Cloudflare's, from a trusted proxy only (TASK-10.4).
 */
export const read = async (deps: AllayDeps, license: LicenseRecord, door: Door, req: Request, server?: Server<undefined>) => {
  const url = new URL(req.url);
  const asked = url.searchParams.get("promo")?.trim().slice(0, 40);
  const country = countryOf(url.searchParams.get("country")) ?? countryOf(fromProxy(req, server, trustOf(settings), "cf-ipcountry"));
  if (!asked) return Response.json(await view(deps, license, door, undefined, country));
  const checked = await tryPromo(deps, license, asked, req, server);
  if (checked instanceof Response) return checked;
  return Response.json(await view(deps, license, door, { ...checked, code: asked.toUpperCase() }, country));
};

export const handlePay = (deps: AllayDeps) => async (req: Request & { params?: { claim?: string } }, server?: Server<undefined>): Promise<Response> => {
  const { billing } = deps;
  const code = req.params?.claim ?? "";
  const action = new URL(req.url).pathname.split("/")[5] ?? "";
  if (req.method !== (action ? "POST" : "GET")) return jsonError(apierror(API_ERRORS.METHOD_NOT_SUPPORTED));
  if (!billing.enabled || !CLAIM.test(code)) return noStore(jsonError(NOT_FOUND));
  const license = await billing.licenses.byClaim(sha256(code), billing.now());
  if (!license || license.revoked_at) return noStore(jsonError(NOT_FOUND));
  const door = payDoor(code);
  if (action === "checkout") return noStore(await checkout(deps, license, door, req, server));
  if (action === "redeem") return noStore(await redeem(deps, license, door, req, server));
  if (action === "release") return noStore(await release(deps, license));
  if (action === "transfer") return noStore(await transfer(deps, license, door, req, server));
  return noStore(await read(deps, license, door, req, server));
};
