import type { GrantRecord, LicenseRecord, PaymentRecord } from "../../infrastructure/billing/licenses";
import { windowsOf } from "../../infrastructure/billing/licenses";
import type { PromoRecord } from "../../infrastructure/billing/commerce";
import { settings } from "../settings/settings";
import { type Billing, statusFrom } from "./billing";
import { type PaymentMethodId, methodOf } from "./methods";
import { isOfferPlan, offersFor } from "./offers";
import { renewing } from "./payments";
import { type Plan, type Quota, kindOf, planOf, plans, quotaOf, soloOn } from "./plans";
import { eurWith, starsWith } from "./promos";
import { sells } from "./providers";
import { runningTier } from "./tiers";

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

/**
 * Top-ups (decision-10): bought only on top of a paid plan, for its tier, priced so that the money that stays is the
 * budget × 1.15. By card the presets are rounded up from that: €7.50 → $5, €14 → $10, €27 → $20, €66.50 → $50. In Stars
 * the budget is what the Stars bring (STAR_USD) ÷ 1.15. TASK-10.6 sells them; until then they show, but don't sell.
 */
export const TOPUP_MARKUP = 1.15;
export const CARD_TOPUPS = [
  { eur: 7.5, usd: 5 },
  { eur: 14, usd: 10 },
  { eur: 27, usd: 20 },
  { eur: 66.5, usd: 50 },
] as const;
export const STAR_TOPUPS = [250, 500, 1000, 2500] as const;
/** Whether the backend sells top-ups yet; TASK-10.6 opens them. */
export const TOPUPS_SOLD = false;

/** What a top-up of [stars] adds, in dollars. */
export const starTopupUsd = (stars: number) => (stars * settings.get("STAR_USD")) / TOPUP_MARKUP;

/**
 * What the paid windows open now are still worth if the server switched plans today (decision-10): what was paid for a
 * window × the smaller of the share of its time and the share of its budget left, so money spent already never counts
 * twice. A payment over several windows (a year before 7.0) splits its price evenly between them. Trials and windows an
 * admin gave carry no payment and give no credit. The credit stays in the currency it was paid in.
 */
export interface Credit {
  /** `XTR` for Stars, else the card's currency (EUR). */
  currency: string;
  amount: number;
  /** The share of the window that's left, and the window's budget, for a plan the credit's currency doesn't price. */
  share: number;
  budget: number;
}

const DAY = 86_400_000;

export const creditsOf = (windows: GrantRecord[], payments: Map<string, PaymentRecord>, now: Date): Credit[] => {
  const paid = windows.filter((g) => !g.trial && g.payment && payments.has(g.payment));
  const count = new Map<string, number>();
  for (const g of paid) count.set(g.payment!, (count.get(g.payment!) ?? 0) + 1);
  const credits: Credit[] = [];
  for (const g of paid) {
    if (g.ends <= now || g.budget <= 0) continue;
    const payment = payments.get(g.payment!)!;
    const card = methodOf(payment) === "card";
    const price = card ? (payment.amount ?? 0) / 100 : payment.stars;
    if (!(price > 0)) continue;
    const length = g.ends.getTime() - g.starts.getTime();
    const time = length > 0 ? Math.min(1, (g.ends.getTime() - Math.max(now.getTime(), g.starts.getTime())) / length) : 0;
    const money = Math.max(0, g.budget - g.spent) / g.budget;
    const share = Math.max(0, Math.min(time, money));
    if (share <= 0) continue;
    credits.push({ currency: card ? (payment.currency ?? "EUR").toUpperCase() : "XTR", amount: (price / count.get(g.payment!)!) * share, share, budget: g.budget });
  }
  return credits;
};

/**
 * The bonus a switch to [plan] brings, in dollars of its tier: each credit buys what it would of the new plan at the
 * new plan's price in the same currency, so the margin stays the new plan's. Where the new plan has no price in that
 * currency, the window's own unspent share counts as it is.
 */
export const bonusFor = (plan: Pick<Plan, "stars" | "eur" | "budget">, credits: Credit[]) =>
  credits.reduce((sum, c) => {
    const price = c.currency === "XTR" ? plan.stars : c.currency === "EUR" ? plan.eur : null;
    return sum + (price ? (c.amount / price) * plan.budget : c.share * c.budget);
  }, 0);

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
  const ids = [...new Set(windows.filter((g) => !g.trial && g.payment && g.ends > now).map((g) => g.payment!))];
  const payments = new Map<string, PaymentRecord>();
  for (const id of ids) {
    const p = await billing.licenses.payment(id);
    if (p && !p.refunded_at) payments.set(id, p);
  }
  const paidOpen = windows.some((g) => !g.trial && g.payment && payments.has(g.payment) && g.starts <= now && now < g.ends);
  const current = paidOpen && license.plan ? (sold.find((p) => p.id === license.plan) ?? planOf(license.plan)) : undefined;
  const credits = current ? creditsOf(windows, payments, now) : [];

  const offers: PlanOffer[] = sold.map((plan) => {
    const inStars = stars && plan.stars !== null && !(busy && plan.subscription) ? plan.stars : null;
    const byCard = card && !busy && plan.eur !== null ? plan.eur : null;
    const bonus = credits.length && plan.id !== current?.id ? bonusFor(plan, credits) : 0;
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
  const topupLimit = current ? limitOf(current) : 0;
  const presets = current && !license.blocked_at
    ? [
        ...(card ? CARD_TOPUPS.map((p) => ({ method: "card" as const, eur: p.eur, percent: percent(p.usd, topupLimit) ?? 0 })) : []),
        ...(stars ? STAR_TOPUPS.map((n) => ({ method: "stars" as const, stars: n, percent: percent(starTopupUsd(n), topupLimit) ?? 0 })) : []),
      ]
    : [];

  return {
    quota,
    status,
    tier,
    trial_ends_at: status.trial ? (windows.find((g) => g.id === license.trial_grant)?.ends.toISOString() ?? null) : null,
    method,
    plans: offers,
    // Top-ups for the tier running now, each as “+N % to the limit” (decision-10).
    topups: { available: TOPUPS_SOLD && presets.length > 0, tier: current ? current.tier : null, presets },
    methods,
    method_default: methods[0] ?? null,
  };
};

export type Account = Awaited<ReturnType<typeof accountOf>>;

/** What `GET /api/v2/license` answers: the fields plugins before 7.0 read, as they were, then the account's. */
export const licenseView = (account: Account) => ({
  ...account.status,
  tier: account.tier,
  trial_ends_at: account.trial_ends_at,
  method: account.method,
  plans: account.plans,
  topups: account.topups,
  methods: account.methods,
  method_default: account.method_default,
});
