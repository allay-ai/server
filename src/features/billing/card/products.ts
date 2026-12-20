import { logger } from "../../../shared/logging/logger";
import type { Billing } from "../../../entities/license/lib/billing";
import { OFFER_PREFIX, cardInterval, isOfferPlan } from "../offers";
import { type BuiltInPlan, type Plan, customName } from "../../../entities/license/lib/plans";
import { PLAN_NAMES } from "../stars/telegram.texts";
import { sandbox } from "../../../infrastructure/polar/polar.client";
import { settings } from "../../../shared/infra/settings/settings";
import { TOPUP_PLAN } from "../topups";

/**
 * Polar's product for a plan (since 7.0, decision-9): the one its settings name, or one the backend made itself through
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

/**
 * Polar's product for top-ups (since 7.0, TASK-10.6): one product bought once, made by the backend and kept like a
 * plan's. Its catalog price never sells: each checkout carries its own price for the amount picked.
 */
export const topupProduct = async (billing: Billing): Promise<string | undefined> => {
  if (!billing.polar) return undefined;
  const key = `${sandbox() ? "sandbox" : "live"}:${TOPUP_PLAN}:once`;
  const kept = await billing.commerce.product(key);
  if (kept) return kept;
  const made = await billing.polar.call<{ id: string }>("POST", "/v1/products/", {
    name: "Allay · Top-up",
    prices: [{ amount_type: "fixed", price_currency: "eur", price_amount: Math.round(settings.get("TOPUP_MIN_EUR") * 100), tax_behavior: "inclusive" }],
    metadata: { plan: TOPUP_PLAN },
  });
  await billing.commerce.saveProduct(key, made.id, TOPUP_PLAN, billing.now());
  logger.info("Made Polar's product for top-ups");
  return (await billing.commerce.product(key)) ?? made.id;
};
