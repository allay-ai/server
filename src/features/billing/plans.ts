import type { GrantRecord } from "../../infrastructure/billing/licenses";
import { settings } from "../settings/settings";

export type PlanId = "week" | "month" | "year" | "solo_week" | "solo_month" | "solo_year";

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
 * priced at about twice our cost when a server spends all of it (see CLAUDE.md, “Billing”).
 */
export interface Plan {
  id: PlanId;
  kind: LicenseKind;
  stars: number;
  days: number;
  /** Dollars per window. Since 6.37 a year is one window for the whole year with a [cap]. */
  budget: number;
  windows: number;
  /** Since 6.37: at most this many dollars per 30 days of the window, counted from its start (a year's pool). */
  cap?: number;
  /**
   * Paid as a subscription that renews every 30 days by itself, in Stars or by card. A year by card is a subscription
   * too, renewing every 365 days (decision-7); a year in Stars isn't, so this stays false for it.
   */
  subscription: boolean;
  /** Since 6.37: the price by card in euros, VAT included; null where a card doesn't sell it (weeks, whose fixed fee eats the price). */
  eur: number | null;
}

/** A card price setting of 0 means the plan isn't sold by card. */
const eur = (key: "PLAN_MONTH_EUR" | "PLAN_YEAR_EUR" | "PLAN_SOLO_MONTH_EUR" | "PLAN_SOLO_YEAR_EUR") => settings.get(key) || null;

/**
 * Prices and budgets are settings (PLAN_WEEK_STARS, PLAN_SOLO_WEEK_BUDGET, …); a change never touches periods already
 * paid. Solo plans are the same three for one player; the bot sells them only with SOLO_PLANS on.
 */
const every = (): Plan[] => [
  { id: "week", kind: "server", stars: settings.get("PLAN_WEEK_STARS"), eur: null, days: 7, budget: settings.get("PLAN_WEEK_BUDGET"), windows: 1, subscription: false },
  { id: "month", kind: "server", stars: settings.get("PLAN_MONTH_STARS"), eur: eur("PLAN_MONTH_EUR"), days: 30, budget: settings.get("PLAN_MONTH_BUDGET"), windows: 1, subscription: true },
  // A year is one pool for the whole year at the price of ten months; no 30 days take more than PLAN_YEAR_BUDGET.
  { id: "year", kind: "server", stars: settings.get("PLAN_YEAR_STARS"), eur: eur("PLAN_YEAR_EUR"), days: 365, budget: settings.get("PLAN_YEAR_TOTAL"), cap: settings.get("PLAN_YEAR_BUDGET"), windows: 1, subscription: false },
  { id: "solo_week", kind: "solo", stars: settings.get("PLAN_SOLO_WEEK_STARS"), eur: null, days: 7, budget: settings.get("PLAN_SOLO_WEEK_BUDGET"), windows: 1, subscription: false },
  { id: "solo_month", kind: "solo", stars: settings.get("PLAN_SOLO_MONTH_STARS"), eur: eur("PLAN_SOLO_MONTH_EUR"), days: 30, budget: settings.get("PLAN_SOLO_MONTH_BUDGET"), windows: 1, subscription: true },
  { id: "solo_year", kind: "solo", stars: settings.get("PLAN_SOLO_YEAR_STARS"), eur: eur("PLAN_SOLO_YEAR_EUR"), days: 365, budget: settings.get("PLAN_SOLO_YEAR_TOTAL"), cap: settings.get("PLAN_SOLO_YEAR_BUDGET"), windows: 1, subscription: false },
];

/** What a license of [kind] may buy. */
export const plans = (kind: LicenseKind = "server"): Plan[] => every().filter((plan) => plan.kind === kind);

/** What a license of [kind] may buy by card: the plans with a price in euros. */
export const cardPlans = (kind: LicenseKind = "server"): Plan[] => plans(kind).filter((plan) => plan.eur !== null);

/** A plan's price for a way of paying: Stars, or euros by card; null where that way doesn't sell it. */
export const priceOf = (plan: Plan, method: "stars" | "card") => (method === "stars" ? plan.stars : plan.eur);

export const planOf = (id: string): Plan | undefined => every().find((plan) => plan.id === id);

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
export const windowsFor = (plan: Plan, now: Date, paidUntil: Date | null): Array<Pick<GrantRecord, "budget" | "starts" | "ends" | "cap">> => {
  const end = Math.max(now.getTime(), paidUntil?.getTime() ?? 0) + plan.days * DAY;
  if (plan.windows === 1) return [{ budget: plan.budget, starts: now, ends: new Date(end), ...(plan.cap ? { cap: plan.cap } : {}) }];
  const step = (plan.days * DAY) / plan.windows;
  return Array.from({ length: plan.windows }, (_, i) => ({
    budget: plan.budget,
    starts: new Date(now.getTime() + i * step),
    ends: new Date(i === plan.windows - 1 ? end : now.getTime() + (i + 1) * step),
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
  const paidUntil = grants.length ? new Date(Math.max(...grants.map((g) => g.ends.getTime()))) : null;
  const current = grants.filter((g) => open(g, now));
  const budget = current.reduce((sum, g) => sum + g.budget, 0);
  const spent = current.reduce((sum, g) => sum + g.spent, 0);
  const remaining = current.reduce((sum, g) => sum + leftIn(g, now), 0);
  const active = !!paidUntil && paidUntil > now;
  // Operators see the tighter of the two: the whole budget, or a capped window's 30 days.
  const capped = current.filter((g) => g.cap !== undefined && g.spent < g.budget);
  const capShare = Math.max(0, ...capped.map((g) => periodSpent(g, now) / g.cap!));
  const share = budget > 0 ? Math.max(spent / budget, capShare) : 0;
  // Nothing open while paid means a year between windows, which can't happen; unpaid means no limit to report.
  const usedPercent = budget > 0 ? Math.min(100, Math.round(share * 100)) : active ? 100 : 0;
  // Once spent, money comes back when the next window opens or a capped one's next 30 days begin, whichever is first.
  const comes = [
    ...grants.filter((g) => g.starts > now).map((g) => g.starts),
    ...capped.filter((g) => leftIn(g, now) <= 0).map((g) => periodEnds(g, now)).filter((at) => at > now),
  ].sort((a, b) => a.getTime() - b.getTime())[0];
  // With money left, the soonest a part of it goes: a window's end, or the end of a capped one's 30 days.
  const ending = current
    .filter((g) => leftIn(g, now) > 0)
    .map((g) => (g.cap === undefined ? g.ends : periodEnds(g, now)))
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
 * left lands on the soonest window anyway: a run is charged after it ran, so it may overshoot a little.
 */
export const allocate = (grants: GrantRecord[], usd: number, now: Date): Array<{ grant: string; usd: number; period?: number }> => {
  const current = grants.filter((g) => open(g, now)).sort((a, b) => a.ends.getTime() - b.ends.getTime());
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
