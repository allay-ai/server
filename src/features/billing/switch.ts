import type { BonusWorth, GrantRecord, LicenseRecord, PaymentRecord } from "../../infrastructure/billing/licenses";
import type { Billing } from "../../entities/license/lib/billing";
import { methodOf } from "../../entities/license/lib/methods";
import type { Plan } from "../../entities/license/lib/plans";

/**
 * Switching plans (since 7.0, decision-10, TASK-10.5): the new plan is paid in full and starts today, and what the paid
 * windows open now are still worth becomes a bonus window on the new plan's tier. Same rule for a card and for Stars.
 */

/**
 * What one open paid window is still worth: what was paid for it × the smaller of the share of its time and the share
 * of its budget left, so money spent already never counts twice. A payment over several windows (a year before 7.0)
 * splits its price evenly between all of them, the ones that ended too. A bonus window from an earlier switch counts as
 * the money it was bought with (`bonus_worth`), in the same share, so a chain of switches prices it as one switch would
 * (TASK-11.1). Trials and windows an admin gave carry no payment and give no credit.
 */
export interface Credit {
  /** `XTR` for Stars, else the card's currency (EUR); `bonus` for dollars of a bonus from before TASK-11.1. */
  currency: string;
  amount: number;
  /** The share of the window that's left, and the window's budget, for a plan the credit's currency doesn't price. */
  share: number;
  budget: number;
}

/** A bonus's dollars that know no money behind them: a bonus window from before TASK-11.1. */
export const BONUS = "bonus";

export const creditsOf = (windows: GrantRecord[], payments: Map<string, PaymentRecord>, now: Date): Credit[] => {
  // A top-up isn't part of a plan: it stays through a switch, on its own tier, for its year (TASK-10.6).
  const paid = windows.filter((g) => !g.trial && !g.topup && g.payment && payments.has(g.payment));
  // A payment's price splits over every window it bought, ended ones too, never over the bonus a switch put next to them.
  const count = new Map<string, number>();
  for (const g of paid) if (!g.bonus_from) count.set(g.payment!, (count.get(g.payment!) ?? 0) + 1);
  const credits: Credit[] = [];
  for (const g of paid) {
    if (g.ends <= now || g.budget <= 0) continue;
    const length = g.ends.getTime() - g.starts.getTime();
    const time = length > 0 ? Math.min(1, (g.ends.getTime() - Math.max(now.getTime(), g.starts.getTime())) / length) : 0;
    const money = Math.max(0, g.budget - g.spent) / g.budget;
    const share = Math.max(0, Math.min(time, money));
    if (share <= 0) continue;
    if (g.bonus_from) {
      if (g.bonus_worth?.length) for (const w of g.bonus_worth) credits.push({ currency: w.currency, amount: w.amount * share, share, budget: w.usd });
      else credits.push({ currency: BONUS, amount: share * g.budget, share, budget: g.budget });
      continue;
    }
    const payment = payments.get(g.payment!)!;
    const card = methodOf(payment) === "card";
    const price = card ? (payment.amount ?? 0) / 100 : payment.stars;
    if (!(price > 0)) continue;
    credits.push({ currency: card ? (payment.currency ?? "EUR").toUpperCase() : "XTR", amount: (price / count.get(g.payment!)!) * share, share, budget: g.budget });
  }
  return credits;
};

/**
 * What one credit buys of [plan], in dollars of its tier: what it would of the new plan at the new plan's price in the
 * same currency, so the margin stays the new plan's. Where the new plan has no price in that currency (a week after a
 * month by card, or a card paid in another currency than euros), the old window's unspent dollars count as they are.
 */
const usdOf = (plan: Pick<Plan, "stars" | "eur" | "budget">, c: Credit) => {
  if (c.currency === BONUS) return c.amount;
  const price = c.currency === "XTR" ? plan.stars : c.currency === "EUR" ? plan.eur : null;
  return price ? (c.amount / price) * plan.budget : c.share * c.budget;
};

/** The bonus a switch to [plan] brings, in dollars of its tier. */
export const bonusFor = (plan: Pick<Plan, "stars" | "eur" | "budget">, credits: Credit[]) => credits.reduce((sum, c) => sum + usdOf(plan, c), 0);

/** What that bonus is bought with, one part per currency, kept on its window for a later switch. */
export const worthFor = (plan: Pick<Plan, "stars" | "eur" | "budget">, credits: Credit[]): BonusWorth[] => {
  const parts = new Map<string, BonusWorth>();
  for (const c of credits) {
    const part = parts.get(c.currency) ?? { currency: c.currency, amount: 0, usd: 0 };
    part.amount += c.amount;
    part.usd += usdOf(plan, c);
    parts.set(c.currency, part);
  }
  return [...parts.values()].filter((part) => part.usd > 0);
};

/** A switch about to happen: the bonus and what bought it, and the paid windows it closes with the payments behind them. */
export interface Switch {
  bonus: number;
  worth: BonusWorth[];
  windows: GrantRecord[];
  charges: string[];
  /**
   * Every payment whose money is in the bonus: [charges] and, through a bonus an earlier switch put next to them, the
   * payments behind that one, however long the chain (TASK-11.2). A refund or a lost dispute of any of them closes it.
   */
  sources: string[];
}

/**
 * Whether buying [plan] now switches [license] from the plan it pays for: it has a paid window open now and [plan] is
 * another one. Null when it's the same plan (that extends it, as always) or nothing paid runs now. [except] leaves out
 * a payment's own windows, for a delivery that came again.
 */
export const switchOf = async (billing: Billing, license: LicenseRecord, plan: Pick<Plan, "id" | "stars" | "eur" | "budget">, now: Date, except?: string): Promise<Switch | null> => {
  if (!license.plan || license.plan === plan.id) return null;
  const windows = (await billing.licenses.grants(license.id)).filter((g) => !g.trial && !g.topup && g.payment && g.payment !== except);
  const payments = new Map<string, PaymentRecord>();
  for (const id of new Set(windows.filter((g) => g.ends > now).map((g) => g.payment!))) {
    const p = await billing.licenses.payment(id);
    if (p && !p.refunded_at) payments.set(id, p);
  }
  const live = windows.filter((g) => payments.has(g.payment!) && g.ends > now);
  if (!live.some((g) => g.starts <= now)) return null;
  // Every window of those payments, ended ones too, so a price splits as it did when it was paid.
  const credits = creditsOf(windows, payments, now);
  const charges = [...payments.keys()];
  // A bonus that still counts carries its own sources along, so a chargeback of the first payment of a chain reaches it.
  const sources = new Set(charges);
  for (const g of live) if (g.bonus_from && g.starts <= now && g.spent < g.budget) for (const from of g.bonus_from) sources.add(from);
  return { bonus: bonusFor(plan, credits), worth: worthFor(plan, credits), windows: live, charges, sources: [...sources] };
};

/** Closes the paid windows of [charges] that are still open after [at]: their worth went into a switch's bonus. */
export const closeSwitched = async (billing: Billing, license: string, charges: string[], at: Date) => {
  const from = new Set(charges);
  for (const g of await billing.licenses.grants(license)) if (g.payment && from.has(g.payment) && g.ends > at) await billing.licenses.moveEnd(g.id, at);
};
