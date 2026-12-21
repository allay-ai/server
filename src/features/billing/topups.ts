import type { LicenseRecord, PaymentRecord } from "../../infrastructure/billing/licenses";
import { windowsOf } from "../../infrastructure/billing/licenses";
import { settings } from "../../shared/infra/settings/settings";
import { tenantValues } from "../../shared/infra/settings/overrides";
import { licenseTenant } from "../../entities/license/lib/caller";
import type { Billing } from "../../entities/license/lib/billing";
import type { Plan } from "../../entities/license/lib/plans";
import { resolvePlan } from "./offers";

/**
 * Top-ups (since 7.0, TASK-10.6, decision-10): a one-off budget bought on top of a paid plan, for the tier of that plan,
 * priced so that what stays with us is the budget × TOPUP_MARKUP. Its window lasts TOPUP_DAYS, is spent after the plan's
 * windows and only while a plan runs, never extends the plan, ignores a year's limit per 30 days, and stays through a
 * switch of plans. A payment for one has the plan `topup` and `topup`, the dollars it bought.
 */

export const TOPUP_PLAN = "topup";
export const TOPUP_DAYS = 365;

/**
 * What a card payment leaves us, in dollars, by the numbers in `.claude/rules/billing.md`: VAT of 21 % inside the price,
 * Polar's 6.5 % of it and $0.50, €1 = $1.15. Countries with dearer VAT (25–27 %) leave about ×1.09–1.11 instead of the
 * markup; the owner kept 21 %, as for plans (TASK-11.3, 2026-12-21).
 */
const EUR_USD = 1.15;
const VAT = 1.21;
const POLAR_SHARE = 0.065;
const POLAR_FIXED = 0.5;
export const cardNet = (eur: number) => eur * EUR_USD * (1 / VAT - POLAR_SHARE) - POLAR_FIXED;

/** Rounded down to a cent, so a top-up never gives more than its price allows. */
const cents = (usd: number) => Math.max(0, Math.floor(usd * 100 + 1e-9) / 100);

export const markup = () => settings.get("TOPUP_MARKUP");

/** The budget a top-up of [eur] by card buys: what stays with us ÷ the markup. */
export const cardTopupUsd = (eur: number) => cents(cardNet(eur) / markup());

/** The budget a top-up of [stars] buys: what the Stars bring (STAR_USD) ÷ the markup. */
export const starTopupUsd = (stars: number) => cents((stars * settings.get("STAR_USD")) / markup());

const numbers = (raw: string | undefined) =>
  [...new Set((raw ?? "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);

/** Whether [eur] is a top-up a card may buy: in TOPUP_MIN_EUR–TOPUP_MAX_EUR, whole cents, and buying something. */
export const cardAmountOk = (eur: number) =>
  Number.isFinite(eur) && Math.abs(eur * 100 - Math.round(eur * 100)) < 1e-6 && eur >= settings.get("TOPUP_MIN_EUR") && eur <= settings.get("TOPUP_MAX_EUR") && cardTopupUsd(eur) > 0;

/** Whether [stars] is a top-up the bot may sell: whole Stars in TOPUP_MIN_STARS–TOPUP_MAX_STARS. */
export const starAmountOk = (stars: number) =>
  Number.isInteger(stars) && stars >= settings.get("TOPUP_MIN_STARS") && stars <= settings.get("TOPUP_MAX_STARS") && starTopupUsd(stars) > 0;

/** The presets offered, those within the bounds. */
export const cardPresets = () => numbers(settings.get("TOPUP_CARD_PRESETS")).filter(cardAmountOk);
export const starPresets = () => numbers(settings.get("TOPUP_STARS_PRESETS")).filter(starAmountOk);

const DAY = 86_400_000;

/** The budget top-ups added to [license] in the last 30 days, refunded ones aside: TOPUP_LIMIT_30_DAYS caps it. */
export const toppedUp = async (billing: Billing, license: Pick<LicenseRecord, "id">) => {
  const from = new Date(billing.now().getTime() - 30 * DAY);
  const recent = await billing.licenses.payments({ license: license.id, from, limit: 10_000 });
  return recent.filter((p) => p.topup !== undefined && !p.refunded_at).reduce((sum, p) => sum + (p.topup ?? 0), 0);
};

/** What TOPUP_LIMIT_30_DAYS, or since 7.0 the license's own (TASK-16), still lets [license] add now, in dollars. */
export const topupRoom = async (billing: Billing, license: Pick<LicenseRecord, "id">) => Math.max(0, tenantValues.get(licenseTenant(license.id), "TOPUP_LIMIT_30_DAYS") - (await toppedUp(billing, license)));

/**
 * The paid plan a top-up stands on now: a window bought with a payment that isn't refunded, open now, neither a trial
 * nor a top-up; and the plan the license pays for, a personal offer too (TASK-11.3). Null when nothing paid runs: on a
 * trial, a budget an admin gave, or after the plan ended, a top-up isn't sold (decision-10), since it would be cheaper
 * than a plan.
 */
export const topupBase = async (billing: Billing, license: LicenseRecord): Promise<Plan | null> => {
  const now = billing.now();
  const windows = (await windowsOf(billing.licenses, license)).filter((g) => !g.trial && !g.topup && g.payment && g.starts <= now && now < g.ends);
  const payments = new Map<string, PaymentRecord | null>();
  for (const g of windows) if (!payments.has(g.payment!)) payments.set(g.payment!, await billing.licenses.payment(g.payment!));
  const paid = windows.some((g) => {
    const p = payments.get(g.payment!);
    return !!p && !p.refunded_at;
  });
  return paid && license.plan ? ((await resolvePlan(billing, license.plan)) ?? null) : null;
};

export type TopupRefusal = "LICENSE_BLOCKED" | "TOPUP_NO_PLAN" | "TOPUP_AMOUNT" | "TOPUP_LIMIT";

/** Whether [license] may buy a top-up of [usd] now; [amountOk] says the price is within the bounds. */
export const checkTopup = async (billing: Billing, license: LicenseRecord, usd: number, amountOk: boolean): Promise<{ ok: true; plan: Plan } | { ok: false; code: TopupRefusal }> => {
  if (license.blocked_at || license.revoked_at) return { ok: false, code: "LICENSE_BLOCKED" };
  if (!amountOk || !(usd > 0)) return { ok: false, code: "TOPUP_AMOUNT" };
  const plan = await topupBase(billing, license);
  if (!plan) return { ok: false, code: "TOPUP_NO_PLAN" };
  if (usd > (await topupRoom(billing, license)) + 1e-9) return { ok: false, code: "TOPUP_LIMIT" };
  return { ok: true, plan };
};
