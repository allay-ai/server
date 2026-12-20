import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import mongoose from "mongoose";
import { accountOf } from "../src/features/billing/account";
import { type Billing, charge, createLicense, quotaFor } from "../src/entities/license/lib/billing";
import { createTopupCheckout } from "../src/features/billing/card/checkout";
import type { PolarApi } from "../src/infrastructure/polar/polar.client";
import { handlePolarEvent } from "../src/features/billing/card/polar.events";
import type { PaymentMethod } from "../src/entities/license/lib/methods";
import { type Booking, book, refundPayment } from "../src/features/billing/payments";
import { allocate, planOf, quotaOf } from "../src/entities/license/lib/plans";
import { runningTier } from "../src/entities/license/lib/tiers";
import { checkTopup, cardNet, cardTopupUsd, starTopupUsd } from "../src/features/billing/topups";
import { moveLicense } from "../src/features/billing/transfer";
import { settings } from "../src/shared/infra/settings/settings";
import { handleUpdate } from "../src/features/telegram/telegram.bot";
import type { TelegramApi } from "../src/infrastructure/telegram/telegram.client";
import { type PaymentRecord, mongoLicenses } from "../src/infrastructure/billing/licenses";
import type { OfferRecord } from "../src/infrastructure/billing/commerce";
import { GrantModel, LicenseModel, PaymentModel } from "../src/entities/license/license.model";
import { testBilling } from "./helpers";

/**
 * The audit of top-ups (TASK-11.3): a top-up is budget sold near cost (× TOPUP_MARKUP) on top of a paid plan, so every
 * way to get it without a plan, past the limit of 30 days, twice through a switch, or after its money went back is tried
 * here. After each one, the money we keep covers what the license spent and may still spend at least × TOPUP_MARKUP.
 */

const MONGODB = process.env.ALLAY_TEST_MONGODB;
if (MONGODB) {
  beforeAll(() => mongoose.connect(MONGODB));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
}

const DAY = 86_400_000;
const T0 = new Date("2026-12-17T10:00:00Z");

afterEach(() => {
  delete process.env.TOPUP_LIMIT_30_DAYS;
});

// What stays with us, as topups.ts counts it: a Star brings STAR_USD, a card's euros less VAT, Polar's 6.5 % and $0.50.
const netOf = (p: PaymentRecord) => (p.method === "card" ? cardNet((p.amount ?? 0) / 100) : p.stars * settings.get("STAR_USD"));

const offer = (license: string, patch: Partial<OfferRecord> = {}): OfferRecord => ({
  id: "abcdefgh12",
  license,
  kind: "server",
  tier: "advanced",
  days: 30,
  budget: 20,
  renews: true,
  stars: 2500,
  eur: 40,
  created_at: T0,
  created_by: "owner",
  ...patch,
});

