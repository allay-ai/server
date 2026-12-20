import type { GrantRecord, LicenseRecord, PaymentRecord } from "../../infrastructure/billing/licenses";
import { paymentMade } from "../../infrastructure/telemetry/signals";
import { logger } from "../../shared/logging/logger";
import { starsMethod } from "./stars/telegram.method";
import { type Billing, quotaFor } from "../../entities/license/lib/billing";
import { type PaymentMethod, type PaymentMethodId, methodOf } from "../../entities/license/lib/methods";
import { DEFAULT_TIER, type Plan, planOf, windowsFor } from "../../entities/license/lib/plans";
import { TOPUP_DAYS, TOPUP_PLAN, topupBase, topupRoom } from "./topups";
import { resolvePlan } from "./offers";
import { closeSwitched, switchOf } from "./switch";
import { oneAtATime } from "./queue";
import { countUse, promoSpent } from "./promos";

/**
 * The rules about money that hold however a server pays (the billing audit of 6.18.4, lifted above Stars in 7.0):
 * a payment counts once, a payment for a license that's gone goes back, one subscription renews a license at a time,
 * a hand-over in the bot stops only the old payer's own Stars renewal (since 7.0, `telegram.bot.ts`), and blocking or
 * deleting a license stops its renewal. Each method only
 * talks to its provider (`methods.ts`).
 */

/** The method that handles [id] now: Stars while the bot runs, a card once the card provider is set up. */
export const methodFor = (billing: Billing, id: PaymentMethodId): PaymentMethod | undefined =>
  id === "card" ? billing.card : billing.bot.api ? starsMethod(billing.bot.api) : undefined;

/** A method's provider isn't set up here: Stars without the bot, a card without the card provider. */
export class MethodUnavailable extends Error {
  constructor(readonly method: PaymentMethodId) {
    super(method === "stars" ? "The payment bot isn't running, so Telegram can't return the Stars" : "The card provider isn't set up");
  }
}

const methodOrFail = (billing: Billing, id: PaymentMethodId) => {
  const method = methodFor(billing, id);
  if (!method) throw new MethodUnavailable(id);
  return method;
};

/** The payment that started a license's subscription, which says how it renews. */
export const subscriptionOf = async (billing: Billing, license: LicenseRecord) =>
  license.subscription_charge_id ? billing.licenses.payment(license.subscription_charge_id) : null;

/** Whether a subscription renews [license] now: then nothing sells it a second one, which would be charged alongside. */
export const renewing = async (billing: Billing, license: LicenseRecord) =>
  license.renews && !!license.subscription_charge_id && (await quotaFor(billing, license)).active;

/**
 * Stops a license's subscription at its provider and in the books: a server taken over, blocked, or deleted, or a
 * newer subscription. What was paid stays until its end. A provider may refuse a subscription that's over already.
 */
export const stopRenewal = async (billing: Billing, license: LicenseRecord) => {
  const payment = await subscriptionOf(billing, license);
  if (payment && license.renews) await methodFor(billing, methodOf(payment))?.stopRenewal(payment).catch(() => undefined);
  if (license.renews) await billing.licenses.update(license.id, { renews: false, stopped_at: billing.now() });
};

/**
 * A blocked license's subscription resumed by its payer (Polar's portal, Telegram's settings): it stops again, since
 * blocking stops renewal and a renewal of a blocked license would only go back (TASK-11).
 */
export const keepStopped = async (billing: Billing, license: LicenseRecord) => {
  const payment = await subscriptionOf(billing, license);
  if (payment) await methodFor(billing, methodOf(payment))?.stopRenewal(payment).catch((error: Error) => logger.warn(`Couldn't stop the subscription of blocked license ${license.id}: ${error.message}`));
  logger.info(`License ${license.id} is blocked; its resumed subscription stops again`);
};

