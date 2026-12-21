import type { GrantRecord } from "../../../infrastructure/billing/licenses";
import { settings } from "../../../shared/infra/settings/settings";

/** The tier a plan or a window without one buys (tiers.ts holds the rest; it reads this module, so the name lives here). */
export const DEFAULT_TIER = "basic";

/** The plans the code sells by itself; allay.toml may add its own under any id (since 7.0). */
export const BUILT_IN = ["week", "month", "year", "solo_week", "solo_month", "solo_year", "advanced_month", "advanced_year", "solo_advanced_month", "solo_advanced_year"] as const;
export type BuiltInPlan = (typeof BUILT_IN)[number];
export type PlanId = string;

/**
 * Who a license serves: a `server` with its players, or `solo`, one player in their own game (a mod on the client, a
 * singleplayer world, a LAN world they host). A Solo license answers its first player only (`player` on the license).
 */
export const LICENSE_KINDS = ["server", "solo"] as const;
export type LicenseKind = (typeof LICENSE_KINDS)[number];

/** A license without a kind is a server's: every license before 6.12. */
export const kindOf = (license: { kind?: string }): LicenseKind => (license.kind === "solo" ? "solo" : "server");

/**
 * What a payment buys. The budget is US dollars the server's questions may cost per window,
 * priced at about twice our cost when a server spends all of it (see `.claude/rules/billing.md`).
 */
export interface Plan {
  id: PlanId;
  kind: LicenseKind;
  /** Since 7.0: the tier it buys (`tiers.ts`), which says the models its questions run on. */
  tier: string;
  /** The price in Stars; null where the bot doesn't sell it (a plan of your own without `[plans.<id>.stars]`). */
  stars: number | null;
  days: number;
  /** Dollars per window. Since 7.0 a year is one window for the whole year with a [cap]. */
  budget: number;
  windows: number;
  /** Since 7.0: at most this many dollars per 30 days of the window, counted from its start (a year's pool). */
  cap?: number;
  /**
   * Paid in Stars as a subscription that renews every 30 days by itself, Telegram's only period. A card renews what its
   * Polar product renews: a year by card every 365 days (decision-7), while a year in Stars is bought once.
   */
  subscription: boolean;
  /** Since 7.0: the price by card in euros, VAT included; null where a card doesn't sell it (weeks, whose fixed fee eats the price). */
  eur: number | null;
  /** Polar's product for it, without which a card doesn't sell it. */
  product?: string;
  /** Since 7.0: false keeps it off sale while what was bought renews and reads as before. */
  sale: boolean;
  /** Since 7.0: false for a personal offer a card buys once; every other plan by card is a subscription. */
  cardRenews?: boolean;
  /** A plan of your own, from allay.toml: its names by language (`en` at least, or its id), a note, and how many questions it buys about. */
  custom: boolean;
  names?: Record<string, string>;
  description?: string;
  questions?: number;
}

type Tree = Record<string, unknown>;
const table = (value: unknown): Tree => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Tree) : {});
const num = (value: unknown) => (typeof value === "number" ? value : typeof value === "string" && value.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined);
const flag = (value: unknown) => (typeof value === "boolean" ? value : typeof value === "string" ? ["1", "true", "yes", "on"].includes(value.trim().toLowerCase()) : undefined);

/** A card price setting of 0 means the plan isn't sold by card. */
const eur = (
  key:
    | "PLAN_MONTH_EUR"
    | "PLAN_YEAR_EUR"
    | "PLAN_SOLO_MONTH_EUR"
    | "PLAN_SOLO_YEAR_EUR"
    | "PLAN_ADVANCED_MONTH_EUR"
    | "PLAN_ADVANCED_YEAR_EUR"
    | "PLAN_SOLO_ADVANCED_MONTH_EUR"
    | "PLAN_SOLO_ADVANCED_YEAR_EUR",
) => settings.get(key) || null;