const setup = async () => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  if (MONGODB) {
    await mongoose.connection.dropDatabase();
    await Promise.all([LicenseModel.syncIndexes(), GrantModel.syncIndexes(), PaymentModel.syncIndexes()]);
    billing.licenses = mongoLicenses;
  }
  const calls: string[] = [];
  const telegram: Array<{ method: string; params: any }> = [];
  const api: TelegramApi = {
    async call<T>(method: string, params: Record<string, unknown> = {}) {
      telegram.push({ method, params });
      if (method === "refundStarPayment") calls.push(`stars refund ${String(params.telegram_payment_charge_id)}`);
      if (method === "createInvoiceLink") return "https://t.me/$invoice" as T;
      return true as T;
    },
  };
  const polar: PolarApi = {
    async call<T>(_method: string, path: string) {
      if (path === "/v1/products/") return { id: "prod-topup" } as T;
      if (path === "/v1/checkouts/") return { id: "chk", url: "https://sandbox.polar.sh/checkout/chk" } as T;
      return {} as T;
    },
  };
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
  const id = (await createLicense(billing, "Moonlands")).license_id;
  await billing.licenses.update(id, { telegram_user_id: 7 });
  const license = async (which = id) => (await billing.licenses.get(which))!;
  /** A first payment of [plan] (an offer too) in Stars, or by card. */
  const pay = async (plan: string, chargeId: string, cardPay = false, which = id) => {
    const p = planOf(plan) ?? { stars: 2500, eur: 40, subscription: true };
    const booking: Booking = {
      method: cardPay ? "card" : "stars",
      charge_id: chargeId,
      license: which,
      plan,
      stars: cardPay ? 0 : p.stars!,
      ...(cardPay ? { amount: Math.round(p.eur! * 100), currency: "EUR", subscription: `sub-${chargeId}` } : { telegram_user_id: 7 }),
      recurring: cardPay || p.subscription,
      first: true,
      owner: true,
    };
    return book(billing, booking);
  };
  const update = (u: object) => handleUpdate(billing, api, { update_id: 1, ...u } as any);
  const preCheckout = async (stars: number, which = id) => {
    await update({ pre_checkout_query: { id: "pc", from: { id: 7, language_code: "en" }, currency: "XTR", total_amount: stars, invoice_payload: `topup:${which}:${stars}` } });
    return telegram.filter((c) => c.method === "answerPreCheckoutQuery").at(-1)!.params.ok as boolean;
  };
  const starsPaid = (stars: number, chargeId: string, which = id) =>
    update({
      message: {
        message_id: 2,
        from: { id: 7, language_code: "en" },
        chat: { id: 7, type: "private" },
        successful_payment: { currency: "XTR", total_amount: stars, invoice_payload: `topup:${which}:${stars}`, telegram_payment_charge_id: chargeId },
      },
    });
  /** The bot's way through a Stars top-up: the pre-checkout, then the payment. */
  const starsTopup = async (stars: number, chargeId: string) => {
    const ok = await preCheckout(stars);
    if (ok) await starsPaid(stars, chargeId);
    return ok;
  };
  /** A card top-up: the checkout's metadata, then its order.paid with [paid] euros and the metadata [forged] says. */
  const cardTopup = async (eur: number, orderId: string, forged: Record<string, unknown> = {}, paid = eur) => {
    let metadata: Record<string, unknown> = {};
    billing.polar = {
      async call<T>(_method: string, path: string, body?: any) {
        if (path === "/v1/products/") return { id: "prod-topup" } as T;
        if (path === "/v1/checkouts/") metadata = body.metadata;
        return { id: "chk", url: "https://sandbox.polar.sh/checkout/chk" } as T;
      },
    };
    await createTopupCheckout(billing, await license(), eur);
    return async () =>
      handlePolarEvent(billing, {
        type: "order.paid",
        data: { id: orderId, status: "paid", billing_reason: "purchase", subscription_id: null, customer_id: "cus1", product_id: "prod-topup", total_amount: Math.round(paid * 100), currency: "eur", metadata: { ...metadata, ...forged } },
      });
  };
  const grants = (which = id) => billing.licenses.grants(which);
  const topups = async (which = id) => (await grants(which)).filter((g) => g.topup);
  let spent = 0;
  /** Spends [usd] the way a run does: on the tier running now, from the windows allocate picks. */
  const spend = async (usd: number) => {
    await charge(billing, await license(), usd, runningTier(await grants(), now).id);
    spent += usd;
  };
  /** What the license may still spend, every window that hasn't ended counted in full. */
  const left = async (which = id) => (await grants(which)).filter((g) => g.ends > now && !g.trial).reduce((sum, g) => sum + Math.max(0, g.budget - g.spent), 0);
  const money = async (which = id) => (await billing.licenses.payments({ license: which, limit: 1000 })).filter((p) => !p.refunded_at).reduce((sum, p) => sum + netOf(p), 0);
  /** The worst case: everything left gets spent. */
  const margin = async (which = id) => (await money(which)) / (spent + (await left(which)));
  return { billing, calls, telegram, id, license, pay, preCheckout, starsPaid, starsTopup, cardTopup, grants, topups, spend, left, money, margin, now: () => now, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
};

const MARKUP = () => settings.get("TOPUP_MARKUP");