/**
 * Ends a subscription a switch replaced at its provider: Polar's revoke for a card, a cancel for Stars. When the provider
 * fails or isn't set up, the license keeps the subscription in `unended_subscription` (TASK-11.2), the admin panel shows
 * it, and a renewal of it still goes back (`returnRenewal`); a later end that works clears it.
 */
const endAtProvider = async (billing: Billing, license: string, payment: PaymentRecord, renews: boolean, subscription = payment.charge_id) => {
  const method = methodFor(billing, methodOf(payment));
  // Stars that stopped renewing already have nothing left to end; a card subscription is revoked either way.
  if (!method?.end && !renews) return;
  const failure = method
    ? await (method.end ? method.end(payment) : method.stopRenewal(payment)).then(
        () => null,
        (error: Error) => error,
      )
    : new Error("its provider isn't set up");
  const now = await billing.licenses.get(license);
  if (failure) {
    logger.warn(`Couldn't end the subscription of payment ${subscription}: ${failure.message}`);
    if (now && now.unended_subscription !== subscription) await billing.licenses.update(license, { unended_subscription: subscription });
  } else if (now?.unended_subscription === subscription) await billing.licenses.update(license, { unended_subscription: undefined });
};

/**
 * Ends a license's subscription because a switch of plans replaced what it paid for (decision-10): a card subscription
 * ends now (Polar's revoke), since its windows closed and its portal shouldn't show it running; Stars stop renewing,
 * which is all Telegram allows. Nothing is refunded: what it paid became the switch's bonus.
 */
export const endSubscription = async (billing: Billing, license: LicenseRecord) => {
  const payment = await subscriptionOf(billing, license);
  if (payment) await endAtProvider(billing, license.id, payment, license.renews);
  if (license.renews) await billing.licenses.update(license.id, { renews: false, stopped_at: billing.now() });
};

/**
 * Whether selling [plan] to [license] now would start a second subscription next to the one that renews it: the same
 * plan again. Another plan is a switch (TASK-10.5), which ends the running one when it's paid.
 */
export const alongside = async (billing: Billing, license: LicenseRecord, plan: Plan) =>
  (await renewing(billing, license)) && !(await switchOf(billing, license, plan, billing.now()));

/** A payment as its provider delivered it, before the books know it. */
export interface Booking {
  method: PaymentMethodId;
  charge_id: string;
  license: string;
  plan: string;
  stars: number;
  amount?: number;
  currency?: string;
  subscription?: string;
  customer?: string;
  telegram_user_id?: number;
  /**
   * The promo code that lowered a first payment (since 7.0): its use counts once the payment is booked, and a payment
   * past the code's limits goes back (TASK-11).
   */
  promo?: string;
  /** A top-up (since 7.0, TASK-10.6): the dollars of budget it buys; `bookTopup` books it. */
  topup?: number;
  /** Part of a subscription, the first payment or a renewal. */
  recurring: boolean;
  /** The first payment of a subscription. */
  first: boolean;
  /**
   * Whether this payer may own the license's subscription: its own Telegram account for Stars, a checkout the backend
   * made for the license for a card. Anyone else's subscription is never the license's to stop or resume.
   */
  owner: boolean;
}

export type Booked =
  | { kind: "booked"; license: LicenseRecord; plan: Plan; renewal: boolean; paidUntil: Date }
  /** Delivered before: it counted then. */
  | { kind: "again" }
  /** Nothing to serve: the money and the subscription went back; `promo` when its code was used up meanwhile. */
  | { kind: "returned"; promo?: true };

const recordOf = (booking: Booking, at: Date): PaymentRecord => ({
  charge_id: booking.charge_id,
  license: booking.license,
  plan: booking.plan,
  ...(booking.method === "card" ? { method: "card" as const } : {}),
  stars: booking.stars,
  ...(booking.amount !== undefined ? { amount: booking.amount } : {}),
  ...(booking.currency ? { currency: booking.currency } : {}),
  ...(booking.subscription ? { subscription: booking.subscription } : {}),
  ...(booking.customer ? { customer: booking.customer } : {}),
  ...(booking.telegram_user_id !== undefined ? { telegram_user_id: booking.telegram_user_id } : {}),
  ...(booking.topup !== undefined ? { topup: booking.topup } : {}),
  at,
  recurring: booking.recurring,
});

