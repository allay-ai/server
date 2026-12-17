import { Schema, model } from "mongoose";

/**
 * Since 6.37 (TASK-9): what an admin sells beyond the plans. A personal offer is one license's own plan; a promo code
 * lowers a price or gives a budget outright; Polar's products the backend made itself are kept so it makes each once.
 */

export interface OfferDocument {
  /** Ten lower-case letters and digits; the offer sells as the plan `offer_<id>`. */
  id: string;
  license: string;
  kind: "server" | "solo";
  tier?: string;
  days: number;
  budget: number;
  cap?: number;
  /** Renews by itself: in Stars only a 30-day offer, by card a 30- or 365-day one. */
  renews: boolean;
  stars?: number;
  eur?: number;
  /** Its name for the payer, `en` at least; absent: “Personal offer” in each language. */
  names?: Record<string, string>;
  note?: string;
  created_at: Date;
  created_by: string;
  expires_at?: Date;
  withdrawn_at?: Date;
}

const offerSchema = new Schema<OfferDocument>(
  {
    id: { type: String, required: true, unique: true },
    license: { type: String, required: true, index: true },
    kind: { type: String, required: true },
    tier: String,
    days: { type: Number, required: true },
    budget: { type: Number, required: true },
    cap: Number,
    renews: { type: Boolean, required: true },
    stars: Number,
    eur: Number,
    names: { type: Map, of: String },
    note: String,
    created_at: { type: Date, required: true },
    created_by: { type: String, required: true },
    expires_at: Date,
    withdrawn_at: Date,
  },
  { versionKey: false },
);

export const OfferModel = model<OfferDocument>("Offer", offerSchema, "offers");

export interface PromoDocument {
  /** Upper-case letters and digits, 3–32. */
  code: string;
  /** Codes made together share it. */
  batch?: string;
  kind: "percent" | "amount" | "gift";
  /** percent: 1–100. */
  percent?: number;
  /** amount: euros off a card price, Stars off a Stars price; a code may hold one or both. */
  eur?: number;
  stars?: number;
  /** gift: a budget given without a payment. */
  gift?: { days: number; budget: number; tier?: string };
  /** Plans it lowers; empty: every plan on sale. Never a personal offer. */
  plans: string[];
  /** A card's renewals too (Polar's `forever`), or only the first payment (`once`); Stars keep a subscription's price anyway. */
  renewals: boolean;
  max_uses?: number;
  per_license: number;
  uses: number;
  starts_at?: Date;
  ends_at?: Date;
  disabled_at?: Date;
  /** Polar's discount for it, by mode (live, sandbox), made at its first card checkout. */
  discounts?: Record<string, string>;
  note?: string;
  created_at: Date;
  created_by: string;
}

const promoSchema = new Schema<PromoDocument>(
  {
    code: { type: String, required: true, unique: true },
    batch: { type: String, index: true },
    kind: { type: String, required: true },
    percent: Number,
    eur: Number,
    stars: Number,
    gift: { type: new Schema({ days: Number, budget: Number, tier: String }, { _id: false }), default: undefined },
    plans: { type: [String], default: [] },
    renewals: { type: Boolean, required: true },
    max_uses: Number,
    per_license: { type: Number, required: true },
    uses: { type: Number, required: true, default: 0 },
    starts_at: Date,
    ends_at: Date,
    disabled_at: Date,
    discounts: { type: Map, of: String },
    note: String,
    created_at: { type: Date, required: true, index: -1 },
    created_by: { type: String, required: true },
  },
  { versionKey: false },
);

export const PromoModel = model<PromoDocument>("Promo", promoSchema, "promos");

export interface PromoUseDocument {
  code: string;
  license: string;
  at: Date;
  method: "stars" | "card" | "gift";
  /** The payment it lowered; a gift's own id. One use per charge, however often a provider delivers it. */
  charge_id: string;
  plan?: string;
}

const promoUseSchema = new Schema<PromoUseDocument>(
  {
    code: { type: String, required: true },
    license: { type: String, required: true, index: true },
    at: { type: Date, required: true },
    method: { type: String, required: true },
    charge_id: { type: String, required: true },
    plan: String,
  },
  { versionKey: false },
);
promoUseSchema.index({ code: 1, charge_id: 1 }, { unique: true });
promoUseSchema.index({ code: 1, license: 1 });

export const PromoUseModel = model<PromoUseDocument>("PromoUse", promoUseSchema, "promo_uses");

export interface PolarProductDocument {
  /** `<mode>:<plan>:<cents>:<interval>`: a new price makes a new product, and the old one still renews what it sold. */
  key: string;
  product: string;
  plan: string;
  at: Date;
}

const polarProductSchema = new Schema<PolarProductDocument>(
  {
    key: { type: String, required: true, unique: true },
    product: { type: String, required: true, index: true },
    plan: { type: String, required: true },
    at: { type: Date, required: true },
  },
  { versionKey: false },
);

export const PolarProductModel = model<PolarProductDocument>("PolarProduct", polarProductSchema, "polar_products");