describe("top-ups: what they stand on (AC #1)", () => {
  test("a personal offer is a paid plan: its top-ups are sold, on its tier, and the cabinet and the checkout agree", async () => {
    const s = await setup();
    await s.billing.commerce.createOffer(offer(s.id));
    await s.pay("offer_abcdefgh12", "o1");
    const account = await accountOf(s.billing, await s.license());
    expect(account.topups.available).toBe(true);
    expect(account.topups.tier).toBe("advanced");
    expect(await checkTopup(s.billing, await s.license(), starTopupUsd(250), true)).toMatchObject({ ok: true });
    expect(await s.starsTopup(250, "t1")).toBe(true);
    expect((await s.topups())[0]).toMatchObject({ tier: "advanced", budget: starTopupUsd(250) });
    // The bot's thanks say what the top-up adds to the offer's limit: $2.82 of $20.
    expect(s.telegram.filter((c) => c.method === "sendMessage").at(-1)!.params.text).toContain(`${Math.round((starTopupUsd(250) / 20) * 100)} %`);
  });

  test("never on a trial, a budget an admin gave, a gift code's days, or a plan that went back", async () => {
    const s = await setup();
    const ends = new Date(T0.getTime() + 30 * DAY);
    const trial = await s.billing.licenses.grant(s.id, { budget: 0.1, starts: T0, ends: new Date(T0.getTime() + 7 * DAY), trial: true });
    await s.billing.licenses.update(s.id, { trial_grant: trial.id });
    expect(await checkTopup(s.billing, await s.license(), 5, true)).toEqual({ ok: false, code: "TOPUP_NO_PLAN" });
    // A budget given by hand (or a gift code, which opens the same window without a payment).
    await s.billing.licenses.grant(s.id, { budget: 3, starts: T0, ends });
    expect(await checkTopup(s.billing, await s.license(), 5, true)).toEqual({ ok: false, code: "TOPUP_NO_PLAN" });
    expect(await s.preCheckout(250)).toBe(false);
    expect((await accountOf(s.billing, await s.license())).topups.available).toBe(false);
    await s.pay("month", "m1");
    expect(await s.preCheckout(250)).toBe(true);
    await refundPayment(s.billing, "m1");
    expect(await s.preCheckout(250)).toBe(false);
    expect((await accountOf(s.billing, await s.license())).topups.available).toBe(false);
  });

  test("the price: every amount by card and in Stars leaves at least the budget × the markup", () => {
    for (let cents = settings.get("TOPUP_MIN_EUR") * 100; cents <= settings.get("TOPUP_MAX_EUR") * 100; cents++) {
      const usd = cardTopupUsd(cents / 100);
      if (usd > 0) expect(cardNet(cents / 100) / usd).toBeGreaterThanOrEqual(MARKUP() - 1e-9);
    }
    for (let stars = settings.get("TOPUP_MIN_STARS"); stars <= settings.get("TOPUP_MAX_STARS"); stars++) {
      expect((stars * settings.get("STAR_USD")) / starTopupUsd(stars)).toBeGreaterThanOrEqual(MARKUP() - 1e-9);
    }
  });
});

describe("top-ups: how they're spent (AC #2)", () => {
  test("after the plan's money, without moving its end, past a year's cap, and for 365 days while a plan runs", async () => {
    const s = await setup();
    await s.pay("year", "y1");
    const paidUntil = (await quotaFor(s.billing, await s.license())).paidUntil;
    s.tick(10 * DAY);
    await s.starsTopup(1000, "t1");
    expect((await quotaFor(s.billing, await s.license())).paidUntil).toEqual(paidUntil);
    // The year's $6 of these 30 days first, then the top-up, which the cap doesn't hold back.
    await s.spend(5);
    expect((await s.topups())[0]!.spent).toBe(0);
    await s.spend(4);
    expect((await s.topups())[0]!.spent).toBeCloseTo(3, 6);
    // The year ends; nothing runs on the top-up until a plan does again.
    s.tick(360 * DAY);
    expect(await quotaFor(s.billing, await s.license())).toMatchObject({ active: false, remaining: 0 });
    expect(allocate(await s.grants(), 1, s.now())).toEqual([]);
    await s.pay("month", "m1");
    expect((await quotaFor(s.billing, await s.license())).remaining).toBeCloseTo(3 + starTopupUsd(1000) - 3, 6);
    // Its 365 days count from the purchase, through the pause; the month that runs on doesn't stretch them.
    s.tick(6 * DAY);
    expect(await s.topups()).toHaveLength(1);
    expect((await quotaFor(s.billing, await s.license())).remaining).toBeCloseTo(3, 6);
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
  });
});