/**
 * A payment nothing can serve: its license was deleted or revoked while a subscription still renewed, or it names no
 * plan. The money goes back at once, and so does the subscription, so it doesn't come again.
 */
const giveBack = async (billing: Billing, booking: Booking, why = "has no license to serve") => {
  logger.warn(`Payment ${booking.charge_id} ${why}; refunding it`);
  const method = methodOrFail(billing, booking.method);
  const payment = recordOf(booking, billing.now());
  if (booking.recurring) await method.stopRenewal(payment).catch(() => undefined);
  await method.refund(payment);
};

/**
 * Whether [booking], a renewal, belongs to a subscription a switch of plans ended (TASK-11.1) rather than the one that
 * renews [license] now: Telegram charged before the cancel reached it, or the provider missed the end. A card renewal
 * names its subscription; a Stars renewal only its plan and payer, so the current subscription wins a tie.
 */
const sameSubscription = (payment: PaymentRecord, booking: Booking) =>
  methodOf(payment) === booking.method &&
  (booking.method === "card" ? !!payment.subscription && payment.subscription === booking.subscription : payment.plan === booking.plan && payment.telegram_user_id === booking.telegram_user_id);

const ofEndedSubscription = async (billing: Billing, license: LicenseRecord, booking: Booking) => {
  const current = await subscriptionOf(billing, license);
  if (current && sameSubscription(current, booking)) return null;
  for (const p of await billing.licenses.payments({ license: license.id, limit: 1000 })) {
    if (!p.ended_subscription) continue;
    const ended = await billing.licenses.payment(p.ended_subscription);
    if (ended && sameSubscription(ended, booking)) return ended;
  }
  return null;
};

/**
 * A renewal of a subscription a switch ended: the plan it renews was replaced, so the money goes back, the subscription
 * ends again, and the books keep the payment as refunded. Delivered again, it's left alone.
 */
const returnRenewal = async (billing: Billing, booking: Booking, ended: PaymentRecord, now: Date): Promise<Booked> => {
  if (await billing.licenses.payment(booking.charge_id)) return { kind: "again" };
  logger.warn(`Payment ${booking.charge_id} renews a subscription a switch ended; refunding it`);
  const method = methodOrFail(billing, booking.method);
  const payment = recordOf(booking, now);
  await endAtProvider(billing, booking.license, payment, true, ended.charge_id);
  await method.refund(payment);
  await billing.licenses.pay(payment, []);
  await billing.licenses.refund(payment.charge_id, now);
  return { kind: "returned" };
};

/**
 * What a payment changes on its license: the plan, the last payment, renewal, and the subscription that's the
 * license's. One subscription at a time: a new one stops whatever renewed before, however it was paid; a switch has
 * ended it already.
 */
const settle = async (billing: Billing, license: LicenseRecord, booking: Booking, plan: Plan, switched: boolean, at: Date) => {
  const starts = booking.first && booking.owner;
  if (!switched && starts && license.renews && license.subscription_charge_id && license.subscription_charge_id !== booking.charge_id) await stopRenewal(billing, license);
  await billing.licenses.update(license.id, {
    plan: plan.id,
    last_payment_at: at,
    // A subscription renews: Stars and a card by the month, and since 7.0 a year by card every 365 days (decision-7).
    ...(booking.recurring ? { renews: true } : {}),
    // Only the owner's own subscription goes here, since only it is the license's to stop and resume.
    ...(starts ? { subscription_charge_id: booking.charge_id, stopped_at: undefined } : {}),
  });
};