/** What allay.toml adds to a built-in plan: off sale, its names, its note, its questions. */
const extras = (raw: Tree) => ({
  sale: flag(raw.sale) ?? true,
  ...(Object.keys(table(raw.name)).length ? { names: table(raw.name) as Record<string, string> } : {}),
  ...(typeof raw.description === "string" ? { description: raw.description } : {}),
  ...(num(raw.questions) !== undefined ? { questions: num(raw.questions) } : {}),
});

/**
 * Prices and budgets are settings (PLAN_WEEK_STARS, PLAN_SOLO_WEEK_BUDGET, …); a change never touches periods already
 * paid. Solo plans are the same three for one player; the bot sells them only with SOLO_PLANS on.
 */
const builtIn = (section: Tree): Plan[] => {
  const plan = (id: BuiltInPlan, fields: Omit<Plan, "id" | "sale" | "custom" | "windows" | "tier">, tier = DEFAULT_TIER): Plan => ({ id, tier, windows: 1, custom: false, ...fields, ...extras(table(section[id])) });
  return [
    plan("week", { kind: "server", stars: settings.get("PLAN_WEEK_STARS"), eur: null, days: 7, budget: settings.get("PLAN_WEEK_BUDGET"), subscription: false }),
    plan("month", { kind: "server", stars: settings.get("PLAN_MONTH_STARS"), eur: eur("PLAN_MONTH_EUR"), product: settings.get("POLAR_PRODUCT_MONTH"), days: 30, budget: settings.get("PLAN_MONTH_BUDGET"), subscription: true }),
    // A year is one pool for the whole year at the price of ten months; no 30 days take more than PLAN_YEAR_BUDGET.
    plan("year", { kind: "server", stars: settings.get("PLAN_YEAR_STARS"), eur: eur("PLAN_YEAR_EUR"), product: settings.get("POLAR_PRODUCT_YEAR"), days: 365, budget: settings.get("PLAN_YEAR_TOTAL"), cap: settings.get("PLAN_YEAR_BUDGET"), subscription: false }),
    plan("solo_week", { kind: "solo", stars: settings.get("PLAN_SOLO_WEEK_STARS"), eur: null, days: 7, budget: settings.get("PLAN_SOLO_WEEK_BUDGET"), subscription: false }),
    plan("solo_month", { kind: "solo", stars: settings.get("PLAN_SOLO_MONTH_STARS"), eur: eur("PLAN_SOLO_MONTH_EUR"), product: settings.get("POLAR_PRODUCT_SOLO_MONTH"), days: 30, budget: settings.get("PLAN_SOLO_MONTH_BUDGET"), subscription: true }),
    plan("solo_year", { kind: "solo", stars: settings.get("PLAN_SOLO_YEAR_STARS"), eur: eur("PLAN_SOLO_YEAR_EUR"), product: settings.get("POLAR_PRODUCT_SOLO_YEAR"), days: 365, budget: settings.get("PLAN_SOLO_YEAR_TOTAL"), cap: settings.get("PLAN_SOLO_YEAR_BUDGET"), subscription: false }),
    // Since 7.0 (decision-9): the same month and year on the Advanced tier's model. No week: a stronger model needs more than a week's money to try.
    plan("advanced_month", { kind: "server", stars: settings.get("PLAN_ADVANCED_MONTH_STARS"), eur: eur("PLAN_ADVANCED_MONTH_EUR"), product: settings.get("POLAR_PRODUCT_ADVANCED_MONTH"), days: 30, budget: settings.get("PLAN_ADVANCED_MONTH_BUDGET"), subscription: true }, "advanced"),
    plan("advanced_year", { kind: "server", stars: settings.get("PLAN_ADVANCED_YEAR_STARS"), eur: eur("PLAN_ADVANCED_YEAR_EUR"), product: settings.get("POLAR_PRODUCT_ADVANCED_YEAR"), days: 365, budget: settings.get("PLAN_ADVANCED_YEAR_TOTAL"), cap: settings.get("PLAN_ADVANCED_YEAR_BUDGET"), subscription: false }, "advanced"),
    plan("solo_advanced_month", { kind: "solo", stars: settings.get("PLAN_SOLO_ADVANCED_MONTH_STARS"), eur: eur("PLAN_SOLO_ADVANCED_MONTH_EUR"), product: settings.get("POLAR_PRODUCT_SOLO_ADVANCED_MONTH"), days: 30, budget: settings.get("PLAN_SOLO_ADVANCED_MONTH_BUDGET"), subscription: true }, "advanced"),
    plan("solo_advanced_year", { kind: "solo", stars: settings.get("PLAN_SOLO_ADVANCED_YEAR_STARS"), eur: eur("PLAN_SOLO_ADVANCED_YEAR_EUR"), product: settings.get("POLAR_PRODUCT_SOLO_ADVANCED_YEAR"), days: 365, budget: settings.get("PLAN_SOLO_ADVANCED_YEAR_TOTAL"), cap: settings.get("PLAN_SOLO_ADVANCED_YEAR_BUDGET"), subscription: false }, "advanced"),
  ];
};

