import { Schema, model } from "mongoose";

/** A Minecraft server's subscription: who claimed it in Telegram, and how it renews. The secret is kept as SHA-256 only. */
export interface LicenseDocument {
  id: string;
  secret_hash: string;
  /** Since 6.12: `solo` for one player in their own game; absent for a server, as every license before. */
  kind?: "solo";
  /** A Solo license's player, by pseudonym on its tenant: the first who asked. Nobody else may ask on it. */
  player?: string;
  player_bound_at?: Date;
  /** When the payer last handed the Solo license to another player in the bot, for SOLO_RELEASE_DAYS. */
  released_at?: Date;
  /** The server's name as the plugin sent it, for the bot. */
  name?: string;
  created_at: Date;
  claim_hash?: string;
  claim_expires?: Date;
  telegram_user_id?: number;
  telegram_chat_id?: number;
  language?: string;
  plan?: string;
  renews: boolean;
  subscription_charge_id?: string;
  last_payment_at?: Date;
  /** When the payer stopped the subscription's renewal in the bot. */
  stopped_at?: Date;
  /** Blocked in the admin panel: no questions and no payments until unblocked. */
  blocked_at?: Date;
  /** Refunded and revoked in the admin panel: its key stops working for good, and the server takes a new license. */
  revoked_at?: Date;
  /**
   * Since 7.0: the trial budget this license runs on, its own or the one of a server it was recognised as. Set once,
   * so a license gets one trial; an admin may give it another by hand.
   */
  trial_grant?: string;
  /** Since 7.0: max-players as /allay link sent it, for recognising the server when it never registered one. */
  max_players?: number;
  /**
   * Since 7.0: the email of whoever pays for it by card, from Polar (decision-7): to move a subscription to a new
   * license, and for notices the terms or a breach require. Never for marketing, never logged; it goes with the license.
   */
  payer_email?: string;
  /**
   * Since 7.0: the license this one's subscription moved to when license.key was lost (`billing/transfer.ts`). A Stars
   * renewal still names this license in its payload, which Telegram never changes, so `book()` follows this link.
   */
  moved_to?: string;
  moved_at?: Date;
  /** Since 7.0: the Telegram account that moved it in the bot, for its limit of moves in 30 days. */
  moved_by?: number;
  /**
   * Since 7.0 (TASK-10.11): another Telegram account asked the payer to hand the server over. It moves when the payer
   * agrees or after HANDOVER_DAYS from `at` without an answer; until then the license stays the payer's.
   */
  handover?: { to: number; chat: number; language: string; at: Date };
  /** Since 7.0 (TASK-10.9): the end of the paid period whose payer in Stars heard it was near, so they hear it once. */
  ending_noticed?: Date;
  /** Since 7.0 (TASK-10.9): the same end, once its last day's notice went out. */
  ending_today?: Date;
  /**
   * Since 7.0 (TASK-11.2): the first payment of a subscription a switch of plans replaced, while its provider hasn't
   * ended it (Polar's revoke or Telegram's cancel failed). A renewal of it still goes back; the admin panel shows it.
   */
  unended_subscription?: string;
  /**
   * Since 7.0 (TASK-16): the license's own limits, an admin's from its page, by setting key; a missing key takes the
   * common value. They count for each server of the license (`server-limits.ts`).
   */
  limits?: Record<string, number>;
}

const licenseSchema = new Schema<LicenseDocument>({
  id: { type: String, required: true, unique: true },
  secret_hash: { type: String, required: true },
  kind: { type: String, enum: ["solo"] },
  player: String,
  player_bound_at: Date,
  released_at: Date,
  name: { type: String, maxlength: 64 },
  created_at: { type: Date, default: Date.now },
  claim_hash: { type: String, index: { sparse: true } },
  claim_expires: Date,
  telegram_user_id: { type: Number, index: { sparse: true } },
  telegram_chat_id: Number,
  language: String,
  plan: String,
  renews: { type: Boolean, default: false },
  subscription_charge_id: String,
  last_payment_at: Date,
  stopped_at: Date,
  blocked_at: Date,
  revoked_at: Date,
  trial_grant: String,
  max_players: Number,
  payer_email: { type: String, maxlength: 320, index: { sparse: true } },
  moved_to: { type: String, index: { sparse: true } },
  moved_at: Date,
  moved_by: { type: Number, index: { sparse: true } },
  handover: { type: { to: Number, chat: Number, language: String, at: Date }, default: undefined, _id: false },
  ending_noticed: Date,
  ending_today: Date,
  unended_subscription: String,
  limits: { type: Schema.Types.Mixed, default: undefined },
});