/**
 * A payment delivered again. When the backend stopped halfway through it the first time (TASK-11.1), the rest happens
 * now: the windows a switch replaced close, the subscription it ended ends, and the license takes the plan.
 */
const finish = async (billing: Billing, license: LicenseRecord, booking: Booking, plan: Plan): Promise<Booked> => {
  const known = await billing.licenses.payment(booking.charge_id);
  if (!known || known.refunded_at) return { kind: "again" };
  const switched = !!known.switched_from?.length;
  if (switched) {
    await closeSwitched(billing, license.id, known.switched_from!, known.at);
    // A switch booked before TASK-11.1 didn't name the subscription it ended: one of the payments it replaced.
    const ended = known.ended_subscription ?? (license.subscription_charge_id && known.switched_from!.includes(license.subscription_charge_id) ? license.subscription_charge_id : undefined);
    if (ended && license.subscription_charge_id === ended) await endSubscription(billing, license);
  }
  // A use counts once per charge, so one that failed to count the first time counts now.
  if (booking.promo && !(booking.recurring && !booking.first)) await countUse(billing, booking.promo, license.id, booking.charge_id, booking.method, plan.id);
  if (!license.last_payment_at || license.last_payment_at < known.at) {
    await settle(billing, (await billing.licenses.get(license.id)) ?? license, booking, plan, switched, known.at);
    logger.info(`License ${license.id} finished booking payment ${booking.charge_id}`);
  }
  return { kind: "again" };
};

/** How many moves a step may follow from a revoked license to the one it moved to; a longer chain is broken. */
const MAX_HOPS = 8;

/**
 * The license a payment for [id] serves now: that one, or, when it was revoked by a move, the license its subscription
 * moved to, however many moves ago. Null when there's none.
 */
export const servingLicense = async (billing: Billing, id: string): Promise<LicenseRecord | null> => {
  let license = id ? await billing.licenses.get(id) : null;
  for (let hops = 0; license?.revoked_at && license.moved_to && hops < MAX_HOPS; hops++) license = await billing.licenses.get(license.moved_to);
  return license;
};

/** Runs [work] in the queue of the license a payment for [id] serves, again when a move changed that meanwhile. */
const onServing = async <T>(billing: Billing, id: string, work: (license: LicenseRecord | null) => Promise<T>): Promise<T> => {
  for (let hops = 0; ; hops++) {
    const seen = await servingLicense(billing, id);
    if (!seen) return work(null);
    const done = await oneAtATime(seen.id, async () => {
      const license = await servingLicense(billing, id);
      return license?.id === seen.id || hops >= MAX_HOPS ? { value: await work(license) } : null;
    });
    if (done) return done.value;
  }
};

/**
 * Books a payment once per charge id, and opens the windows it bought; providers may deliver a payment twice. A payment
 * for a license whose subscription moved (since 7.0) is booked on the license it moved to.
 */
export const book = (billing: Billing, delivered: Booking): Promise<Booked> => onServing(billing, delivered.license, (license) => bookOn(billing, delivered, license));

