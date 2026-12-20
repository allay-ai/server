import type { PaymentMethod } from "../../../entities/license/lib/methods";
import { type PolarApi, PolarFailure } from "../../../infrastructure/polar/polar.client";

/**
 * A card through Polar as a payment method (since 7.0). A payment's charge id is Polar's order id, its
 * `subscription` Polar's subscription id.
 */
export const polarMethod = (api: PolarApi): PaymentMethod => ({
  id: "card",
  async stopRenewal(payment) {
    if (!payment.subscription) return;
    try {
      // Paid time stays: the subscription ends with its period, as a Stars one does.
      await api.call("PATCH", `/v1/subscriptions/${encodeURIComponent(payment.subscription)}`, { cancel_at_period_end: true });
    } catch (error) {
      // AlreadyCanceledSubscription or InactiveSubscription: nothing renews anyway.
      if (error instanceof PolarFailure && error.status === 403) return;
      throw error;
    }
  },
  async end(payment) {
    if (!payment.subscription) return;
    try {
      // Revokes it: the subscription ends now, and Polar sends subscription.revoked.
      await api.call("DELETE", `/v1/subscriptions/${encodeURIComponent(payment.subscription)}`);
    } catch (error) {
      // AlreadyCanceledSubscription or a subscription that ended already.
      if (error instanceof PolarFailure && error.status === 403) return;
      throw error;
    }
  },
  async refund(payment) {
    // Polar wants an amount; what's still refundable is the whole order unless someone refunded part of it in Polar.
    const order = await api.call<{ refundable_amount?: number }>("GET", `/v1/orders/${encodeURIComponent(payment.charge_id)}`);
    const amount = order.refundable_amount ?? payment.amount ?? 0;
    if (amount <= 0) return;
    try {
      await api.call("POST", "/v1/refunds/", { order_id: payment.charge_id, reason: "customer_request", amount });
    } catch (error) {
      if (error instanceof PolarFailure && error.type === "RefundedAlready") return;
      throw error;
    }
  },
});
