import type { LicenseRecord, PaymentRecord } from "../../../infrastructure/billing/licenses";
import { logger } from "../../../shared/logging/logger";
import type { Billing } from "../billing";
import { methodOf } from "../methods";
import { renewing } from "../payments";
import { kindOf } from "../plans";
import { type PolarApi, PolarFailure } from "./polar.client";
import type { PolarOrder } from "./polar.events";

/** Why a subscription didn't move, as the code the pay page shows. */
export class TransferRefused extends Error {
  constructor(
    /**
     * NOT_FOUND covers every mismatch (no such email, no such order, an order of another payer) so a guess learns
     * nothing; the rest are about the license that would take the subscription.
     */
    readonly code: "CARD_OFF" | "NOT_FOUND" | "SAME_LICENSE" | "KIND_DIFFERS" | "LICENSE_BLOCKED" | "ALREADY_RENEWING",
  ) {
    super(code);
  }
}

/** How many of a payer's card orders the backend reads from Polar to find an invoice number. */
const MAX_ORDERS = 24;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An invoice number as people copy it from a receipt: any case, maybe with a “#” or spaces. */
const invoiceKey = (value: string) => value.replace(/^#/, "").replace(/\s+/g, "").toUpperCase();

export const emailKey = (value: string) => value.trim().toLowerCase();

/** A Polar order, or null when Polar doesn't know it; any other failure is Polar's and goes up. */
const orderOf = async (api: PolarApi, id: string) => {
  try {
    return await api.call<PolarOrder & { invoice_number?: string | null }>("GET", `/v1/orders/${encodeURIComponent(id)}`);
  } catch (error) {
    if (error instanceof PolarFailure && (error.status === 404 || error.status === 422)) return null;
    throw error;
  }
};

/**
 * The card payment of a license paid by [email] that the receipt's [order] names, checked against Polar: the order's
 * id or its invoice number, and the customer's email on Polar's side as well as the one the backend kept (decision-7).
 */
const find = async (billing: Billing, api: PolarApi, email: string, order: string, to: string): Promise<{ license: LicenseRecord; payment: PaymentRecord } | null> => {
  const wanted = order.trim();
  let read = 0;
  for (const license of await billing.licenses.byPayerEmail(email)) {
    if (license.id === to || license.revoked_at || emailKey(license.payer_email ?? "") !== email) continue;
    const cards = (await billing.licenses.payments({ license: license.id, limit: 100 })).filter((p) => methodOf(p) === "card");
    for (const payment of cards) {
      // An order id compares here; an invoice number only Polar knows, so each order is read until one matches.
      const byId = UUID.test(wanted) && payment.charge_id.toLowerCase() === wanted.toLowerCase();
      if (UUID.test(wanted) && !byId) continue;
      if (++read > MAX_ORDERS) return null;
      const known = await orderOf(api, payment.charge_id);
      if (!known || known.id !== payment.charge_id) continue;
      if (!byId && (!known.invoice_number || invoiceKey(known.invoice_number) !== invoiceKey(wanted))) continue;
      if (emailKey(known.customer?.email ?? "") !== email) return null;
      return { license, payment };
    }
  }
  return null;
};

/**
 * Someone lost license.key and made a new license: on its pay page they give the email and the order number from a
 * Polar receipt, and the old license's card subscription moves to the new one (since 6.37). Only the payer holds both.
 * The new license takes the old one's payments, its paid windows, the subscription, and the payer's email; the old key
 * stops working, as after a revoke. Renewals then find the new license by the subscription's id. Stars move in the bot.
 */
export const transferSubscription = async (billing: Billing, to: LicenseRecord, input: { email: string; order: string }) => {
  const api = billing.polar;
  if (!api) throw new TransferRefused("CARD_OFF");
  const email = emailKey(input.email);
  const found = await find(billing, api, email, input.order, to.id);
  if (!found) throw new TransferRefused("NOT_FOUND");
  const from = found.license;
  if (to.blocked_at || to.revoked_at || from.blocked_at) throw new TransferRefused("LICENSE_BLOCKED");
  // A server's subscription can't serve one player's game, nor the other way round.
  if (kindOf(from) !== kindOf(to)) throw new TransferRefused("KIND_DIFFERS");
  if (await renewing(billing, to)) throw new TransferRefused("ALREADY_RENEWING");
  await billing.licenses.transfer(from.id, to.id);
  await billing.licenses.update(to.id, {
    ...(from.plan ? { plan: from.plan } : {}),
    renews: from.renews,
    ...(from.subscription_charge_id ? { subscription_charge_id: from.subscription_charge_id } : {}),
    ...(from.last_payment_at ? { last_payment_at: from.last_payment_at } : {}),
    ...(from.stopped_at ? { stopped_at: from.stopped_at } : {}),
    payer_email: from.payer_email,
  });
  await billing.licenses.update(from.id, {
    revoked_at: billing.now(),
    renews: false,
    subscription_charge_id: undefined,
    payer_email: undefined,
    claim_hash: undefined,
    claim_expires: undefined,
  });
  logger.info(`License ${from.id}'s subscription moved to license ${to.id}; the old key no longer works`);
  return { from: from.id };
};
