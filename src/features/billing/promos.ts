import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import type { PromoRecord } from "../../infrastructure/billing/commerce";
import { logger } from "../../shared/logging/logger";
import type { Billing } from "../../entities/license/lib/billing";
import { sandbox } from "../../infrastructure/polar/polar.client";
import { isOfferPlan } from "./offers";
import { oneAtATime } from "./queue";
import { DEFAULT_TIER, type Plan } from "../../entities/license/lib/plans";

/**
 * Promo codes (since 7.0, TASK-9): a percentage or an amount off a plan's price, or a gift of days and a budget without
 * a payment. An admin makes one code or a batch in the panel, with limits on uses in all and per license, dates, the
 * plans it lowers, and whether a card's renewals keep the discount. The pay page takes `?promo=`, the bot a button
 * and /promo. A card gets Polar's discount by id (decision-9: no code in Polar, so nobody types it past these limits);
 * Stars get a cheaper invoice, and a Stars subscription keeps its price on every renewal, since Telegram can't change it.
 */

export const PROMO_CODE = /^[A-Z0-9]{3,32}$/;

/** What someone typed, as the code it means: upper case, without spaces and dashes. */
export const codeOf = (text: string) => text.trim().toUpperCase().replace(/[\s-]+/g, "");

export type PromoProblem = "unknown" | "disabled" | "not_started" | "expired" | "used_up" | "used" | "plan" | "kind";

export type Checked = { ok: true; promo: PromoRecord } | { ok: false; problem: PromoProblem };

/**
 * Whether [code] works for [license] now, and for [plan] when one is given: it exists, runs, has uses left in all and
 * for this license, and lowers that plan (a gift lowers none). Counting a use happens when the payment comes.
 */
export const checkPromo = async (billing: Billing, code: string, license: Pick<LicenseRecord, "id">, plan?: Plan): Promise<Checked> => {
  const normal = codeOf(code);
  if (!PROMO_CODE.test(normal)) return { ok: false, problem: "unknown" };
  const promo = await billing.commerce.promo(normal);
  if (!promo) return { ok: false, problem: "unknown" };
  const now = billing.now();
  if (promo.disabled_at) return { ok: false, problem: "disabled" };
  if (promo.starts_at && promo.starts_at > now) return { ok: false, problem: "not_started" };
  if (promo.ends_at && promo.ends_at <= now) return { ok: false, problem: "expired" };
  if (promo.max_uses !== undefined && promo.uses >= promo.max_uses) return { ok: false, problem: "used_up" };
  if ((await billing.commerce.usedBy(promo.code, license.id)) >= promo.per_license) return { ok: false, problem: "used" };
  if (plan && !lowers(promo, plan)) return { ok: false, problem: "plan" };
  return { ok: true, promo };
};

/** Whether a discount code lowers [plan]: never a gift's, never a personal offer, only its plans when it names some. */
export const lowers = (promo: PromoRecord, plan: Pick<Plan, "id">) =>
  promo.kind !== "gift" && !isOfferPlan(plan.id) && (!promo.plans.length || promo.plans.includes(plan.id));

const cents = (eur: number) => Math.round(eur * 100) / 100;

/** [plan]'s price in Stars with [promo], or null when it doesn't lower it in Stars. Telegram wants at least 1 Star. */
export const starsWith = (plan: Plan, promo: PromoRecord): number | null => {
  if (plan.stars === null || !lowers(promo, plan)) return null;
  if (promo.kind === "percent" && promo.percent) return Math.max(1, Math.round((plan.stars * (100 - promo.percent)) / 100));
  if (promo.kind === "amount" && promo.stars) return Math.max(1, plan.stars - promo.stars);
  return null;
};

/** [plan]'s price by card with [promo], or null when it doesn't lower it by card. */
export const eurWith = (plan: Plan, promo: PromoRecord): number | null => {
  if (plan.eur === null || !lowers(promo, plan)) return null;
  if (promo.kind === "percent" && promo.percent) return Math.max(0, cents((plan.eur * (100 - promo.percent)) / 100));
  if (promo.kind === "amount" && promo.eur) return Math.max(0, cents(plan.eur - promo.eur));
  return null;
};

/** Counts a code's use for a payment, once per charge; a use over the limit is logged, never refused: the money came. */
export const countUse = async (billing: Billing, code: string, license: string, chargeId: string, method: "stars" | "card", plan: string) => {
  const promo = await billing.commerce.promo(codeOf(code));
  if (!promo) return;
  const counted = await billing.commerce.use({ code: promo.code, license, at: billing.now(), method, charge_id: chargeId, plan });
  if (counted) logger.info(`Promo code used by license ${license} for ${plan}`);
};