describe("top-ups through a switch of plans (AC #3)", () => {
  test("Basic to Advanced: the top-up stays whole on Basic, isn't in the bonus, and runs once Advanced's money is gone", async () => {
    const s = await setup();
    await s.pay("month", "m1");
    await s.starsTopup(1000, "t1");
    await s.spend(1);
    s.tick(10 * DAY);
    const quoted = (await accountOf(s.billing, await s.license())).plans.find((p) => p.id === "advanced_month")!.switch!.bonus_percent;
    await s.pay("advanced_month", "a1");
    const windows = await s.grants();
    const topup = windows.find((g) => g.topup)!;
    expect(topup).toMatchObject({ budget: starTopupUsd(1000), spent: 0, ends: new Date(T0.getTime() + 365 * DAY) });
    expect(topup.tier).toBeUndefined();
    // The bonus is the month's alone: 20 of 30 days and 2 of $3 left, 500 Stars at Advanced's 1200 Stars for $8.
    const bonus = windows.find((g) => g.bonus_from)!;
    expect(bonus.budget).toBeCloseTo(((500 * 2) / 3 / 1200) * 8, 6);
    expect(bonus.bonus_from).toEqual(["m1"]);
    expect(quoted).toBe((await accountOf(s.billing, await s.license())).bonus_percent!);
    expect(runningTier(windows, s.now()).id).toBe("advanced");
    // A run overshoots the last of Advanced's money a little, as runs do.
    await s.spend(8 + bonus.budget + 0.01);
    expect(runningTier(await s.grants(), s.now()).id).toBe("basic");
    await s.spend(2);
    expect((await s.topups())[0]!.spent).toBeCloseTo(2, 6);
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
  });

  test("a plan spent down to its top-up brings no bonus, and the top-up keeps what it has left", async () => {
    const s = await setup();
    await s.pay("month", "m1");
    await s.starsTopup(500, "t1");
    await s.spend(3);
    await s.spend(1);
    s.tick(5 * DAY);
    await s.pay("advanced_month", "a1");
    const windows = await s.grants();
    expect(windows.filter((g) => g.bonus_from)).toEqual([]);
    expect(windows.find((g) => g.topup)!).toMatchObject({ budget: starTopupUsd(500), ends: new Date(T0.getTime() + 365 * DAY) });
    expect(windows.find((g) => g.topup)!.spent).toBeCloseTo(1, 6);
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
  });

  test("Advanced to Basic: the Advanced top-up stays Advanced, nothing of it in the bonus, nothing twice", async () => {
    const s = await setup();
    await s.pay("advanced_month", "a1");
    await s.starsTopup(1000, "t1");
    s.tick(15 * DAY);
    await s.pay("month", "m1");
    const windows = await s.grants();
    expect(windows.find((g) => g.topup)!).toMatchObject({ tier: "advanced", budget: starTopupUsd(1000), spent: 0 });
    // Half of 1200 Stars at the month's 500 Stars for $3.
    expect(windows.find((g) => g.bonus_from)!.budget).toBeCloseTo((600 / 500) * 3, 6);
    const open = windows.filter((g) => g.starts <= s.now() && s.now() < g.ends);
    expect(open.reduce((sum, g) => sum + g.budget - g.spent, 0)).toBeCloseTo(3 + (600 / 500) * 3 + starTopupUsd(1000), 6);
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
  });
});

describe("top-ups when money goes back (AC #4)", () => {
  test("a refund or a lost dispute of the plan under a top-up: nothing runs on it until a plan is paid again", async () => {
    for (const how of ["refund", "dispute"] as const) {
      const s = await setup();
      await s.pay("month", "m1", true);
      const paid = await s.cardTopup(14, "ord-t1");
      await paid();
      if (how === "refund") await refundPayment(s.billing, "m1");
      else await handlePolarEvent(s.billing, { type: "dispute.updated", data: { id: "d1", status: "lost", order_id: "m1" } });
      expect(await quotaFor(s.billing, await s.license())).toMatchObject({ active: false, remaining: 0 });
      expect(allocate(await s.grants(), 1, s.now())).toEqual([]);
      expect((await accountOf(s.billing, await s.license())).topups.available).toBe(false);
      expect(await s.topups()).toHaveLength(1);
      expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
    }
  });

  test("a lost dispute of the top-up itself closes it and leaves the plan alone", async () => {
    const s = await setup();
    await s.pay("month", "m1", true);
    await (await s.cardTopup(27, "ord-t1"))();
    await handlePolarEvent(s.billing, { type: "dispute.updated", data: { id: "d1", status: "lost", order_id: "ord-t1" } });
    expect(await s.topups()).toEqual([]);
    expect(await s.license()).toMatchObject({ plan: "month", renews: true });
    expect((await quotaFor(s.billing, await s.license())).remaining).toBeCloseTo(3, 6);
  });

  test("a move takes the top-ups and their 30 days along, so a new license doesn't start the limit over", async () => {
    process.env.TOPUP_LIMIT_30_DAYS = "10";
    const s = await setup();
    await s.pay("month", "m1");
    expect(await s.starsTopup(500, "t1")).toBe(true);
    const target = (await createLicense(s.billing, "New")).license_id;
    await moveLicense(s.billing, await s.license(), await s.license(target), { telegram: 7 });
    expect((await s.topups(target)).map((g) => g.payment)).toEqual(["t1"]);
    expect(await checkTopup(s.billing, await s.license(target), starTopupUsd(500), true)).toEqual({ ok: false, code: "TOPUP_LIMIT" });
    expect(await checkTopup(s.billing, await s.license(), starTopupUsd(250), true)).toEqual({ ok: false, code: "LICENSE_BLOCKED" });
  });
});

