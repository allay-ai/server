import { describe, expect, test } from "bun:test";
import { type Billing, createLicense } from "../src/entities/license/lib/billing";
import { type PaymentMethod, methodOf } from "../src/entities/license/lib/methods";
import { type Booking, MethodUnavailable, book, refundLicense, refundPayment, renewing, stopRenewal } from "../src/features/billing/payments";
import { cardPlans, planOf, priceOf } from "../src/entities/license/lib/plans";
import type { PaymentRecord } from "../src/infrastructure/billing/licenses";
import type { TelegramApi } from "../src/infrastructure/telegram/telegram.client";
import { testBilling } from "./helpers";

const DAY = 86_400_000;
const T0 = new Date("2026-12-11T10:00:00Z");

/** A card provider that records what the rules ask of it. */
const fakeCard = () => {
  const calls: Array<{ call: "stop" | "refund"; charge: string }> = [];
  const method: PaymentMethod = {
    id: "card",
    async stopRenewal(payment) {
      calls.push({ call: "stop", charge: payment.charge_id });
    },
    async refund(payment) {
      calls.push({ call: "refund", charge: payment.charge_id });
    },
  };
  return { method, calls };
};

/** A Bot API that records every call. */
const fakeBot = () => {
  const calls: Array<{ method: string; params: any }> = [];
  const api: TelegramApi = {
    async call<T>(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      return true as T;
    },
  };
  return { api, calls };
};

const setup = async () => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  const card = fakeCard();
  const bot = fakeBot();
  billing.card = card.method;
  billing.bot.api = bot.api;
  const made = await createLicense(billing);
  await billing.licenses.update(made.license_id, { telegram_user_id: 7 });
  return { billing, card, bot, license: made.license_id, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
};

/** A payment as each provider would deliver it: a card order, or a Stars charge from the license's own account. */
const payment = (method: "stars" | "card", license: string, charge: string, extra: Partial<Booking> = {}): Booking => ({
  method,
  charge_id: charge,
  license,
  plan: "month",
  stars: method === "stars" ? 500 : 0,
  ...(method === "card" ? { amount: 700, currency: "EUR", subscription: `sub-${charge}`, customer: "cus-1" } : { telegram_user_id: 7 }),
  recurring: true,
  first: true,
  owner: true,
  ...extra,
});

describe.each(["stars", "card"] as const)("the rules of 6.18.4, paid by %s", (method) => {
  test("a payment opens its plan's windows once, however often it's delivered", async () => {
    const s = await setup();
    const booked = await book(s.billing, payment(method, s.license, "c1"));
    expect(booked).toMatchObject({ kind: "booked", renewal: false, paidUntil: new Date(T0.getTime() + 30 * DAY) });
    expect(await book(s.billing, payment(method, s.license, "c1"))).toEqual({ kind: "again" });
    const grants = await s.billing.licenses.grants(s.license);
    expect(grants).toHaveLength(1);
    expect(grants[0].budget).toBe(3);
    const kept = (await s.billing.licenses.payment("c1"))!;
    expect(methodOf(kept)).toBe(method);
    expect(await s.billing.licenses.get(s.license)).toMatchObject({ plan: "month", renews: true, subscription_charge_id: "c1" });
  });

  test("a payment for a deleted or revoked license goes back with its subscription", async () => {
    const s = await setup();
    await s.billing.licenses.remove(s.license);
    expect(await book(s.billing, payment(method, s.license, "c1"))).toEqual({ kind: "returned" });
    if (method === "card") expect(s.card.calls).toEqual([{ call: "stop", charge: "c1" }, { call: "refund", charge: "c1" }]);
    else expect(s.bot.calls.map((c) => c.method)).toEqual(["editUserStarSubscription", "refundStarPayment"]);
    expect(await s.billing.licenses.payment("c1")).toBeNull();
  });

  test("blocking or deleting stops the renewal at the provider that renews it", async () => {
    const s = await setup();
    await book(s.billing, payment(method, s.license, "c1"));
    await stopRenewal(s.billing, (await s.billing.licenses.get(s.license))!);
    if (method === "card") expect(s.card.calls).toEqual([{ call: "stop", charge: "c1" }]);
    else expect(s.bot.calls).toEqual([{ method: "editUserStarSubscription", params: { user_id: 7, telegram_payment_charge_id: "c1", is_canceled: true } }]);
    expect(await s.billing.licenses.get(s.license)).toMatchObject({ renews: false, stopped_at: T0 });
  });

  test("a refund returns the money, closes the windows, and stops the subscription", async () => {
    const s = await setup();
    await book(s.billing, payment(method, s.license, "c1"));
    const done = await refundPayment(s.billing, "c1");
    expect(done?.payment.charge_id).toBe("c1");
    if (method === "card") expect(s.card.calls).toEqual([{ call: "refund", charge: "c1" }, { call: "stop", charge: "c1" }]);
    else expect(s.bot.calls.map((c) => c.method)).toEqual(["refundStarPayment", "editUserStarSubscription"]);
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(0);
    expect((await s.billing.licenses.get(s.license))!.renews).toBe(false);
    expect(await refundPayment(s.billing, "c1")).toBeNull();
  });

  test("refund and revoke returns every payment and stops what renews", async () => {
    const s = await setup();
    await book(s.billing, payment(method, s.license, "c1"));
    await book(s.billing, payment(method, s.license, "c2", { first: false }));
    const done = await refundLicense(s.billing, (await s.billing.licenses.get(s.license))!);
    expect(done.payments).toBe(2);
    expect((await s.billing.licenses.get(s.license))!.revoked_at).toEqual(T0);
  });

  test("someone else's subscription is never the license's to stop or resume", async () => {
    const s = await setup();
    await book(s.billing, payment(method, s.license, "c1", { owner: false }));
    expect((await s.billing.licenses.get(s.license))!.subscription_charge_id).toBeUndefined();
  });
});