/**
 * Whether a payment with [code] for [license] would go past the code's limits: the uses per license, and for Stars the
 * uses in all (Polar holds a card discount to its own `max_redemptions`). A code gone since counts as not spent: the
 * payer saw the price when it was valid.
 */
export const promoSpent = async (billing: Billing, code: string, license: string, method: "stars" | "card") => {
  const promo = await billing.commerce.promo(codeOf(code));
  if (!promo) return false;
  if ((await billing.commerce.usedBy(promo.code, license)) >= promo.per_license) return true;
  return method === "stars" && promo.max_uses !== undefined && promo.uses >= promo.max_uses;
};

/**
 * Redeems a gift code for [license]: a budget window of its days and dollars on its tier, from now, without a payment.
 * Null when the code isn't a gift or doesn't work for this license; the use counts at once.
 */
export const redeemGift = (billing: Billing, code: string, license: LicenseRecord) => oneAtATime(license.id, () => giftOn(billing, code, license));

/** In the license's queue: two redeems sent at once would both pass the per-license check before either counts. */
const giftOn = async (billing: Billing, code: string, license: LicenseRecord) => {
  const checked = await checkPromo(billing, code, license);
  if (!checked.ok) return checked;
  const { promo } = checked;
  if (promo.kind !== "gift" || !promo.gift) return { ok: false as const, problem: "kind" as PromoProblem };
  const now = billing.now();
  const counted = await billing.commerce.use(
    { code: promo.code, license: license.id, at: now, method: "gift", charge_id: `gift:${license.id}:${crypto.randomUUID()}` },
    promo.max_uses,
  );
  if (!counted) return { ok: false as const, problem: "used_up" as PromoProblem };
  const tier = promo.gift.tier && promo.gift.tier !== DEFAULT_TIER ? { tier: promo.gift.tier } : {};
  const grant = await billing.licenses.grant(license.id, { budget: promo.gift.budget, starts: now, ends: new Date(now.getTime() + promo.gift.days * 86_400_000), ...tier });
  logger.info(`License ${license.id} redeemed a gift code: ${promo.gift.days} days`);
  return { ok: true as const, promo, grant };
};

/**
 * Polar's discount for [promo] in the current mode, made at its first card checkout (decision-9): no code, so it applies
 * only through the backend's checkout; a percentage or euros off; `forever` when renewals keep it, `once` otherwise;
 * the code's total uses and dates. Its id stays on the code.
 */
export const polarDiscount = async (billing: Billing, promo: PromoRecord): Promise<string> => {
  const mode = sandbox() ? "sandbox" : "live";
  const kept = promo.discounts?.[mode];
  if (kept) return kept;
  if (!billing.polar) throw new Error("Polar isn't set up");
  const made = await billing.polar.call<{ id: string }>("POST", "/v1/discounts/", {
    name: promo.code,
    ...(promo.kind === "percent" ? { type: "percentage", basis_points: Math.round((promo.percent ?? 0) * 100) } : { type: "fixed", amounts: { eur: Math.round((promo.eur ?? 0) * 100) } }),
    duration: promo.renewals ? "forever" : "once",
    ...(promo.max_uses !== undefined ? { max_redemptions: promo.max_uses } : {}),
    ...(promo.starts_at ? { starts_at: promo.starts_at.toISOString() } : {}),
    ...(promo.ends_at ? { ends_at: promo.ends_at.toISOString() } : {}),
    metadata: { promo: promo.code },
  });
  await billing.commerce.updatePromo(promo.code, { discounts: { ...(promo.discounts ?? {}), [mode]: made.id } });
  logger.info(`Made Polar's discount for a promo code (${mode})`);
  return made.id;
};

/** What the pay page and the bot may say about a code: never its uses or anyone else's. */
export const promoView = (promo: PromoRecord) => ({
  code: promo.code,
  kind: promo.kind,
  ...(promo.percent !== undefined ? { percent: promo.percent } : {}),
  ...(promo.eur !== undefined ? { eur: promo.eur } : {}),
  ...(promo.stars !== undefined ? { stars: promo.stars } : {}),
  ...(promo.gift ? { gift: { days: promo.gift.days, tier: promo.gift.tier ?? DEFAULT_TIER } } : {}),
  plans: promo.plans,
  renewals: promo.renewals,
  ends_at: promo.ends_at?.toISOString() ?? null,
});

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** [count] codes of [prefix] and eight characters nobody misreads (no 0/O, 1/I). */
export const newCodes = (prefix: string, count: number) => {
  const codes = new Set<string>();
  while (codes.size < count) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    codes.add(prefix + [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join(""));
  }
  return [...codes];
};
