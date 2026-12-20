import { describe, expect, test } from "bun:test";
import type { AllayDeps } from "../src/agent/allay";
import { accountOf, bonusFor, cardTopupUsd, creditsOf, licenseView, starTopupUsd } from "../src/features/billing/account";
import { type Billing, charge, createLicense, statusOf } from "../src/entities/license/lib/billing";
import type { PolarApi } from "../src/infrastructure/polar/polar.client";
import { handleLicense } from "../src/features/billing/license.controller";
import { handlePay } from "../src/features/billing/pay.controller";
import { book } from "../src/features/billing/payments";
import { planOf } from "../src/entities/license/lib/plans";
import { memoryServers } from "../src/infrastructure/servers/servers";
import { testBilling } from "./helpers";

const DAY = 86_400_000;
const T0 = new Date("2026-12-17T10:00:00Z");

const setup = async () => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  const polar: PolarApi = { call: async <T>() => ({}) as T };
  billing.polar = polar;
  const deps = { billing, servers: memoryServers() } as unknown as AllayDeps;
  const made = await createLicense(billing, "Moonlands");
  const license = async () => (await billing.licenses.get(made.license_id))!;
  /** A first payment of [plan]: Stars by default, or a card in euro cents. */
  const pay = (plan: string, how: { stars?: number; cents?: number; recurring?: boolean } = {}) =>
    book(billing, {
      method: how.cents ? "card" : "stars",
      charge_id: `c${now.getTime()}${plan}`,
      license: made.license_id,
      plan,
      stars: how.stars ?? 0,
      ...(how.cents ? { amount: how.cents, currency: "EUR" } : { telegram_user_id: 7 }),
      recurring: how.recurring ?? false,
      first: true,
      owner: true,
    });
  const get = async (query = "") => {
    const req = new Request(`http://localhost/api/v2/license${query}`, { headers: { Authorization: `Bearer ${made.license}` } });
    return (await handleLicense(deps)(req)).json() as Promise<any>;
  };
  return { billing, deps, made, license, pay, get, tick: (ms: number) => (now = new Date(now.getTime() + ms)), now: () => now };
};

