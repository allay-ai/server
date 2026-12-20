import type { LicenseRecord, PaymentRecord } from "../../../infrastructure/billing/licenses";
import type { PaymentMethod } from "../../../entities/license/lib/methods";
import type { TelegramApi } from "../../../infrastructure/telegram/telegram.client";
import { fill, textsOf } from "./telegram.texts";

/** How the backend names a server to its payer: the name the plugin sent, or the license id. */
const nameOf = (license: LicenseRecord) => license.name || license.id;

/** Telegram Stars as a payment method: the bot's API stops subscriptions and returns Stars. */
export const starsMethod = (api: TelegramApi): PaymentMethod => ({
  id: "stars",
  async stopRenewal(payment) {
    if (payment.telegram_user_id === undefined) return;
    await api.call("editUserStarSubscription", { user_id: payment.telegram_user_id, telegram_payment_charge_id: payment.charge_id, is_canceled: true });
  },
  async refund(payment) {
    await api.call("refundStarPayment", { user_id: payment.telegram_user_id, telegram_payment_charge_id: payment.charge_id });
  },
  async notifyRevoked(payments: PaymentRecord[], license: LicenseRecord) {
    // Who paid what: a server taken over in the bot may have had more than one payer.
    const payers = new Map<number, number>();
    for (const payment of payments) {
      if (payment.telegram_user_id !== undefined) payers.set(payment.telegram_user_id, (payers.get(payment.telegram_user_id) ?? 0) + payment.stars);
    }
    // A private chat's id is its user's, so each payer hears in the chat they paid from; the language is the account's.
    for (const [payer, back] of payers) {
      const language = (payer === license.telegram_user_id ? license.language : undefined) ?? "en";
      await api.call("sendMessage", { chat_id: payer, text: `${fill(textsOf(language).revoked, { stars: back, server: nameOf(license) })}` }).catch(() => undefined);
    }
  },
});