/**
 * Plans of your own, `[plans.<id>]` in allay.toml (since 7.0): a kind, days, a budget, maybe a cap per 30 days, and a
 * part for each way of paying that sells it. The config's check at start has made sure of the shapes.
 */
const custom = (section: Tree): Plan[] =>
  Object.entries(section)
    .filter(([id]) => !(BUILT_IN as readonly string[]).includes(id))
    .map(([id, value]) => {
      const raw = table(value);
      const stars = table(raw.stars);
      const polar = table(raw.polar);
      const days = num(raw.days)!;
      return {
        id,
        kind: raw.kind === "solo" ? "solo" : "server",
        tier: typeof raw.tier === "string" ? raw.tier : DEFAULT_TIER,
        stars: num(stars.price) ?? null,
        eur: num(polar.price) ?? null,
        ...(typeof polar.product === "string" ? { product: polar.product } : {}),
        days,
        budget: num(raw.budget)!,
        ...(num(raw.cap) !== undefined ? { cap: num(raw.cap) } : {}),
        windows: 1,
        // Telegram renews a Stars subscription every 30 days and no other way; a longer plan is bought once in Stars.
        subscription: (flag(raw.renews) ?? false) && days === 30,
        custom: true,
        ...extras(raw),
      } satisfies Plan;
    });

/** Every plan the backend knows, on sale or not: payments and renewals name any of them. */
const every = (): Plan[] => {
  const section = settings.section("plans");
  return [...builtIn(section), ...custom(section)];
};

/** What a license of [kind] may buy: the plans on sale. */
export const plans = (kind: LicenseKind = "server"): Plan[] => every().filter((plan) => plan.kind === kind && plan.sale);

/** What a license of [kind] may buy by card: the plans on sale with a price in euros. A checkout wants Polar's product too. */
export const cardPlans = (kind: LicenseKind = "server"): Plan[] => plans(kind).filter((plan) => plan.eur !== null);

/** What a license of [kind] may buy in Stars. */
export const starPlans = (kind: LicenseKind = "server"): Plan[] => plans(kind).filter((plan) => plan.stars !== null);

/** A plan's price for a way of paying: Stars, or euros by card; null where that way doesn't sell it. */
export const priceOf = (plan: Plan, method: "stars" | "card") => (method === "stars" ? plan.stars : plan.eur);

export const planOf = (id: string): Plan | undefined => every().find((plan) => plan.id === id);

/** The plan a Polar product sells, on sale or not, or undefined for a product that isn't one of ours. */
export const planOfProduct = (product: string | null | undefined) => (product ? every().find((plan) => plan.product === product)?.id : undefined);

/** A plan's name in [language], for a plan of your own: its own, else English, else its id. Built-in plans have texts. */
export const customName = (plan: Plan, language: string) => plan.names?.[language] ?? plan.names?.en ?? plan.id;

/** Whether the bot sells Solo plans, and new licenses from a player's own game become Solo. */
export const soloOn = () => settings.get("SOLO_PLANS");

/** Infinity: one budget for 366 days, mostly for the operator's own servers. Never sold in Stars; an owner grants it. */
export const INFINITY_DAYS = 366;
export const infinityBudget = () => settings.get("PLAN_INFINITY_BUDGET");

const DAY = 86_400_000;