// The hourly look for hand-overs nobody answered.
licenseSchema.index({ "handover.at": 1 }, { partialFilterExpression: { "handover.at": { $exists: true } } });

/** One budget window a payment opened: dollars the server may spend between `starts` and `ends`. */
export interface GrantDocument {
  id: string;
  license: string;
  payment?: string;
  budget: number;
  spent: number;
  starts: Date;
  ends: Date;
  /** Since 7.0: a trial budget, which counts against the trials' shared windows; licenses may share one. */
  trial?: boolean;
  /** Since 7.0: a year's pool, at most `cap` dollars per 30 days from `starts`; `period_spent` counts the 30 days `period`. */
  cap?: number;
  period?: number;
  period_spent?: number;
  /** Since 7.0: the tier it buys (`tiers.ts`); absent is the default tier, Basic. */
  tier?: string;
  /** Since 7.0: a switch's bonus, bought with what these payments' windows were still worth (TASK-10.5). */
  bonus_from?: string[];
  /** Since 7.0: what that bonus was bought with, by currency, and the dollars each part became (TASK-11.1). */
  bonus_worth?: Array<{ currency: string; amount: number; usd: number }>;
  /** Since 7.0: a top-up (TASK-10.6), spent after the plan's windows and only while a plan runs; it never extends the plan. */
  topup?: boolean;
}

const grantSchema = new Schema<GrantDocument>({
  id: { type: String, required: true, unique: true },
  license: { type: String, required: true, index: true },
  payment: { type: String, index: { sparse: true } },
  budget: { type: Number, required: true, min: 0 },
  spent: { type: Number, default: 0 },
  starts: { type: Date, required: true },
  ends: { type: Date, required: true },
  trial: Boolean,
  cap: { type: Number, min: 0 },
  period: Number,
  period_spent: Number,
  tier: String,
  bonus_from: { type: [String], default: undefined, index: { sparse: true } },
  bonus_worth: { type: [{ _id: false, currency: { type: String, required: true }, amount: { type: Number, required: true }, usd: { type: Number, required: true } }], default: undefined },
  topup: Boolean,
});

// The hourly look for paid plans that end soon (TASK-10.9).
grantSchema.index({ ends: 1 });
// The trials' windows read every trial of the last 30 days.
grantSchema.index({ trial: 1, starts: -1 }, { partialFilterExpression: { trial: true } });

/** A payment: Telegram Stars, or since 7.0 a card. The charge id is what a refund needs. */
export interface PaymentDocument {
  /** Telegram's charge id for Stars; the card provider's order id for a card. */
  charge_id: string;
  license: string;
  plan: string;
  /** Since 7.0: `card`; absent for Stars, as every payment before. */
  method?: "card";
  /** Stars paid; 0 for a card. */
  stars: number;
  /** A card payment's amount in minor units (cents) and its currency. */
  amount?: number;
  currency?: string;
  /** The card provider's subscription and customer this payment belongs to. */
  subscription?: string;
  customer?: string;
  /** Who paid in Telegram; a card payment has none. */
  telegram_user_id?: number;
  at: Date;
  recurring: boolean;
  /** Since 7.0: a card subscription moved to another product; the difference it paid opened no window. */
  change?: boolean;
  /** Since 7.0: a switch of plans, and the payments whose open windows it closed. */
  switched_from?: string[];
  /** Since 7.0: the first payment of the subscription that switch ended (TASK-11.1). */
  ended_subscription?: string;
  /** Since 7.0: a top-up (plan `topup`, TASK-10.6), and the dollars of budget it bought. */
  topup?: number;
  refunded_at?: Date;
  /** Set once by the delivery that opens the payment's budget windows, so a second delivery at the same moment can't. */
  granted?: boolean;
}

const paymentSchema = new Schema<PaymentDocument>({
  charge_id: { type: String, required: true, unique: true },
  license: { type: String, required: true, index: true },
  plan: { type: String, required: true },
  method: { type: String, enum: ["card"] },
  stars: { type: Number, required: true },
  amount: Number,
  currency: String,
  subscription: { type: String, index: { sparse: true } },
  customer: String,
  telegram_user_id: Number,
  at: { type: Date, default: Date.now },
  recurring: { type: Boolean, default: false },
  change: Boolean,
  switched_from: { type: [String], default: undefined },
  ended_subscription: String,
  topup: Number,
  refunded_at: Date,
  granted: Boolean,
});

paymentSchema.index({ at: -1 });

export const LicenseModel = model<LicenseDocument>("License", licenseSchema);
export const GrantModel = model<GrantDocument>("Grant", grantSchema);
export const PaymentModel = model<PaymentDocument>("Payment", paymentSchema);
