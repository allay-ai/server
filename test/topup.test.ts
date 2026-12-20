import { afterEach, describe, expect, test } from "bun:test";
import { accountOf } from "../src/features/billing/account";
import { type Billing, charge, createLicense, quotaFor } from "../src/entities/license/lib/billing";
import { CheckoutRefused, createTopupCheckout } from "../src/features/billing/card/checkout";
import type { PolarApi } from "../src/infrastructure/polar/polar.client";
import { handlePolarEvent } from "../src/features/billing/card/polar.events";
import type { PaymentMethod } from "../src/entities/license/lib/methods";
import { type Booking, book, refundLicense, refundPayment } from "../src/features/billing/payments";
import { allocate, planOf, quotaOf } from "../src/entities/license/lib/plans";
import { runningTier } from "../src/entities/license/lib/tiers";
import { cardNet, cardPresets, cardTopupUsd, starPresets, starTopupUsd } from "../src/features/billing/topups";
import { moveLicense } from "../src/features/billing/transfer";
import { settings } from "../src/shared/infra/settings/settings";
import { handleUpdate } from "../src/features/telegram/telegram.bot";
import type { TelegramApi } from "../src/infrastructure/telegram/telegram.client";
import { topupAllowed, topupInvoice } from "../src/features/billing/stars/telegram.invoices";
import { testBilling } from "./helpers";
import type { AllayDeps } from "../src/agent/allay";
import { handlePay } from "../src/features/billing/pay.controller";
import { memoryServers } from "../src/infrastructure/servers/servers";

const DAY = 86_400_000;
const T0 = new Date("2026-12-17T10:00:00Z");

afterEach(() => {
  for (const key of ["TOPUP_LIMIT_30_DAYS", "TOPUP_CARD_PRESETS", "TOPUP_MAX_EUR"]) delete process.env[key];
});

/** A license with a clock, a fake Bot API and Polar that record their calls, and a card method. */
const setup = async () => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  const telegram: Array<{ method: string; params: any }> = [];
  const api: TelegramApi = {
    async call<T>(method: string, params: Record<string, unknown> = {}) {
      telegram.push({ method, params });
      if (method === "createInvoiceLink") return "https://t.me/$invoice" as T;
      return true as T;
    },
  };
  const polarCalls: Array<{ method: string; path: string; body: any }> = [];
  const polar: PolarApi = {
    async call<T>(method: string, path: string, body?: unknown) {
      polarCalls.push({ method, path, body });
      if (path === "/v1/products/") return { id: "prod-topup" } as T;
      if (path === "/v1/checkouts/") return { id: "chk1", url: "https://sandbox.polar.sh/checkout/chk1" } as T;
      return {} as T;
    },
  };
  const calls: string[] = [];
  const card: PaymentMethod = {
    id: "card",
    stopRenewal: async (p) => void calls.push(`card stop ${p.charge_id}`),
    end: async (p) => void calls.push(`card end ${p.charge_id}`),
    refund: async (p) => void calls.push(`card refund ${p.charge_id}`),
  };
  billing.bot.api = api;
  billing.bot.username = "AllayChatBot";
  billing.polar = polar;
  billing.card = card;
  const made = await createLicense(billing, "Moonlands");
  const id = made.license_id;
  await billing.licenses.update(id, { telegram_user_id: 7 });
  const license = async () => (await billing.licenses.get(id))!;
  /** A first payment of [plan] in Stars, or by card. */
  const pay = (plan: string, charge = `c-${plan}-${now.getTime()}`, cardPay = false) => {
    const p = planOf(plan)!;
    const booking: Booking = {
      method: cardPay ? "card" : "stars",
      charge_id: charge,
      license: id,
      plan,
      stars: cardPay ? 0 : p.stars!,
      ...(cardPay ? { amount: Math.round(p.eur! * 100), currency: "EUR", subscription: `sub-${charge}` } : { telegram_user_id: 7 }),
      recurring: cardPay || p.subscription,
      first: true,
      owner: true,
    };
    return book(billing, booking);
  };
  const update = (u: object) => handleUpdate(billing, api, { update_id: 1, ...u } as any);
  const from = { id: 7, language_code: "en" };
  /** The bot's way through a Stars top-up: the button, the pre-checkout, the payment. */
  const starsTopup = async (stars: number, charge: string, who = from) => {
    await update({ pre_checkout_query: { id: "pc", from: who, currency: "XTR", total_amount: stars, invoice_payload: `topup:${id}:${stars}` } });
    const ok = telegram.filter((c) => c.method === "answerPreCheckoutQuery").at(-1)!.params.ok as boolean;
    if (ok) {
      await update({
        message: { message_id: 2, from: who, chat: { id: who.id, type: "private" }, successful_payment: { currency: "XTR", total_amount: stars, invoice_payload: `topup:${id}:${stars}`, telegram_payment_charge_id: charge } },
      });
    }
    return ok;
  };
  const grants = () => billing.licenses.grants(id);
  return { billing, telegram, polarCalls, calls, made, id, license, pay, update, starsTopup, grants, now: () => now, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
};

