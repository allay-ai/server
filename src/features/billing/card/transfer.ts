import type { LicenseRecord, PaymentRecord } from "../../../infrastructure/billing/licenses";
import type { Billing } from "../../../entities/license/lib/billing";
import { methodOf } from "../../../entities/license/lib/methods";
import { MoveRefused, moveLicense } from "../transfer";
import { type PolarApi, PolarFailure } from "../../../infrastructure/polar/polar.client";
import type { PolarOrder } from "./polar.events";

/** Why a subscription didn't move, as the code the pay page shows. */
export class TransferRefused extends Error {
  constructor(
    /**
     * NOT_FOUND covers every mismatch (no such email, no such order, an order of another payer) so a guess learns
     * nothing; the rest are about the license that would take the subscription.
     */
    readonly code: "CARD_OFF" | "NOT_FOUND" | MoveRefused["code"],
    /** For `RELEASE_WAIT`: when the Solo license may go to another player again. */
    readonly until?: Date,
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
 * Polar receipt, and the old license's card subscription moves to the new one (since 7.0). Only the payer holds both.
 * The move itself is `moveLicense`, which the bot's Stars restore shares. Renewals then find the new license by the
 * subscription's id.
 */
export const transferSubscription = async (billing: Billing, to: LicenseRecord, input: { email: string; order: string }) => {
  const api = billing.polar;
  if (!api) throw new TransferRefused("CARD_OFF");
  const email = emailKey(input.email);
  const found = await find(billing, api, email, input.order, to.id);
  if (!found) throw new TransferRefused("NOT_FOUND");
  const from = found.license;
  try {
    return await moveLicense(billing, from, to);
  } catch (error) {
    if (error instanceof MoveRefused) throw new TransferRefused(error.code, error.until);
    throw error;
  }
};