const bookOn = async (billing: Billing, delivered: Booking, license: LicenseRecord | null): Promise<Booked> => {
  // A personal offer is a plan too (since 7.0), kept in MongoDB rather than the settings.
  const plan = delivered.plan ? await resolvePlan(billing, delivered.plan) : undefined;
  if (!plan || !license || license.revoked_at) {
    await giveBack(billing, delivered);
    return { kind: "returned" };
  }
  // A blocked license stopped renewing when it was blocked, and nothing sells it a plan; a renewal the payer resumed
  // since, or one the provider charged anyway, goes back rather than pay for a server that can't ask (TASK-11).
  if (license.blocked_at) {
    await giveBack(billing, delivered, "is for a blocked license");
    return { kind: "returned" };
  }
  if (license.id !== delivered.license) logger.info(`Payment ${delivered.charge_id} for moved license ${delivered.license} goes to license ${license.id}`);
  const booking = { ...delivered, license: license.id };
  const now = billing.now();
  const renewal = booking.recurring && !booking.first;
  const ended = renewal ? await ofEndedSubscription(billing, license, booking) : null;
  if (ended) return returnRenewal(billing, booking, ended, now);
  // A code's limits are checked when a checkout or an invoice is made, but two made before either is paid both pass,
  // and a card checkout is paid long after: in the license's queue, a payment past the code's limits goes back.
  if (booking.promo && !renewal && !(await billing.licenses.payment(booking.charge_id)) && (await promoSpent(billing, booking.promo, license.id, booking.method))) {
    await giveBack(billing, booking, "uses a promo code past its limits");
    return { kind: "returned", promo: true };
  }
  // Another plan than the one paid for now (decision-10): it starts today, and what the old one is still worth comes
  // along as a bonus on the new tier until the new plan's end. A renewal never switches.
  const moving = renewal ? null : await switchOf(billing, license, plan, now, booking.charge_id);
  const before = await quotaFor(billing, license);
  const windows: Array<Pick<GrantRecord, "budget" | "starts" | "ends" | "cap" | "tier" | "bonus_from" | "bonus_worth">> = windowsFor(plan, now, moving || !before.active ? null : before.paidUntil);
  if (moving && moving.bonus > 0) {
    const tier = plan.tier && plan.tier !== DEFAULT_TIER ? { tier: plan.tier } : {};
    windows.push({ budget: moving.bonus, starts: now, ends: windows[windows.length - 1]!.ends, ...tier, bonus_from: moving.sources, bonus_worth: moving.worth });
  }
  // The old subscription ends however it was paid, unless this payment is that subscription's own; the payment names
  // it, so a delivery after a failure halfway and a late renewal of it know which one it was.
  const replaced = moving && license.subscription_charge_id && license.subscription_charge_id !== booking.charge_id ? license.subscription_charge_id : undefined;
  const fresh = await billing.licenses.pay({ ...recordOf(booking, now), ...(moving ? { switched_from: moving.charges } : {}), ...(replaced ? { ended_subscription: replaced } : {}) }, windows);
  if (!fresh) return finish(billing, license, booking, plan);
  if (moving) {
    await closeSwitched(billing, license.id, moving.charges, now);
    if (replaced) await endSubscription(billing, license);
    logger.info(`License ${license.id} switched from ${license.plan} to ${plan.id}${moving.bonus > 0 ? " with a bonus" : ""}`);
  }
  await settle(billing, license, booking, plan, !!moving, now);
  if (booking.promo && !renewal) await countUse(billing, booking.promo, license.id, booking.charge_id, booking.method, plan.id);
  logger.info(`License ${license.id} paid ${booking.method === "card" ? "by card" : `${booking.stars} Stars`} for ${plan.id}${booking.recurring ? " (subscription)" : ""}`);
  paymentMade(`license:${license.id}`, plan.id, booking.stars, renewal ? "renewal" : "payment");
  const after = await quotaFor(billing, license);
  return { kind: "booked", license: (await billing.licenses.get(license.id)) ?? license, plan, renewal, paidUntil: after.paidUntil ?? now };
};

export type ToppedUp =
  | { kind: "booked"; license: LicenseRecord; usd: number; tier: string; ends: Date; plan?: Plan }
  | { kind: "again" }
  | { kind: "returned"; limit?: true };

/**
 * Books a top-up once per charge id (since 7.0, TASK-10.6): a window of its dollars on the tier of the plan paid for
 * now, for TOPUP_DAYS, marked `topup`. It changes neither the license's plan nor its end, renewal, or subscription. A
 * payment for a license that's gone goes back, as a plan's does; one that comes after the plan ended still opens its
 * window, which waits for the next plan. One past TOPUP_LIMIT_30_DAYS goes back too: checkouts and pre-checkouts check
 * the limit, but two of them open at once both pass, and a card checkout is paid long after it was made (TASK-11.3).
 */