describe("top-ups (TASK-10.6, decision-10)", () => {
  test("Stars: the invoice link, a paid top-up opens a year on the plan's tier, and the plan's end stays", async () => {
    const s = await setup();
    await s.pay("month");
    const before = await quotaFor(s.billing, await s.license());
    // The link the panel and the plugin get (TASK-10.12); the bot's own button went with TASK-10.9.
    expect(await topupAllowed(s.billing, await s.license(), 500)).toBe(true);
    await topupInvoice(s.billing.bot.api!, "en", await s.license(), 500);
    expect(s.telegram.find((c) => c.method === "createInvoiceLink")!.params).toMatchObject({ payload: `topup:${s.id}:500`, currency: "XTR", prices: [{ amount: 500 }] });
    expect(s.telegram.find((c) => c.method === "createInvoiceLink")!.params.subscription_period).toBeUndefined();
    expect(await s.starsTopup(500, "t1")).toBe(true);
    const topup = (await s.grants()).find((g) => g.topup)!;
    expect(topup).toMatchObject({ payment: "t1", budget: starTopupUsd(500), ends: new Date(T0.getTime() + 365 * DAY), topup: true });
    expect(topup.tier).toBeUndefined();
    expect(topup.cap).toBeUndefined();
    const after = await quotaFor(s.billing, await s.license());
    expect(after.paidUntil).toEqual(before.paidUntil);
    expect(await s.license()).toMatchObject({ plan: "month" });
    expect((await s.billing.licenses.payment("t1"))!).toMatchObject({ plan: "topup", topup: starTopupUsd(500), stars: 500, recurring: false });
    // 500 Stars bring $6.50, $5.65 at ×1.15: 188 % of a month's $3.
    expect(s.telegram.filter((c) => c.method === "sendMessage").at(-1)!.params.text).toContain("188 %");
    expect((await accountOf(s.billing, await s.license())).topup_percent).toBe(188);
    // Delivered again, it counts once.
    await s.starsTopup(500, "t1");
    expect((await s.grants()).filter((g) => g.topup)).toHaveLength(1);
  });

  test("an Advanced plan's top-up is Advanced, and questions run on it once the plan's money is gone", async () => {
    const s = await setup();
    await s.pay("advanced_month");
    await s.starsTopup(250, "t1");
    const windows = await s.grants();
    expect(windows.find((g) => g.topup)!.tier).toBe("advanced");
    await charge(s.billing, await s.license(), 8, "advanced");
    expect(runningTier(await s.grants(), s.now()).id).toBe("advanced");
  });

  test("the plan's money goes first, then the top-up's; the limit shows the top-up on top of it", async () => {
    const s = await setup();
    await s.pay("month");
    await s.starsTopup(250, "t1");
    const quota = await quotaFor(s.billing, await s.license());
    expect(quota.remaining).toBeCloseTo(3 + starTopupUsd(250), 6);
    expect(quota.usedPercent).toBe(0);
    await charge(s.billing, await s.license(), 2);
    let [plan, topup] = [(await s.grants()).find((g) => !g.topup)!, (await s.grants()).find((g) => g.topup)!];
    expect([plan.spent, topup.spent]).toEqual([2, 0]);
    await charge(s.billing, await s.license(), 2);
    [plan, topup] = [(await s.grants()).find((g) => !g.topup)!, (await s.grants()).find((g) => g.topup)!];
    expect(plan.spent).toBeCloseTo(3, 6);
    expect(topup.spent).toBeCloseTo(1, 6);
    // $4 of $3 + $2.82: 69 %, with money left, where a month alone would be used up.
    const after = await quotaFor(s.billing, await s.license());
    expect(after.usedPercent).toBe(Math.round((4 / (3 + starTopupUsd(250))) * 100));
    expect(after.remaining).toBeCloseTo(starTopupUsd(250) - 1, 6);
  });

  test("a year's limit per 30 days doesn't hold a top-up back", async () => {
    const s = await setup();
    await s.pay("year");
    await s.starsTopup(500, "t1");
    await charge(s.billing, await s.license(), 6);
    const quota = await quotaFor(s.billing, await s.license());
    expect(quota.remaining).toBeCloseTo(starTopupUsd(500), 6);
    expect(quota.usedPercent).toBe(Math.round((6 / (6 + starTopupUsd(500))) * 100));
    const parts = allocate(await s.grants(), 1, s.now());
    expect(parts).toEqual([{ grant: (await s.grants()).find((g) => g.topup)!.id, usd: 1 }]);
  });

  test("without a plan the top-up waits: nothing runs on it, and the next plan finds it whole", async () => {
    const s = await setup();
    await s.pay("week");
    await s.starsTopup(250, "t1");
    s.tick(8 * DAY);
    const idle = await quotaFor(s.billing, await s.license());
    expect(idle).toMatchObject({ active: false, remaining: 0 });
    expect(allocate(await s.grants(), 1, s.now())).toEqual([]);
    await s.pay("month");
    const back = await quotaFor(s.billing, await s.license());
    expect(back.paidUntil).toEqual(new Date(s.now().getTime() + 30 * DAY));
    expect(back.remaining).toBeCloseTo(3 + starTopupUsd(250), 6);
  });

  test("a switch of plans neither counts a top-up nor closes it", async () => {
    const s = await setup();
    await s.pay("month", "m1");
    await s.starsTopup(1000, "t1");
    s.tick(10 * DAY);
    await s.pay("advanced_month", "a1");
    const windows = await s.grants();
    const topup = windows.find((g) => g.topup)!;
    expect(topup.ends).toEqual(new Date(T0.getTime() + 365 * DAY));
    // The bonus is the month's 20/30 of 500 Stars at Advanced's 1200 Stars for $8, nothing of the top-up's 1000 Stars.
    expect(windows.find((g) => g.bonus_from)!.budget).toBeCloseTo((((500 * 20) / 30) / 1200) * 8, 6);
    expect((await s.billing.licenses.payment("a1"))!.switched_from).toEqual(["m1"]);
  });

  test("the bot refuses a top-up on a trial, from another account, past the bounds, or past 30 days' room", async () => {
    const s = await setup();
    const trial = await s.billing.licenses.grant(s.id, { budget: 0.1, starts: s.now(), ends: new Date(T0.getTime() + 7 * DAY), trial: true });
    await s.billing.licenses.update(s.id, { trial_grant: trial.id });
    expect(await s.starsTopup(250, "x1")).toBe(false);
    expect((await accountOf(s.billing, await s.license())).topups).toEqual({ available: false, tier: null, presets: [] });
    await s.pay("month");
    expect(await s.starsTopup(250, "x2", { id: 8, language_code: "en" })).toBe(false);
    expect(await s.starsTopup(100, "x3")).toBe(false);
    expect(await s.starsTopup(10_001, "x4")).toBe(false);
    // A forged amount: the payload says 250, Telegram would charge 1.
    await s.update({ pre_checkout_query: { id: "pc", from: { id: 7 }, currency: "XTR", total_amount: 1, invoice_payload: `topup:${s.id}:250` } });
    expect(s.telegram.filter((c) => c.method === "answerPreCheckoutQuery").at(-1)!.params.ok).toBe(false);
    process.env.TOPUP_LIMIT_30_DAYS = "10";
    expect(await s.starsTopup(500, "y1")).toBe(true);
    expect(await s.starsTopup(500, "y2")).toBe(false);
    // The presets left are those that still fit: $10 − $5.65 leaves room for 250 Stars only.
    expect((await accountOf(s.billing, await s.license())).topups.presets).toEqual([{ method: "stars", stars: 250, percent: 94 }]);
    s.tick(31 * DAY);
    await s.pay("month");
    expect(await s.starsTopup(500, "y3")).toBe(true);
    // A blocked license buys nothing.
    await s.billing.licenses.update(s.id, { blocked_at: s.now() });
    expect(await s.starsTopup(250, "z1")).toBe(false);
  });

  test("card: an ad-hoc price on the backend's one top-up product, booked by order.paid once", async () => {
    const s = await setup();
    await s.pay("month", "o1", true);
    await expect(createTopupCheckout(s.billing, await s.license(), 4)).rejects.toThrow(CheckoutRefused);
    await createTopupCheckout(s.billing, await s.license(), 14, { locale: "de" });
    await createTopupCheckout(s.billing, await s.license(), 27);
    expect(s.polarCalls.filter((c) => c.path === "/v1/products/")).toHaveLength(1);
    const checkout = s.polarCalls.find((c) => c.path === "/v1/checkouts/")!.body;
    expect(checkout).toEqual({
      products: ["prod-topup"],
      prices: { "prod-topup": [{ amount_type: "fixed", price_amount: 1400, price_currency: "eur", tax_behavior: "inclusive" }] },
      metadata: { license: s.id, kind: "topup", topup_cents: 1400, topup_usd: cardTopupUsd(14) },
      allow_discount_codes: false,
      locale: "de",
    });
    const order = { id: "ord-t1", status: "paid", billing_reason: "purchase", subscription_id: null, customer_id: "cus1", product_id: "prod-topup", total_amount: 1400, currency: "eur", metadata: checkout.metadata, customer: { email: "payer@example.com" } };
    await handlePolarEvent(s.billing, { type: "order.paid", data: order });
    await handlePolarEvent(s.billing, { type: "order.paid", data: order });
    const topups = (await s.grants()).filter((g) => g.topup);
    expect(topups).toHaveLength(1);
    expect(topups[0]).toMatchObject({ budget: cardTopupUsd(14), payment: "ord-t1" });
    expect(await s.license()).toMatchObject({ plan: "month", renews: true, subscription_charge_id: "o1" });
    expect((await s.billing.licenses.payment("ord-t1"))!).toMatchObject({ method: "card", plan: "topup", amount: 1400, currency: "EUR" });
    // Refunded in Polar's dashboard: the top-up's window goes, the plan's subscription stays.
    await handlePolarEvent(s.billing, { type: "order.refunded", data: { ...order, status: "refunded" } });
    expect((await s.grants()).some((g) => g.topup)).toBe(false);
    expect(await s.license()).toMatchObject({ renews: true });
  });

  test("the pay page sells a card top-up by euros, and says why it won't", async () => {
    const s = await setup();
    const deps = { billing: s.billing, servers: memoryServers() } as unknown as AllayDeps;
    const post = async (body: object) => {
      const req = Object.assign(new Request(`http://localhost/api/v2/pay/${s.made.claim_code}/checkout`, { method: "POST", body: JSON.stringify(body) }), { params: { claim: s.made.claim_code } });
      const response = await handlePay(deps)(req);
      return { status: response.status, body: (await response.json()) as any };
    };
    expect(await post({ topup: 14 })).toMatchObject({ status: 409, body: { error: { code: "TOPUP_NO_PLAN" } } });
    await s.pay("month");
    expect(await post({ topup: 14, plan: "month" })).toMatchObject({ status: 400 });
    expect(await post({ topup: 3 })).toMatchObject({ status: 409, body: { error: { code: "TOPUP_AMOUNT" } } });
    expect(await post({ topup: 14 })).toEqual({ status: 200, body: { url: "https://sandbox.polar.sh/checkout/chk1", expires_at: null } });
    const view = await handlePay(deps)(Object.assign(new Request(`http://localhost/api/v2/pay/${s.made.claim_code}`), { params: { claim: s.made.claim_code } }));
    expect(((await view.json()) as any).topups.available).toBe(true);
  });

  test("card: no checkout on a trial or with a blocked license", async () => {
    const s = await setup();
    expect(await createTopupCheckout(s.billing, await s.license(), 14).catch((e: CheckoutRefused) => e.code)).toBe("TOPUP_NO_PLAN");
    await s.pay("month");
    await s.billing.licenses.update(s.id, { blocked_at: s.now() });
    expect(await createTopupCheckout(s.billing, await s.license(), 14).catch((e: CheckoutRefused) => e.code)).toBe("LICENSE_BLOCKED");
  });

  test("a refund, a refunded and revoked license, and a move work as for plans", async () => {
    const s = await setup();
    await s.pay("month", "m1");
    await s.starsTopup(250, "t1");
    s.telegram.length = 0;
    await refundPayment(s.billing, "t1");
    expect(s.telegram.map((c) => `${c.method} ${c.params.telegram_payment_charge_id}`)).toEqual(["refundStarPayment t1"]);
    expect((await s.grants()).some((g) => g.topup)).toBe(false);
    expect((await s.license()).renews).toBe(true);
    await s.starsTopup(250, "t2");
    await refundLicense(s.billing, await s.license());
    expect(s.telegram.filter((c) => c.method === "refundStarPayment").map((c) => c.params.telegram_payment_charge_id).sort()).toEqual(["m1", "t1", "t2"]);
    expect((await s.license()).revoked_at).toBeDefined();
    // A top-up for a license that's gone goes back.
    s.telegram.length = 0;
    await s.update({
      message: { message_id: 3, from: { id: 7 }, chat: { id: 7, type: "private" }, successful_payment: { currency: "XTR", total_amount: 250, invoice_payload: `topup:${s.id}:250`, telegram_payment_charge_id: "late" } },
    });
    expect(s.telegram.map((c) => c.method)).toContain("refundStarPayment");
    // A move takes a top-up along, as every window but trials.
    const t = await setup();
    await t.pay("month");
    await t.starsTopup(500, "t1");
    const target = await createLicense(t.billing, "New");
    await moveLicense(t.billing, await t.license(), (await t.billing.licenses.get(target.license_id))!, { telegram: 7 });
    expect((await t.billing.licenses.grants(target.license_id)).filter((g) => g.topup).map((g) => g.payment)).toEqual(["t1"]);
  });

  test("presets come from the settings, within the bounds", async () => {
    expect(cardPresets()).toEqual([7.5, 14, 27, 66.5]);
    expect(starPresets()).toEqual([250, 500, 1000, 2500]);
    process.env.TOPUP_CARD_PRESETS = "10, 20, 150";
    process.env.TOPUP_MAX_EUR = "120";
    expect(cardPresets()).toEqual([10, 20]);
    process.env.TOPUP_CARD_PRESETS = "none";
    expect(cardPresets()).toEqual([]);
  });

  test("what stays with us is at least the budget × 1.15, by card and in Stars, at any amount", () => {
    for (let cents = Math.round(settings.get("TOPUP_MIN_EUR") * 100); cents <= settings.get("TOPUP_MAX_EUR") * 100; cents += 7) {
      const eur = cents / 100;
      expect(cardNet(eur)).toBeGreaterThanOrEqual(cardTopupUsd(eur) * 1.15 - 1e-9);
    }
    for (let stars = settings.get("TOPUP_MIN_STARS"); stars <= settings.get("TOPUP_MAX_STARS"); stars += 13) {
      expect(stars * settings.get("STAR_USD")).toBeGreaterThanOrEqual(starTopupUsd(stars) * 1.15 - 1e-9);
    }
    // The presets of decision-10, by card about $5, $10, $20, $50.
    expect([7.5, 14, 27, 66.5].map(cardTopupUsd)).toEqual([5.27, 10.22, 20.12, 50.2]);
  });

  test("quota counts a top-up only while a plan runs", () => {
    const g = (over: object) => ({ id: Math.random().toString(), license: "l", budget: 3, spent: 0, starts: T0, ends: new Date(T0.getTime() + 30 * DAY), ...over }) as any;
    const now = new Date(T0.getTime() + DAY);
    expect(quotaOf([g({ topup: true, ends: new Date(T0.getTime() + 365 * DAY) })], now)).toMatchObject({ active: false, paidUntil: null, remaining: 0 });
    expect(quotaOf([g({ trial: true, budget: 0.1 }), g({ topup: true })], now).remaining).toBeCloseTo(0.1, 6);
  });
});
