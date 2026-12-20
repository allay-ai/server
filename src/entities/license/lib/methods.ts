import type { LicenseRecord, PaymentRecord } from "../../../infrastructure/billing/licenses";

/** How a payment came in: Telegram Stars through the bot, or a card through the card provider (since 7.0). */
export const PAYMENT_METHODS = ["stars", "card"] as const;
export type PaymentMethodId = (typeof PAYMENT_METHODS)[number];

/** Payments and subscriptions from before 7.0 carry no method: they're all Stars. */
export const methodOf = (payment: Pick<PaymentRecord, "method">): PaymentMethodId => (payment.method === "card" ? "card" : "stars");

/**
 * What a way of paying does at its provider. The rules about money (one subscription at a time, a hand-over stopping the
 * old payer's own Stars renewal, blocking and deleting stopping renewals, a payment for a gone license going back) live above
 * it in `payments.ts`, the same for every method.
 */
export interface PaymentMethod {
  id: PaymentMethodId;
  /** Stops the subscription [payment] started from renewing; a subscription that's over already is fine. */
  stopRenewal(payment: PaymentRecord): Promise<void>;
  /**
   * Ends the subscription [payment] belongs to at once, not at the end of its period: a license refunded and revoked
   * keeps nothing to serve, so the payer's portal shouldn't show it running. Stars subscriptions have no such step.
   */
  end?(payment: PaymentRecord): Promise<void>;
  /** Returns [payment]'s money to whoever paid it. */
  refund(payment: PaymentRecord): Promise<void>;
  /** Tells a payer what went back when a license was refunded and revoked, where this method can reach them. */
  notifyRevoked?(payments: PaymentRecord[], license: LicenseRecord): Promise<void>;
}