/**
 * The budget windows a payment adds. Its money is there at once, and the period ends that many days
 * after the current one would have; a year refills every twelfth of the year instead.
 */
export const windowsFor = (plan: Plan, now: Date, paidUntil: Date | null): Array<Pick<GrantRecord, "budget" | "starts" | "ends" | "cap" | "tier">> => {
  const end = Math.max(now.getTime(), paidUntil?.getTime() ?? 0) + plan.days * DAY;
  const tier = plan.tier && plan.tier !== DEFAULT_TIER ? { tier: plan.tier } : {};
  if (plan.windows === 1) return [{ budget: plan.budget, starts: now, ends: new Date(end), ...(plan.cap ? { cap: plan.cap } : {}), ...tier }];
  const step = (plan.days * DAY) / plan.windows;
  return Array.from({ length: plan.windows }, (_, i) => ({
    budget: plan.budget,
    starts: new Date(now.getTime() + i * step),
    ends: new Date(i === plan.windows - 1 ? end : now.getTime() + (i + 1) * step),
    ...tier,
  }));
};

export interface Quota {
  active: boolean;
  paidUntil: Date | null;
  /** Dollars left in the windows open now. */
  remaining: number;
  usedPercent: number;
  /** When the open budget ends, or when the next window opens once it's spent; null when only a payment helps. */
  resetsAt: Date | null;
}

const open = (grant: GrantRecord, now: Date) => grant.starts <= now && now < grant.ends;

/**
 * The windows open now that may be spent: every one, except that a top-up (TASK-10.6) counts only while a plan runs,
 * a window that's neither a trial nor a top-up. A pause between plans keeps what's left of it for the next.
 */
export const usable = (grants: GrantRecord[], now: Date) => {
  const current = grants.filter((g) => open(g, now));
  const plan = current.some((g) => !g.topup && !g.trial);
  return plan ? current : current.filter((g) => !g.topup);
};

/** A capped window's 30 days, counted from its start. */
export const CAP_DAYS = 30;

/** Which 30 days of a capped window [now] falls in, the first 0. */
export const periodOf = (grant: Pick<GrantRecord, "starts">, now: Date) => Math.floor((now.getTime() - grant.starts.getTime()) / (CAP_DAYS * DAY));

/** What a window has spent in its current 30 days; a past period's spending no longer counts. */
const periodSpent = (grant: GrantRecord, now: Date) => (grant.period === periodOf(grant, now) ? (grant.period_spent ?? 0) : 0);

/** Dollars a window may still spend now: its budget, and for a capped one what its 30 days leave. */
export const leftIn = (grant: GrantRecord, now: Date) => {
  const left = Math.max(0, grant.budget - grant.spent);
  return grant.cap === undefined ? left : Math.min(left, Math.max(0, grant.cap - periodSpent(grant, now)));
};

/** When a capped window's current 30 days end, or its end if sooner. */
const periodEnds = (grant: GrantRecord, now: Date) =>
  new Date(Math.min(grant.ends.getTime(), grant.starts.getTime() + (periodOf(grant, now) + 1) * CAP_DAYS * DAY));