describe("what a server may buy (GET /api/v2/license)", () => {
  test("plugins before 7.0 get every field they read, as statusOf always answered", async () => {
    const s = await setup();
    await s.pay("month", { stars: 500 });
    const status = await statusOf(s.billing, await s.license());
    const answer = await s.get();
    for (const [key, value] of Object.entries(status)) expect(answer[key]).toEqual(value);
    expect(Object.keys(status)).toEqual(["billing", "license_id", "kind", "linked", "active", "plan", "paid_until", "renews", "quota", "last_payment_at", "trial"]);
    expect(answer).toMatchObject({ tier: "basic", trial_ends_at: null, method: null });
  });

  test("names no dollars, secret, email, or Telegram id", async () => {
    const s = await setup();
    await s.billing.licenses.update(s.made.license_id, { payer_email: "payer@example.com", telegram_user_id: 4242 });
    await s.pay("month", { stars: 500 });
    const text = JSON.stringify(await s.get());
    for (const word of ["budget", "usd", "remaining", "spent", "payer@example.com", "4242", "secret", s.made.license.split(".")[1]]) expect(text).not.toContain(word);
  });

  test("a trial shows its end, no switch, and no top-ups", async () => {
    const s = await setup();
    const grant = await s.billing.licenses.grant(s.made.license_id, { budget: 0.1, starts: s.now(), ends: new Date(T0.getTime() + 7 * DAY), trial: true });
    await s.billing.licenses.update(s.made.license_id, { trial_grant: grant.id });
    const answer = await s.get();
    expect(answer.trial).toBe("active");
    expect(answer.trial_ends_at).toBe(new Date(T0.getTime() + 7 * DAY).toISOString());
    expect(answer.plans.some((p: any) => p.switch)).toBe(false);
    expect(answer.topups).toEqual({ available: false, tier: null, presets: [] });
  });

  test("a switch counts the smaller of the time and the budget left, at the new plan's price (decision-10)", async () => {
    const s = await setup();
    await s.pay("month", { stars: 500 });
    s.tick(10 * DAY);
    await charge(s.billing, await s.license(), 2);
    const plans = (await s.get()).plans;
    // min(20/30, 1/3) of 500 Stars ≈ 167 Stars, which buy $1.11 of Advanced at 1200 Stars for $8: 14 % of its limit.
    expect(plans.find((p: any) => p.id === "advanced_month").switch).toEqual({ bonus_percent: 14, limit_percent: 304 });
    expect(plans.find((p: any) => p.id === "month").switch).toBeUndefined();
    // Nothing spent, 20 days of 30 gone: time is the smaller share now.
    const t = await setup();
    await t.pay("month", { stars: 500 });
    t.tick(20 * DAY);
    expect((await t.get()).plans.find((p: any) => p.id === "advanced_month").switch.bonus_percent).toBe(14);
  });

  test("a card's credit stays in euros: €7 × 1/3 buys $0.98 of Advanced at €19", async () => {
    const s = await setup();
    await s.pay("month", { cents: 700, recurring: true });
    s.tick(10 * DAY);
    await charge(s.billing, await s.license(), 2);
    const windows = await s.billing.licenses.grants(s.made.license_id);
    const payments = new Map((await s.billing.licenses.payments({ license: s.made.license_id, limit: 10 })).map((p) => [p.charge_id, p]));
    const credits = creditsOf(windows, payments, s.now());
    expect(credits).toHaveLength(1);
    expect(credits[0].currency).toBe("EUR");
    expect(credits[0].amount).toBeCloseTo(7 / 3, 6);
    expect(bonusFor(planOf("advanced_month")!, credits)).toBeCloseTo(((7 / 3) * 8) / 19, 6);
    // A card subscription renews the month: the month isn't sold again, Advanced is a switch by card or Stars.
    const answer = await s.get();
    expect(answer.plans.find((p: any) => p.id === "month").eur).toBeNull();
    const advanced = answer.plans.find((p: any) => p.id === "advanced_month");
    expect(advanced.eur).toBe(19);
    expect(advanced.switch.bonus_percent).toBe(12);
  });

  test("a year's credit counts its whole pool; the new limit is a year's 30 days", async () => {
    const s = await setup();
    await s.pay("year", { stars: 5000 });
    s.tick(73 * DAY);
    await charge(s.billing, await s.license(), 6);
    const plans = (await s.get()).plans;
    // min(292/365, 30/36) = 0.8 of 5000 Stars = 4000 Stars → $38.40 of Advanced's year ($96 for 10 000), 240 % of $16;
    // with the $16 itself, 907 % of Basic's $6.
    expect(plans.find((p: any) => p.id === "advanced_year").switch).toEqual({ bonus_percent: 240, limit_percent: 907 });
  });

  test("top-ups show as a share of the plan's limit, card and Stars, and sell (TASK-10.6)", async () => {
    const s = await setup();
    await s.pay("month", { stars: 500 });
    const { topups } = await s.get();
    expect(topups.available).toBe(true);
    expect(topups.tier).toBe("basic");
    expect(topups.presets).toEqual([
      ...[7.5, 14, 27, 66.5].map((eur) => ({ method: "card", eur, percent: Math.round((cardTopupUsd(eur) / 3) * 100) })),
      ...[250, 500, 1000, 2500].map((n) => ({ method: "stars", stars: n, percent: Math.round((starTopupUsd(n) / 3) * 100) })),
    ]);
    // €7.50 leaves $6.07 after VAT and Polar, which buy $5.27 at ×1.15: 176 % of a month's $3.
    expect(topups.presets[0].percent).toBe(176);
    expect(topups.presets[4].percent).toBe(94);
  });

  test("Russia and Belarus see Stars only; elsewhere a card first, or the way the license paid last", async () => {
    const s = await setup();
    const ru = await s.get("?country=ru");
    expect(ru.methods).toEqual(["stars"]);
    expect(ru.method_default).toBe("stars");
    expect(ru.plans.every((p: any) => p.eur === null)).toBe(true);
    expect((await s.get("?country=BY")).methods).toEqual(["stars"]);
    const de = await s.get("?country=DE");
    expect(de.methods).toEqual(["card", "stars"]);
    expect(de.plans.find((p: any) => p.id === "month").eur).toBe(7);
    expect((await s.get()).method_default).toBe("card");
    // A year in Stars renews nothing, so both ways still sell; the last payment puts Stars first.
    await s.pay("year", { stars: 5000 });
    expect((await s.get("?country=DE")).methods).toEqual(["stars", "card"]);
    expect((await s.get("?country=RU")).topups.presets.every((p: any) => p.method === "stars")).toBe(true);
  });

  test("the pay page, the plugin, and the bot read one account", async () => {
    const s = await setup();
    await s.pay("month", { stars: 500 });
    const account = await accountOf(s.billing, await s.license(), { country: "RU" });
    expect(licenseView(account)).toEqual(await s.get("?country=RU"));
    const page = async (headers: Record<string, string> = {}, query = "") => {
      const req = new Request(`http://localhost/api/v2/pay/${s.made.claim_code}${query}`, { headers });
      return (await handlePay(s.deps)(Object.assign(req, { params: { claim: s.made.claim_code } }))).json() as Promise<any>;
    };
    const ru = await page({}, "?country=RU");
    expect(ru.plans).toEqual(account.plans);
    expect(ru.topups).toEqual(account.topups);
    expect(ru.methods).toEqual(["stars"]);
    expect(ru.status).toMatchObject({ tier: "basic", trial_ends_at: null });
    // Cloudflare's country counts only from a trusted proxy: here the peer is nobody's.
    expect((await page({ "cf-ipcountry": "RU" })).methods).toContain("card");
  });
});