describe("two ways of paying together", () => {
  test("one subscription at a time: a card subscription stops the Stars one, and the other way round", async () => {
    const s = await setup();
    await book(s.billing, payment("stars", s.license, "stars-1"));
    expect(await renewing(s.billing, (await s.billing.licenses.get(s.license))!)).toBe(true);
    await book(s.billing, payment("card", s.license, "card-1"));
    expect(s.bot.calls).toEqual([{ method: "editUserStarSubscription", params: { user_id: 7, telegram_payment_charge_id: "stars-1", is_canceled: true } }]);
    expect(await s.billing.licenses.get(s.license)).toMatchObject({ renews: true, subscription_charge_id: "card-1" });
    // Both payments' money stays: the second adds its month after the first.
    expect((await s.billing.licenses.grants(s.license)).map((g) => g.budget)).toEqual([3, 3]);

    await book(s.billing, payment("stars", s.license, "stars-2"));
    expect(s.card.calls).toEqual([{ call: "stop", charge: "card-1" }]);
    expect((await s.billing.licenses.get(s.license))!.subscription_charge_id).toBe("stars-2");
  });

  test("a renewal of the running subscription stops nothing", async () => {
    const s = await setup();
    await book(s.billing, payment("card", s.license, "card-1"));
    s.tick(30 * DAY);
    const renewal = await book(s.billing, payment("card", s.license, "card-2", { first: false, subscription: "sub-card-1" }));
    expect(renewal).toMatchObject({ kind: "booked", renewal: true });
    expect(s.card.calls).toEqual([]);
  });

  test("refunding needs the provider that took the money", async () => {
    const s = await setup();
    await book(s.billing, payment("card", s.license, "card-1"));
    s.billing.card = undefined;
    expect(refundPayment(s.billing, "card-1")).rejects.toBeInstanceOf(MethodUnavailable);
  });

  test("payments from before 7.0 read as Stars", () => {
    const old = { charge_id: "x", license: "l", plan: "month", stars: 500, telegram_user_id: 7, at: T0, recurring: true } as PaymentRecord;
    expect(methodOf(old)).toBe("stars");
  });

  test("a plan has a price for each way of paying, and weeks aren't sold by card", async () => {
    // decision-6: €7 and €70, Solo €3 and €25; a year costs ten months in Stars too.
    expect(priceOf(planOf("month")!, "card")).toBe(7);
    expect(priceOf(planOf("month")!, "stars")).toBe(500);
    expect(priceOf(planOf("year")!, "card")).toBe(70);
    expect(priceOf(planOf("year")!, "stars")).toBe(5000);
    expect(priceOf(planOf("solo_year")!, "stars")).toBe(1500);
    expect(planOf("week")!.eur).toBeNull();
    expect(cardPlans("server").map((p) => p.id)).toEqual(["month", "year", "advanced_month", "advanced_year"]);
    expect(cardPlans("solo").map((p) => p.id)).toEqual(["solo_month", "solo_year", "solo_advanced_month", "solo_advanced_year"]);
    // A price of 0 takes a plan off the card.
    process.env.PLAN_YEAR_EUR = "0";
    try {
      expect(cardPlans("server").map((p) => p.id)).toEqual(["month", "advanced_month", "advanced_year"]);
    } finally {
      delete process.env.PLAN_YEAR_EUR;
    }
  });
});
