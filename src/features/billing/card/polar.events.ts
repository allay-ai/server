import type { LicenseRecord } from "../../../infrastructure/billing/licenses";
import { logger } from "../../../shared/logging/logger";
import type { Billing } from "../../../entities/license/lib/billing";
import { type Booking, book, bookTopup, keepStopped, record, servingLicense, subscriptionOf, unbook } from "../payments";
import { planOfProduct } from "./checkout";
import { polarMethod } from "./polar.method";
import { cardTopupUsd } from "../topups";

/** The parts of Polar's Order the backend reads. Amounts are in cents. */
export interface PolarOrder {
  id: string;
  status?: string;
  billing_reason?: "purchase" | "subscription_create" | "subscription_cycle" | "subscription_update" | "subscription_meter_cycle";
  subscription_id?: string | null;
  customer_id?: string;
  product_id?: string | null;
  total_amount?: number;
  currency?: string;
  metadata?: Record<string, unknown>;
  customer?: { email?: string | null } | null;
}

export interface PolarSubscription {
  id: string;
  status?: string;
  cancel_at_period_end?: boolean;
}

export interface PolarDispute {
  id: string;
  status?: "early_warning" | "prevented" | "needs_response" | "under_review" | "won" | "lost";
  order_id?: string;
}

export interface PolarEvent {
  type: string;
  data: unknown;
}

const text = (value: unknown) => (typeof value === "string" && value.length <= 200 ? value : undefined);

/** An email Polar sent, kept with the license (decision-7); anything that doesn't look like one isn't. */
const emailOf = (value: unknown) => (typeof value === "string" && value.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(value) ? value : undefined);

/** The license a Polar subscription renews now, or null when it renews none (it was replaced, or isn't ours). */
const licenseOfSubscription = async (billing: Billing, subscription: string): Promise<LicenseRecord | null> => {
  const first = await billing.licenses.bySubscription(subscription);
  const license = first ? await billing.licenses.get(first.license) : null;
  if (!license) return null;
  return (await subscriptionOf(billing, license))?.subscription === subscription ? license : null;
};

/**
 * `order.paid`: the first payment of a subscription, a renewal, or a one-time purchase. The checkout's metadata names
 * the license and the plan of a first payment; a renewal finds the license by its subscription in the books, which
 * beats the metadata, since a subscription moved to a new license (`billing/transfer.ts`) keeps the old one's id in Polar.
 * The product, when it's one of ours, says the plan rather than the metadata.
 */
/**
 * A top-up's `order.paid` (since 7.0, TASK-10.6): the checkout's metadata names the license, the cents it asked, and the
 * dollars they buy. An order for less than it asked (it can't be: no discounts) buys its share of them, and never more
 * than the euros it paid buy now (TASK-11.3), whatever the metadata says.
 */
const paidTopup = async (billing: Billing, order: PolarOrder, metadata: Record<string, unknown>) => {
  const license = text(metadata.license);
  const asked = Number(metadata.topup_cents);
  const usd = Number(metadata.topup_usd);
  if (!license || !(asked > 0) || !(usd > 0)) return void logger.warn(`Polar order ${order.id} is a top-up without its numbers; left alone`);
  // Polar charges the euros the checkout priced; an amount in another currency can't be compared with them.
  const total = typeof order.total_amount === "number" && (order.currency ?? "eur").toLowerCase() === "eur" ? order.total_amount : asked;
  const share = Math.min(1, total / asked);
  const priced = typeof order.total_amount === "number" && (order.currency ?? "eur").toLowerCase() === "eur";
  const worth = priced ? Math.min(usd * share, cardTopupUsd(total / 100)) : usd * share;
  if (share < 1) logger.warn(`Polar order ${order.id} paid less than its top-up asked; it buys its share`);
  const booked = await bookTopup(billing, {
    method: "card",
    charge_id: order.id,
    license,
    plan: "topup",
    stars: 0,
    ...(typeof order.total_amount === "number" ? { amount: order.total_amount } : {}),
    ...(order.currency ? { currency: order.currency.toUpperCase() } : {}),
    ...(text(order.customer_id) ? { customer: text(order.customer_id) } : {}),
    topup: Math.floor(worth * 100 + 1e-9) / 100,
    recurring: false,
    first: false,
    owner: true,
  });
  // The card payer's email, as for a plan (decision-7), where the license has none yet.
  const email = emailOf(order.customer?.email);
  if (booked.kind === "booked" && email && !booked.license.payer_email) await billing.licenses.update(booked.license.id, { payer_email: email });
};

