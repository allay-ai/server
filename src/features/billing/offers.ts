import type { OfferRecord } from "../../infrastructure/billing/commerce";
import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import type { Billing } from "../../entities/license/lib/billing";
import { DEFAULT_TIER, type Plan, kindOf, planOf } from "../../entities/license/lib/plans";

/**
 * Personal offers (since 7.0, TASK-9): a plan an admin makes in the panel for one license, with its own tier, period,
 * budget, and prices. It sells as the plan `offer_<id>` on that license's pay page and in the bot, by card and in
 * Stars, and only there. A withdrawn or expired offer sells no more, while what it sold renews and reads as before, so
 * an offer is never deleted while its license lives.
 */

export const OFFER_PREFIX = "offer_";
export const OFFER_ID = /^[a-z0-9]{10}$/;

/** An offer's own names, or the stock ones the bot and the site translate. */
export const OFFER_NAMES = { en: "Personal offer", ru: "Персональное предложение", es: "Oferta personal", pt: "Oferta pessoal", de: "Persönliches Angebot" };

export const isOfferPlan = (id: string) => id.startsWith(OFFER_PREFIX);

/** Whether an offer may be bought now: not withdrawn, not past its date. */
export const offerOpen = (offer: Pick<OfferRecord, "withdrawn_at" | "expires_at">, now: Date) => !offer.withdrawn_at && (!offer.expires_at || offer.expires_at > now);

/** An offer as the plan it sells. */
export const offerPlan = (offer: OfferRecord, now: Date): Plan => ({
  id: `${OFFER_PREFIX}${offer.id}`,
  kind: offer.kind === "solo" ? "solo" : "server",
  tier: offer.tier ?? DEFAULT_TIER,
  stars: offer.stars ?? null,
  eur: offer.eur ?? null,
  days: offer.days,
  budget: offer.budget,
  ...(offer.cap !== undefined ? { cap: offer.cap } : {}),
  windows: 1,
  // Telegram renews a Stars subscription every 30 days and no other way.
  subscription: offer.renews && offer.days === 30,
  sale: offerOpen(offer, now),
  cardRenews: offer.renews && (offer.days === 30 || offer.days === 365),
  custom: true,
  names: { ...OFFER_NAMES, ...(offer.names ?? {}) },
});

/** A plan by id, a personal offer included: payments and renewals name any of them. */
export const resolvePlan = async (billing: Billing, id: string): Promise<Plan | undefined> => {
  if (!isOfferPlan(id)) return planOf(id);
  const offer = await billing.commerce.offer(id.slice(OFFER_PREFIX.length));
  return offer ? offerPlan(offer, billing.now()) : undefined;
};

/** The offers [license] may buy now, as plans, newest first. */
export const offersFor = async (billing: Billing, license: LicenseRecord): Promise<Plan[]> => {
  const now = billing.now();
  return (await billing.commerce.offers(license.id)).filter((o) => offerOpen(o, now) && o.kind === kindOf(license)).map((o) => offerPlan(o, now));
};

/** Whether [plan] belongs to [license]: every plan of its kind, and an offer only to the license it was made for. */
export const planFor = async (billing: Billing, license: LicenseRecord, plan: Plan) => {
  if (plan.kind !== kindOf(license)) return false;
  if (!isOfferPlan(plan.id)) return true;
  return (await billing.commerce.offer(plan.id.slice(OFFER_PREFIX.length)))?.license === license.id;
};

/** How a card renews a plan: every month or year in Polar, or not at all (a one-time product). */
export const cardInterval = (plan: Plan, offer?: Pick<OfferRecord, "renews">): "month" | "year" | null => {
  if (offer && !offer.renews) return null;
  if (plan.days === 30) return "month";
  if (plan.days === 365) return "year";
  return null;
};