export const quotaOf = (grants: GrantRecord[], now: Date): Quota => {
  // A top-up never makes a license paid, nor moves its end (TASK-10.6).
  const plans = grants.filter((g) => !g.topup);
  const paidUntil = plans.length ? new Date(Math.max(...plans.map((g) => g.ends.getTime()))) : null;
  const current = usable(grants, now);
  const own = current.filter((g) => !g.topup);
  const topups = current.filter((g) => g.topup);
  const budget = own.reduce((sum, g) => sum + g.budget, 0);
  const spent = own.reduce((sum, g) => sum + g.spent, 0);
  const remaining = current.reduce((sum, g) => sum + leftIn(g, now), 0);
  const active = !!paidUntil && paidUntil > now;
  // Operators see the tighter of the two: the whole budget, or a capped window's 30 days.
  const capped = own.filter((g) => g.cap !== undefined && g.spent < g.budget);
  // Capped windows' 30 days counted together with the windows without a cap open next to them (a switch's bonus, say),
  // so money one of them still has shows as room rather than a full limit (TASK-11.1).
  const free = own.filter((g) => g.cap === undefined);
  const capRoom = capped.reduce((sum, g) => sum + g.cap!, 0) + free.reduce((sum, g) => sum + g.budget, 0);
  const capUsed = capped.reduce((sum, g) => sum + periodSpent(g, now), 0) + free.reduce((sum, g) => sum + Math.min(g.spent, g.budget), 0);
  const capShare = capped.length && capRoom > 0 ? capUsed / capRoom : 0;
  let share = budget > 0 ? Math.max(spent / budget, capShare) : 0;
  // A top-up adds to the limit: what the plan used of its limit (a capped window's 30 days, else its budget) and what
  // the top-ups spent, out of both together, so “+N %” bought shows as room again.
  const topBudget = topups.reduce((sum, g) => sum + g.budget, 0);
  if (topBudget > 0) {
    const limit = own.reduce((sum, g) => sum + (g.cap ?? g.budget), 0);
    const topSpent = topups.reduce((sum, g) => sum + Math.min(g.spent, g.budget), 0);
    share = (share * limit + topSpent) / (limit + topBudget);
  }
  // Nothing open while paid means a year between windows, which can't happen; unpaid means no limit to report.
  const usedPercent = budget + topBudget > 0 ? Math.min(100, Math.round(share * 100)) : active ? 100 : 0;
  // Once spent, money comes back when the next window opens or a capped one's next 30 days begin, whichever is first.
  const comes = [
    // A window a switch closed before it began (a year before 7.0) never opens.
    ...grants.filter((g) => g.starts > now && g.ends > g.starts).map((g) => g.starts),
    ...capped.filter((g) => leftIn(g, now) <= 0).map((g) => periodEnds(g, now)).filter((at) => at > now),
  ].sort((a, b) => a.getTime() - b.getTime())[0];
  // With money left, the soonest a part of it goes: a window's end, or the end of a capped one's 30 days.
  const ending = current
    .filter((g) => leftIn(g, now) > 0)
    .map((g) => (g.topup ? new Date(Math.min(g.ends.getTime(), paidUntil?.getTime() ?? g.ends.getTime())) : g.cap === undefined ? g.ends : periodEnds(g, now)))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return {
    active,
    paidUntil,
    remaining,
    usedPercent,
    resetsAt: remaining > 0 ? (ending ?? null) : (comes ?? null),
  };
};

/**
 * Splits a cost over the open windows that still have money, the soonest to end first. Whatever is
 * left lands on the soonest window anyway: a run is charged after it ran, so it may overshoot a little. A run on a
 * [tier] (since 7.0) pays from that tier's windows, so Basic money never pays for an Advanced model; only when none
 * of them is open any more does the cost land on the others. Top-ups pay after the plan's windows of the same tier.
 */
export const allocate = (grants: GrantRecord[], usd: number, now: Date, tier?: string): Array<{ grant: string; usd: number; period?: number }> => {
  const open_ = usable(grants, now);
  const mine = tier === undefined ? open_ : open_.filter((g) => (g.tier ?? DEFAULT_TIER) === tier);
  // Top-ups last (TASK-10.6): the plan's money would go at its end, a top-up's lasts the year.
  const current = (mine.length ? mine : open_).sort((a, b) => Number(!!a.topup) - Number(!!b.topup) || a.ends.getTime() - b.ends.getTime());
  if (!current.length || usd <= 0) return [];
  // A capped window's charge says which 30 days it lands in, so its count starts over in new ones.
  const part = (grant: GrantRecord, take: number) => ({ grant: grant.id, usd: take, ...(grant.cap !== undefined ? { period: periodOf(grant, now) } : {}) });
  const parts: Array<{ grant: string; usd: number; period?: number }> = [];
  let left = usd;
  for (const grant of current) {
    const take = Math.min(left, leftIn(grant, now));
    if (take > 0) {
      parts.push(part(grant, take));
      left -= take;
    }
    if (left <= 0) break;
  }
  if (left > 0) parts.push(part(current[0], left));
  return parts;
};
