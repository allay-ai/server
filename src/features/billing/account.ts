import type { LicenseRecord, PaymentRecord } from "../../infrastructure/billing/licenses";
import { windowsOf } from "../../infrastructure/billing/licenses";
import type { PromoRecord } from "../../infrastructure/billing/commerce";
import { settings } from "../../shared/infra/settings/settings";
import { type Billing, statusFrom } from "../../entities/license/lib/billing";
import { type PaymentMethodId, methodOf } from "../../entities/license/lib/methods";
import { isOfferPlan, offersFor, resolvePlan } from "./offers";
import { renewing } from "./payments";
import { type Plan, type Quota, kindOf, plans, quotaOf, soloOn } from "../../entities/license/lib/plans";
import { eurWith, starsWith } from "./promos";
import { sells } from "./providers";
import { bonusFor, creditsOf } from "./switch";
import { runningTier } from "../../entities/license/lib/tiers";
import { cardPresets, cardTopupUsd, starPresets, starTopupUsd, topupRoom } from "./topups";

export { type Credit, bonusFor, creditsOf } from "./switch";

/**
 * What a server may buy now and where it stands (since 7.0, TASK-10.4): one answer for the plugin's
 * `GET /api/v2/license`, the site's pay page (the server's cabinet), and the bot. Each draws its own screen from it, and
 * the sums are made here only. Operators see percentages, never dollars, so nothing below names a budget; nothing names a
 * secret, an email, a Telegram id, or an address either.
 */

/** Countries where a card isn't offered at all, only Stars (decision-10): Polar takes no buyers from Russia. */
export const STARS_ONLY = new Set(["RU", "BY"]);

/** A country code as a plugin's GeoIP or Cloudflare gives it, or undefined for anything else. It's never kept. */
export const countryOf = (value: string | null | undefined) => (value && /^[A-Za-z]{2}$/.test(value.trim()) ? value.trim().toUpperCase() : undefined);

/** A plan's limit as operators see it: its 30 days for a year with a cap, else its whole budget. */
export const limitOf = (plan: Pick<Plan, "budget" | "cap">) => plan.cap ?? plan.budget;

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);

export { cardTopupUsd, starTopupUsd } from "./topups";

/** What a plan costs this license now: Stars in the bot, euros by card; null where that way doesn't sell it now. */
export interface PlanOffer {
  id: string;
  tier: string;
  days: number;
  stars: number | null;
  eur: number | null;
  stars_promo?: number | null;
  eur_promo?: number | null;
  name?: Record<string, string>;
  questions?: number | null;
  offer?: true;
  stars_renews: boolean;
  card_renews: boolean;
  /** Switching to it from the paid plan running now: the bonus on top of its limit, and the new limit against today's. */
  switch?: { bonus_percent: number; limit_percent: number | null };
}

export interface AccountOptions {
  /** The buyer's country (the plugin's GeoIP, Cloudflare's on the site); RU and BY see no card. */
  country?: string;
  /** A discount code the pay page asked about, which adds the lowered prices. */
  promo?: PromoRecord;
}

/**
 * Everything a screen about one server needs: the status `GET /api/v2/license` always answered, the tier, the trial's
 * end, how the subscription is paid, the plans with their switch, the top-ups, and the ways to pay, the default first.
 */