describe("top-ups against the plans' prices and the limit of 30 days (AC #5)", () => {
  test("two card checkouts within the limit, both paid: the one past it goes back", async () => {
    process.env.TOPUP_LIMIT_30_DAYS = "30";
    const s = await setup();
    await s.pay("month", "m1", true);
    const first = await s.cardTopup(27, "ord-1");
    const second = await s.cardTopup(27, "ord-2");
    await first();
    await second();
    expect((await s.topups()).map((g) => g.payment)).toEqual(["ord-1"]);
    expect(s.calls).toContain("card refund ord-2");
    expect(await s.billing.licenses.payment("ord-2")).toBeNull();
    // Delivered again, the one that counted stays booked once.
    await first();
    expect(await s.topups()).toHaveLength(1);
  });

  test("two Stars pre-checkouts within the limit, both paid: the one past it goes back", async () => {
    process.env.TOPUP_LIMIT_30_DAYS = "10";
    const s = await setup();
    await s.pay("month", "m1");
    expect(await s.preCheckout(500)).toBe(true);
    expect(await s.preCheckout(500)).toBe(true);
    await s.starsPaid(500, "t1");
    await s.starsPaid(500, "t2");
    expect((await s.topups()).map((g) => g.payment)).toEqual(["t1"]);
    expect(s.calls).toEqual(["stars refund t2"]);
    expect(s.telegram.filter((c) => c.method === "sendMessage").at(-1)!.params.text).toContain("as much as 30 days allow");
  });

  test("a card order buys what its euros buy, whatever its metadata says", async () => {
    const s = await setup();
    await s.pay("month", "m1", true);
    await (await s.cardTopup(7.5, "ord-1", { topup_usd: 50, topup_cents: 750 }))();
    expect((await s.topups())[0]!.budget).toBe(cardTopupUsd(7.5));
    // A checkout for €66.50 paid with €7.50 buys €7.50's worth.
    await (await s.cardTopup(66.5, "ord-2", {}, 7.5))();
    expect((await s.topups()).find((g) => g.payment === "ord-2")!.budget).toBeLessThanOrEqual(cardTopupUsd(7.5));
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
  });

  test("top-ups instead of a plan: none without one, and on the cheapest plan they still keep the markup", async () => {
    const s = await setup();
    expect(await s.preCheckout(250)).toBe(false);
    await s.pay("week", "w1");
    for (const [i, stars] of [10_000, 10_000, 250].entries()) await s.starsTopup(stars, `t${i}`);
    // $200 in 30 days, and no more.
    expect((await s.topups()).reduce((sum, g) => sum + g.budget, 0)).toBeLessThanOrEqual(settings.get("TOPUP_LIMIT_30_DAYS"));
    await s.spend(0.75);
    await s.spend(50);
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
    // A Star buys more budget in a top-up than in any plan sold in Stars: that's the markup, not a way round the plans.
    const perStar = starTopupUsd(1000) / 1000;
    expect(perStar).toBeLessThanOrEqual((settings.get("STAR_USD")) / MARKUP() + 1e-9);
  });
});

describe("top-ups: the worst case (AC #6)", () => {
  test("each way of paying, with a switch, a refund, and a move: the money kept covers all that's spent and left × the markup", async () => {
    const s = await setup();
    await s.pay("month", "m1", true);
    await (await s.cardTopup(66.5, "ord-1"))();
    await s.starsTopup(2500, "t1");
    await s.spend(10);
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
    s.tick(3 * DAY);
    await s.pay("advanced_year", "a1", true);
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
    await s.spend(30);
    await refundPayment(s.billing, "t1");
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
    s.tick(40 * DAY);
    await s.pay("month", "m2");
    expect(await s.margin()).toBeGreaterThanOrEqual(MARKUP());
  });
});
