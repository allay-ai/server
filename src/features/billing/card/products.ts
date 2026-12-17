import { logger } from "../../../shared/logging/logger";
import type { Billing } from "../billing";
import { OFFER_PREFIX, cardInterval, isOfferPlan } from "../offers";
import { type BuiltInPlan, type Plan, customName } from "../plans";
import { PLAN_NAMES } from "../../telegram/telegram.texts";
import { sandbox } from "./polar.client";

/**
 * Polar's product for a plan (since 6.37, decision-9): the one its settings name, or one the backend made itself through
 * Polar's API, tax inside the price as with the others, and kept in MongoDB under its mode, plan, price, and period. A new
 * price makes a new product; the old one goes on renewing what it sold, and `order.paid` finds the plan in the
 * checkout's metadata either way.
 */
export const productFor = async (billing: Billing, plan: Plan): Promise<string | undefined> => {
  if (plan.product) return plan.product;
  if (!billing.polar || plan.eur === null) return undefined;
  const offer = isOfferPlan(plan.id) ? await billing.commerce.offer(plan.id.slice(OFFER_PREFIX.length)) : null;
  if (isOfferPlan(plan.id) && !offer) return undefined;
  const interval = cardInterval(plan, offer ?? undefined);
  const cents = Math.round(plan.eur * 100);
  const key = `${sandbox() ? "sandbox" : "live"}:${plan.id}:${cents}:${interval ?? "once"}`;
  const kept = await billing.commerce.product(key);
  if (kept) return kept;
  const made = await billing.polar.call<{ id: string }>("POST", "/v1/products/", {
    name: `Allay · ${plan.custom ? customName(plan, "en") : PLAN_NAMES.en![plan.id as BuiltInPlan]}`.slice(0, 64),
    ...(interval ? { recurring_interval: interval, recurring_interval_count: 1 } : {}),
    prices: [{ amount_type: "fixed", price_currency: "eur", price_amount: cents, tax_behavior: "inclusive" }],
    metadata: { plan: plan.id },
  });
  await billing.commerce.saveProduct(key, made.id, plan.id, billing.now());
  logger.info(`Made Polar's product for ${plan.id} (${interval ?? "once"})`);
  return (await billing.commerce.product(key)) ?? made.id;
};