const paid = async (billing: Billing, order: PolarOrder) => {
  if (order.metadata?.kind === "topup" && !order.subscription_id) return paidTopup(billing, order, order.metadata);
  const subscription = text(order.subscription_id);
  const known = subscription ? await billing.licenses.bySubscription(subscription) : null;
  const metadata = order.metadata ?? {};
  const fromCheckout = text(metadata.license);
  const license = known?.license ?? fromCheckout;
  const plan = planOfProduct(order.product_id) ?? text(metadata.plan) ?? known?.plan;
  if (!license || !plan) {
    // Not something the backend sold: another product of the same store, say. Its money is none of ours to return.
    logger.warn(`Polar order ${order.id} names no license; left alone`);
    return;
  }
  // A promo code (since 7.0) counts once, on the payment it first lowered; Polar keeps the discount on renewals itself.
  const promo = (!known || known.charge_id === order.id) && order.billing_reason !== "subscription_cycle" ? text(metadata.promo) : undefined;
  const booking: Booking = {
    method: "card",
    charge_id: order.id,
    license,
    plan,
    ...(promo ? { promo } : {}),
    stars: 0,
    ...(typeof order.total_amount === "number" ? { amount: order.total_amount } : {}),
    ...(order.currency ? { currency: order.currency.toUpperCase() } : {}),
    ...(subscription ? { subscription } : {}),
    ...(text(order.customer_id) ? { customer: text(order.customer_id) } : {}),
    recurring: !!subscription,
    first: order.billing_reason === "subscription_create",
    // A subscription that already paid for this license, or a checkout the backend made for it.
    owner: known ? known.license === license : fromCheckout === license,
  };
  if (order.billing_reason === "subscription_update") {
    // The subscription moved to another product, in Polar's dashboard for now: Polar charged the difference only, so
    // a full budget and another period would be a gift. The money is booked and counted, and buys nothing yet.
    if (await record(billing, booking)) logger.warn(`Polar order ${order.id} changed license ${license}'s subscription; booked without a budget`);
    return;
  }
  const booked = await book(billing, booking);
  if (booked.kind === "returned") return;
  // Events Polar delivered before this order (TASK-11): a full refund takes it back now, and a subscription already
  // stopped doesn't renew.
  if (booked.kind === "booked" && (await billing.webhooks.seen(`refunded:${order.id}`))) return returned(billing, order.id, "refunded in Polar before it was booked");
  if (booked.kind === "booked" && subscription && booking.first && booked.license.renews && (await billing.webhooks.seen(`canceled:${subscription}`))) {
    await billing.licenses.update(booked.license.id, { renews: false, stopped_at: billing.now() });
    logger.info(`License ${booked.license.id}'s card subscription stopped renewing before its first order came`);
  }
  // decision-7: the payer's email stays with the license, to move the subscription to a new license and for notices
  // the terms or a breach require. It goes when the license does. A delivery again after a failure keeps it too.
  const target = booked.kind === "booked" ? booked.license : await servingLicense(billing, license);
  const email = emailOf(order.customer?.email);
  if (target && email && email !== target.payer_email) await billing.licenses.update(target.id, { payer_email: email });
};

