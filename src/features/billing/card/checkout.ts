import type { LicenseRecord } from "../../../infrastructure/billing/licenses";
import { logger } from "../../../shared/logging/logger";
import { settings } from "../../settings/settings";
import type { Billing } from "../billing";
import { renewing } from "../payments";
import { cardPlans, kindOf, planOf, planOfProduct } from "../plans";
import { sells } from "../providers";

/** Polar's product for a plan, or undefined when it isn't set up. */
export const productOf = (plan: string) => planOf(plan)?.product || undefined;

export { planOfProduct };

/** Why the backend won't make a checkout, as the code an API answers with. */
export class CheckoutRefused extends Error {
  constructor(readonly code: "CARD_OFF" | "PLAN_UNAVAILABLE" | "LICENSE_BLOCKED" | "ALREADY_RENEWING") {
    super(code);
  }
}

export interface Checkout {
  id: string;
  url: string;
  expires_at: string | null;
}

/**
 * Makes a Polar checkout for [license] and [plan]. The license id and the plan go into its metadata, which Polar
 * copies to the order and the subscription, so `order.paid` finds the license; only the backend can set it. A
 * month and a year are subscriptions: a month renews every 30 days, a year every 365 (decision-7).
 */
export const createCheckout = async (
  billing: Billing,
  license: LicenseRecord,
  planId: string,
  options: { successUrl?: string; returnUrl?: string; locale?: string } = {},
): Promise<Checkout> => {
  if (!billing.polar || !sells("polar")) throw new CheckoutRefused("CARD_OFF");
  const plan = cardPlans(kindOf(license)).find((p) => p.id === planId);
  const product = plan?.product;
  if (!plan || !product) throw new CheckoutRefused("PLAN_UNAVAILABLE");
  if (license.blocked_at || license.revoked_at) throw new CheckoutRefused("LICENSE_BLOCKED");
  // One subscription at a time: a second one would be charged alongside the first.
  if (await renewing(billing, license)) throw new CheckoutRefused("ALREADY_RENEWING");
  const made = await billing.polar.call<{ id: string; url: string; expires_at?: string }>("POST", "/v1/checkouts/", {
    products: [product],
    metadata: { license: license.id, plan: plan.id },
    ...(options.successUrl ? { success_url: options.successUrl } : {}),
    ...(options.returnUrl ? { return_url: options.returnUrl } : {}),
    ...(options.locale ? { locale: options.locale } : {}),
  });
  logger.info(`Card checkout for license ${license.id} (${plan.id}) created`);
  return { id: made.id, url: made.url, expires_at: made.expires_at ?? null };
};