export const bookTopup = (billing: Billing, delivered: Booking & { topup: number }): Promise<ToppedUp> =>
  onServing(billing, delivered.license, (license) => topupOn(billing, delivered, license));

const topupOn = async (billing: Billing, delivered: Booking & { topup: number }, license: LicenseRecord | null): Promise<ToppedUp> => {
  if (!license || license.revoked_at || license.blocked_at || !(delivered.topup > 0)) {
    await giveBack(billing, { ...delivered, plan: TOPUP_PLAN, recurring: false }, license?.blocked_at ? "is for a blocked license" : undefined);
    return { kind: "returned" };
  }
  if (await billing.licenses.payment(delivered.charge_id)) return { kind: "again" };
  // In the license's queue, so of two top-ups paid at once only one counts against the room both saw.
  if (delivered.topup > (await topupRoom(billing, license)) + 1e-9) {
    await giveBack(billing, { ...delivered, plan: TOPUP_PLAN, recurring: false }, "tops up past the limit of 30 days");
    return { kind: "returned", limit: true };
  }
  const now = billing.now();
  const base = (await topupBase(billing, license)) ?? (license.plan ? await resolvePlan(billing, license.plan) : undefined);
  const tier = base?.tier ?? DEFAULT_TIER;
  const ends = new Date(now.getTime() + TOPUP_DAYS * 86_400_000);
  const booking = { ...delivered, license: license.id, plan: TOPUP_PLAN, recurring: false, first: false };
  const fresh = await billing.licenses.pay(recordOf(booking, now), [
    { budget: delivered.topup, starts: now, ends, topup: true, ...(tier !== DEFAULT_TIER ? { tier } : {}) },
  ]);
  if (!fresh) return { kind: "again" };
  await billing.licenses.update(license.id, { last_payment_at: now });
  logger.info(`License ${license.id} topped up ${booking.method === "card" ? "by card" : `with ${booking.stars} Stars`}`);
  paymentMade(`license:${license.id}`, TOPUP_PLAN, booking.stars, "payment");
  return { kind: "booked", license: (await billing.licenses.get(license.id)) ?? license, usd: delivered.topup, tier, ends, ...(base ? { plan: base } : {}) };
};

/**
 * Books a payment that buys no window, once per charge id: a card subscription moved to another product, for which
 * Polar charges the difference only (since 7.0). It counts as money that came in, while the license's plan, end,
 * renewal, and subscription stay as they were. False when it was delivered before or nothing is left to book it on.
 */
export const record = async (billing: Billing, booking: Booking) => {
  if (!(await billing.licenses.get(booking.license))) return false;
  const fresh = await billing.licenses.pay({ ...recordOf(booking, billing.now()), change: true }, []);
  if (fresh) paymentMade(`license:${booking.license}`, booking.plan, booking.stars, "payment");
  return fresh;
};

/**
 * Whether [payment] belongs to the subscription that renews [license] now, rather than to one a switch of plans ended
 * (TASK-10.5): a refund of the old one's payment must leave the new subscription alone. A card payment names its
 * subscription; a Stars renewal doesn't, so a Stars payment since the current subscription began counts as its own.
 */
const ofCurrentSubscription = async (billing: Billing, license: LicenseRecord | null, payment: PaymentRecord) => {
  if (!payment.recurring || !license?.subscription_charge_id) return false;
  if (payment.charge_id === license.subscription_charge_id) return true;
  const current = await billing.licenses.payment(license.subscription_charge_id);
  if (!current || methodOf(current) !== methodOf(payment)) return false;
  return methodOf(payment) === "card" ? !!payment.subscription && payment.subscription === current.subscription : payment.at >= current.at;
};

