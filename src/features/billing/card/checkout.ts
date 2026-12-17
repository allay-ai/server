import type { LicenseRecord } from "../../../infrastructure/billing/licenses";
import type { PromoRecord } from "../../../infrastructure/billing/commerce";
import { logger } from "../../../shared/logging/logger";
import type { Billing } from "../billing";
import { alongside } from "../payments";
import { kindOf, planOf, planOfProduct, type Plan } from "../plans";
import { planFor, resolvePlan } from "../offers";
import { eurWith, polarDiscount } from "../promos";
import { sells } from "../providers";
import { productFor } from "./products";

/** Polar's product a plan's settings name, or undefined when the backend makes its own (since 7.0). */
export const productOf = (plan: string) => planOf(plan)?.product || undefined;

export { planOfProduct };

/** Why the backend won't make a checkout, as the code an API answers with. */
export class CheckoutRefused extends Error {
  constructor(readonly code: "CARD_OFF" | "PLAN_UNAVAILABLE" | "LICENSE_BLOCKED" | "ALREADY_RENEWING" | "PROMO_INVALID") {
    super(code);
  }
}

export interface Checkout {
  id: string;
  url: string;
  expires_at: string | null;
}

/**
 * Makes a Polar checkout for [license] and [plan], a personal offer included. The license id, the plan, and a promo
 * code go into its metadata, which Polar copies to the order and the subscription, so `order.paid` finds the license;
 * only the backend can set it. A month and a year are subscriptions: a month renews every 30 days, a year every 365
 * (decision-7); an offer renews as its admin chose. A plan without a product in the settings gets one the backend makes
 * (`products.ts`). A [promo] (since 7.0) puts its Polar discount on by id, and the payer can't change it.
 */
export const createCheckout = async (
  billing: Billing,
  license: LicenseRecord,
  wanted: Plan | string | undefined,
  options: { successUrl?: string; returnUrl?: string; locale?: string; promo?: PromoRecord } = {},
): Promise<Checkout> => {
  if (!billing.polar || !sells("polar")) throw new CheckoutRefused("CARD_OFF");
  const plan = typeof wanted === "string" ? await resolvePlan(billing, wanted) : wanted;
  if (!plan || plan.eur === null || !plan.sale || plan.kind !== kindOf(license) || !(await planFor(billing, license, plan))) throw new CheckoutRefused("PLAN_UNAVAILABLE");
  if (license.blocked_at || license.revoked_at) throw new CheckoutRefused("LICENSE_BLOCKED");
  // One subscription at a time: the same plan again would be charged alongside the first. Another plan is a switch
  // (TASK-10.5): its first payment ends the running subscription.
  if (await alongside(billing, license, plan)) throw new CheckoutRefused("ALREADY_RENEWING");
  if (options.promo && eurWith(plan, options.promo) === null) throw new CheckoutRefused("PROMO_INVALID");
  const product = await productFor(billing, plan);
  if (!product) throw new CheckoutRefused("PLAN_UNAVAILABLE");
  const discount = options.promo ? await polarDiscount(billing, options.promo) : undefined;
  const made = await billing.polar.call<{ id: string; url: string; expires_at?: string }>("POST", "/v1/checkouts/", {
    products: [product],
    metadata: { license: license.id, plan: plan.id, ...(options.promo ? { promo: options.promo.code } : {}) },
    // Discounts come only from our promo codes, whose limits the backend keeps: the payer types none in Polar's form.
    ...(discount ? { discount_id: discount } : {}),
    allow_discount_codes: false,
    ...(options.successUrl ? { success_url: options.successUrl } : {}),
    ...(options.returnUrl ? { return_url: options.returnUrl } : {}),
    ...(options.locale ? { locale: options.locale } : {}),
  });
  logger.info(`Card checkout for license ${license.id} (${plan.id}${discount ? ", with a promo code" : ""}) created`);
  return { id: made.id, url: made.url, expires_at: made.expires_at ?? null };
};