/**
 * Money that went back outside the backend: a full refund made in Polar's dashboard, or a dispute Polar lost or
 * settled early. The books close what it paid for, and a subscription that would charge again stops, as `/refund`
 * does. A partial refund changes nothing here.
 */
const returned = async (billing: Billing, orderId: string, why: string) => {
  const done = await unbook(billing, orderId);
  // Polar may deliver the refund before the order: a retried `order.paid` comes later, with backoff. The mark makes
  // that order go back as soon as it's booked (TASK-11); it lasts as long as the delivery ids do.
  if (!done && !(await billing.licenses.payment(orderId))) await billing.webhooks.mark(`refunded:${orderId}`, billing.now());
  if (!done) return;
  logger.info(`Polar order ${orderId} went back (${why})`);
  if (done.payment.subscription && billing.polar) {
    await polarMethod(billing.polar).stopRenewal(done.payment).catch((error) => logger.warn(`Couldn't stop Polar subscription of order ${orderId}: ${String(error)}`));
  }
};

/**
 * A subscription a switch replaced, which Polar didn't end when the backend asked (TASK-11.2), ended now after all: by
 * a retry, in Polar's dashboard, or by the payer. The admin panel stops showing it.
 */
const ended = async (billing: Billing, subscription: PolarSubscription) => {
  const first = await billing.licenses.bySubscription(subscription.id);
  const license = first ? await servingLicense(billing, first.license) : null;
  if (!first || !license || license.unended_subscription !== first.charge_id) return;
  await billing.licenses.update(license.id, { unended_subscription: undefined });
  logger.info(`License ${license.id}'s replaced card subscription ended in Polar`);
};

/** A subscription stopped or resumed in Polar's customer portal or dashboard. */
const renewal = async (billing: Billing, subscription: PolarSubscription, renews: boolean) => {
  if (!renews) await ended(billing, subscription);
  // A subscription stopped before its first order reached the books: the order, when it comes, doesn't renew (TASK-11).
  const stopped = `canceled:${subscription.id}`;
  if (!(await billing.licenses.bySubscription(subscription.id))) {
    await (renews ? billing.webhooks.forget(stopped) : billing.webhooks.mark(stopped, billing.now()));
    return;
  }
  const license = await licenseOfSubscription(billing, subscription.id);
  if (!license || license.revoked_at) return;
  if (renews && license.blocked_at) return keepStopped(billing, license);
  if (license.renews === renews) return;
  await billing.licenses.update(license.id, renews ? { renews: true, stopped_at: undefined } : { renews: false, stopped_at: billing.now() });
  logger.info(`License ${license.id}'s card subscription ${renews ? "renews again" : "stopped renewing"}`);
};

/** What the backend does with each of Polar's events; anything else is acknowledged and left alone. */
export const handlePolarEvent = async (billing: Billing, event: PolarEvent) => {
  switch (event.type) {
    case "order.paid":
      return paid(billing, event.data as PolarOrder);
    case "order.refunded": {
      const order = event.data as PolarOrder;
      if (order.status === "refunded") return returned(billing, order.id, "refunded in Polar");
      return void logger.info(`Polar order ${order.id} partly refunded; the books keep it`);
    }
    case "dispute.created":
    case "dispute.updated": {
      // A chargeback: Polar ends the subscription itself when it loses or settles; money in dispute can't be refunded.
      const dispute = event.data as PolarDispute;
      if ((dispute.status === "lost" || dispute.status === "prevented") && dispute.order_id) return returned(billing, dispute.order_id, `dispute ${dispute.status}`);
      return void logger.warn(`Polar dispute ${dispute.id} on order ${dispute.order_id ?? "?"}: ${dispute.status ?? "?"}`);
    }
    case "subscription.canceled":
      return renewal(billing, event.data as PolarSubscription, false);
    case "subscription.uncanceled":
      return renewal(billing, event.data as PolarSubscription, true);
    case "subscription.revoked":
      return renewal(billing, event.data as PolarSubscription, false);
    default:
      return;
  }
};