/** Takes a payment back from the books: a refund we made, or one the provider reports. */
export const unbook = async (billing: Billing, chargeId: string) => {
  const known = await billing.licenses.payment(chargeId);
  if (!known || known.refunded_at) return null;
  // In the license's queue, so a switch being booked can't open a bonus from this payment after it's gone.
  const payment = await oneAtATime(known.license, () => billing.licenses.refund(chargeId, billing.now()));
  if (!payment) return null;
  const license = await billing.licenses.get(payment.license);
  if (license && (await ofCurrentSubscription(billing, license, payment))) await billing.licenses.update(license.id, { renews: false });
  logger.info(`Payment ${chargeId} of license ${payment.license} refunded`);
  paymentMade(`license:${payment.license}`, payment.plan, payment.stars, "refund");
  return { payment, license };
};

/**
 * Returns a payment's money and closes what it paid for, stopping the subscription it belonged to: the bot's
 * /refund and the panel's button. Null when there's no such payment or it's refunded already.
 */
export const refundPayment = async (billing: Billing, chargeId: string) => {
  const payment = await billing.licenses.payment(chargeId);
  if (!payment || payment.refunded_at) return null;
  await methodOrFail(billing, methodOf(payment)).refund(payment);
  const license = await billing.licenses.get(payment.license);
  if (await ofCurrentSubscription(billing, license, payment)) {
    const subscription = license ? await subscriptionOf(billing, license) : null;
    if (subscription) await methodFor(billing, methodOf(subscription))?.stopRenewal(subscription).catch(() => undefined);
  }
  const done = await unbook(billing, chargeId);
  return { payment, license: done?.license ?? null };
};

export class LicenseRefundFailure extends Error {
  constructor(
    readonly refunded: number,
    readonly left: number,
    cause: Error,
  ) {
    super(cause.message);
  }
}

/**
 * Returns every payment of a license that isn't refunded yet, stops its subscription, and revokes it, so its key stops
 * working and the server takes a new license. When a provider refuses one payment, the license stays as it is and
 * `LicenseRefundFailure` says how many went back; trying again returns the rest.
 */
export const refundLicense = async (billing: Billing, license: LicenseRecord) => {
  const payments = (await billing.licenses.payments({ license: license.id, limit: 100_000 })).filter((p) => !p.refunded_at);
  let stars = 0;
  const returned: PaymentRecord[] = [];
  for (const payment of payments) {
    const done = await refundPayment(billing, payment.charge_id).catch((failure: Error) => {
      throw new LicenseRefundFailure(returned.length, payments.length - returned.length, failure);
    });
    if (!done) continue;
    stars += payment.stars;
    returned.push(payment);
  }
  const now = await billing.licenses.get(license.id);
  // A subscription whose own payment went back earlier still renews until someone stops it.
  if (now?.renews) {
    const subscription = await subscriptionOf(billing, now);
    if (subscription) await methodFor(billing, methodOf(subscription))?.stopRenewal(subscription).catch(() => undefined);
  }
  // Its money went back, so a card subscription ends now instead of showing as running until its period is over.
  const ended = new Set<string>();
  for (const payment of returned) {
    if (!payment.subscription || ended.has(payment.subscription)) continue;
    ended.add(payment.subscription);
    await methodFor(billing, methodOf(payment))?.end?.(payment).catch((error: Error) => logger.warn(`Couldn't end subscription of payment ${payment.charge_id}: ${error.message}`));
  }
  await billing.licenses.update(license.id, { revoked_at: billing.now(), renews: false, claim_hash: undefined, claim_expires: undefined });
  logger.info(`License ${license.id} revoked after refunding ${returned.length} payments`);
  for (const id of ["stars", "card"] as const) {
    const mine = returned.filter((p) => methodOf(p) === id);
    if (mine.length) await methodFor(billing, id)?.notifyRevoked?.(mine, license);
  }
  return { stars, payments: returned.length };
};