export const accountOf = async (billing: Billing, license: LicenseRecord, options: AccountOptions = {}) => {
  const now = billing.now();
  const windows = await windowsOf(billing.licenses, license);
  const quota: Quota = quotaOf(windows, now);
  const subscription = license.subscription_charge_id ? await billing.licenses.payment(license.subscription_charge_id) : null;
  const status = statusFrom(license, windows, quota, subscription, now);
  const kind = kindOf(license);
  const starsOnly = !!options.country && STARS_ONLY.has(options.country);

  // A Solo license buys only while SOLO_PLANS is on, a blocked one nothing; one subscription at a time, as the bot.
  const closed = !!license.blocked_at || (kind === "solo" && !soloOn());
  const sold: Plan[] = closed ? [] : [...(await offersFor(billing, license)), ...plans(kind)];
  const busy = await renewing(billing, license);
  const stars = !!billing.bot.username && sells("stars");
  // A plan without Polar's product in the settings gets one the backend makes at checkout.
  const card = !!billing.polar && sells("polar") && !starsOnly;

  // The paid windows open now, which a switch and a top-up stand on.
  const ids = [...new Set(windows.filter((g) => !g.trial && !g.topup && g.payment && g.ends > now).map((g) => g.payment!))];
  const payments = new Map<string, PaymentRecord>();
  for (const id of ids) {
    const p = await billing.licenses.payment(id);
    if (p && !p.refunded_at) payments.set(id, p);
  }
  const paidOpen = windows.some((g) => !g.trial && !g.topup && g.payment && payments.has(g.payment) && g.starts <= now && now < g.ends);
  // An offer that's withdrawn or past its date still runs what it sold, and a switch from it still credits it.
  const current = paidOpen && license.plan ? (sold.find((p) => p.id === license.plan) ?? (await resolvePlan(billing, license.plan))) : undefined;
  const credits = current ? creditsOf(windows, payments, now) : [];

  const offers: PlanOffer[] = sold.map((plan) => {
    // While a subscription renews, the same plan again would be a second one charged alongside; another plan is a
    // switch (TASK-10.5), which ends the running one once it's paid.
    const second = busy && (!current || plan.id === current.id);
    const inStars = stars && plan.stars !== null && !(second && plan.subscription) ? plan.stars : null;
    const byCard = card && !second && plan.eur !== null ? plan.eur : null;
    // Only where it sells now: a switch quoted for a plan nobody can pay for here would promise nothing.
    const bonus = credits.length && plan.id !== current?.id && (inStars !== null || byCard !== null) ? bonusFor(plan, credits) : 0;
    const limit = limitOf(plan);
    return {
      id: plan.id,
      tier: plan.tier,
      days: plan.days,
      stars: inStars,
      eur: byCard,
      ...(options.promo && options.promo.kind !== "gift"
        ? { stars_promo: inStars !== null ? starsWith(plan, options.promo) : null, eur_promo: byCard !== null ? eurWith(plan, options.promo) : null }
        : {}),
      // A plan of your own from allay.toml, or an offer: its names by language and about how many questions it buys.
      ...(plan.custom ? { name: plan.names ?? { en: plan.id }, questions: plan.questions ?? null } : {}),
      ...(isOfferPlan(plan.id) ? { offer: true as const } : {}),
      // Stars renew a 30-day plan only; a card renews a month and a year (decision-7), and an offer as its admin chose.
      stars_renews: plan.subscription,
      card_renews: plan.cardRenews ?? true,
      ...(bonus > 0 ? { switch: { bonus_percent: percent(bonus, limit) ?? 0, limit_percent: current ? percent(limit + bonus, limitOf(current)) : null } } : {}),
    };
  });

  // How the subscription that renews it is paid, which says where it stops: the bot, or Polar's portal.
  const method: PaymentMethodId | null = subscription && license.renews ? methodOf(subscription) : null;
  const methods: PaymentMethodId[] = [];
  if (card && offers.some((p) => p.eur !== null)) methods.push("card");
  if (stars && offers.some((p) => p.stars !== null)) methods.push("stars");
  // The way this license paid last, where it still sells; else the card, which most of the world pays with.
  const last = (await billing.licenses.payments({ license: license.id, limit: 1 }))[0];
  const usual = last ? methodOf(last) : undefined;
  if (usual && methods.includes(usual)) methods.sort((a, b) => (a === usual ? -1 : b === usual ? 1 : 0));

  const tier = status.active ? runningTier(windows, now).id : null;
  // Top-ups (TASK-10.6): only on top of a paid plan, for its tier, as far as TOPUP_LIMIT_30_DAYS leaves room.
  const topupLimit = current ? limitOf(current) : 0;
  const room = current && !license.blocked_at ? await topupRoom(billing, license) : 0;
  const fits = (usd: number) => usd > 0 && usd <= room + 1e-9;
  const presets = room > 0
    ? [
        ...(card ? cardPresets().filter((eur) => fits(cardTopupUsd(eur))).map((eur) => ({ method: "card" as const, eur, percent: percent(cardTopupUsd(eur), topupLimit) ?? 0 })) : []),
        ...(stars ? starPresets().filter((n) => fits(starTopupUsd(n))).map((n) => ({ method: "stars" as const, stars: n, percent: percent(starTopupUsd(n), topupLimit) ?? 0 })) : []),
      ]
    : [];
  // What's left of the top-ups open now, as a share of the plan's limit.
  const topupLeft = windows.filter((g) => g.topup && g.starts <= now && now < g.ends).reduce((sum, g) => sum + Math.max(0, g.budget - g.spent), 0);

  // A switch's bonus open now (TASK-10.5), on top of the plan's limit, so a cabinet shows the bigger limit after it.
  const bonus = windows.filter((g) => g.bonus_from && g.starts <= now && now < g.ends).reduce((sum, g) => sum + g.budget, 0);

  return {
    quota,
    status,
    tier,
    bonus_percent: bonus > 0 && current ? percent(bonus, limitOf(current)) : null,
    // Since 7.0 (TASK-10.6): the top-ups' money left, “+N %” on top of the plan's limit; null without one.
    topup_percent: topupLeft > 0 && current ? percent(topupLeft, limitOf(current)) : null,
    trial_ends_at: status.trial ? (windows.find((g) => g.id === license.trial_grant)?.ends.toISOString() ?? null) : null,
    method,
    plans: offers,
    // Top-ups for the tier running now, each as “+N % to the limit” (decision-10).
    topups: { available: presets.length > 0, tier: current ? current.tier : null, presets },
    methods,
    method_default: methods[0] ?? null,
  };
};

export type Account = Awaited<ReturnType<typeof accountOf>>;

/** What `GET /api/v2/license` answers: the fields plugins before 7.0 read, as they were, then the account's. */
export const licenseView = (account: Account) => ({
  ...account.status,
  tier: account.tier,
  bonus_percent: account.bonus_percent,
  topup_percent: account.topup_percent,
  trial_ends_at: account.trial_ends_at,
  method: account.method,
  plans: account.plans,
  topups: account.topups,
  methods: account.methods,
  method_default: account.method_default,
});
