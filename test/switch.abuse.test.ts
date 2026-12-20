import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import mongoose from "mongoose";
import { type Billing, createLicense } from "../src/entities/license/lib/billing";
import type { PaymentMethod } from "../src/entities/license/lib/methods";
import { type Booking, book, refundPayment, unbook } from "../src/features/billing/payments";
import { type Plan, plans, quotaOf } from "../src/entities/license/lib/plans";
import { moveLicense } from "../src/features/billing/transfer";
import { handlePolarEvent } from "../src/features/billing/card/polar.events";
import { handleUpdate } from "../src/features/telegram/telegram.bot";
import { type PaymentRecord, mongoLicenses } from "../src/infrastructure/billing/licenses";
import { GrantModel, LicenseModel, PaymentModel } from "../src/entities/license/license.model";
import type { TelegramApi } from "../src/infrastructure/telegram/telegram.client";
import { settings } from "../src/shared/infra/settings/settings";
import { testBilling } from "./helpers";

/**
 * The abuse audit of switching plans (TASK-11.2): a switch turns money already paid into a bonus on another plan, so
 * every way to get that bonus twice, keep it after the money went back, or move it somewhere cheaper is tried here.
 * After each one, the money we keep must cover what the license may still spend (and what it spent) at least as well
 * as the leanest plan on sale does at full use (decision-9: Advanced's year in Stars, about ×1.35).
 */

// With ALLAY_TEST_MONGODB every scenario runs on MongoDB too, whose writes interleave as production's do.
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

const sold = plans("server");
// What stays with us: a Star brings STAR_USD; a card's euros less VAT (21 % inside), Polar's 6.5 % + $0.50, at $1.15.
const netOf = (p: PaymentRecord) =>
  p.method === "card" ? (((p.amount ?? 0) / 100) * 1.15) / 1.21 * (1 - 0.065) - 0.5 : p.stars * settings.get("STAR_USD");
const ratio = (plan: Plan, card: boolean) => (card ? (((plan.eur! * 1.15) / 1.21) * (1 - 0.065) - 0.5) / plan.budget : (plan.stars! * settings.get("STAR_USD")) / plan.budget);
const LEANEST = Math.min(...sold.flatMap((plan) => [...(plan.stars ? [ratio(plan, false)] : []), ...(plan.eur ? [ratio(plan, true)] : [])]));

const setup = async () => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  if (MONGODB) {
    // Each scenario starts from empty books, the charge ids of the one before included.
    await mongoose.connection.dropDatabase();
    await Promise.all([LicenseModel.syncIndexes(), GrantModel.syncIndexes(), PaymentModel.syncIndexes()]);
    billing.licenses = mongoLicenses;
  }
  const calls: string[] = [];
  const failing = { card: false, stars: false };
  const card: PaymentMethod = {
    id: "card",
    stopRenewal: async (p) => void calls.push(`card stop ${p.charge_id}`),
    end: async (p) => {
      if (failing.card) throw new Error("Polar is down");
      calls.push(`card end ${p.charge_id}`);
    },
    refund: async (p) => void calls.push(`card refund ${p.charge_id}`),
  };
  const api: TelegramApi = {
    async call<T>(method: string, params: Record<string, unknown> = {}) {
      if (failing.stars && method === "editUserStarSubscription") throw new Error("Telegram is down");
      calls.push(`${method} ${String(params.telegram_payment_charge_id ?? "")}`);
      return true as T;
    },
  };
  billing.card = card;
  billing.bot.api = api;
  const id = (await createLicense(billing, "Moonlands")).license_id;
  await billing.licenses.update(id, { telegram_user_id: 7 });
  let spent = 0;
  /** A payment of [plan]: at its price unless [paid] says what was really paid (a promo code), a first one by default. */
  const pay = (plan: string, charge: string, how: { card?: boolean; first?: boolean; paid?: number; license?: string } = {}) => {
    const p = plans().find((x) => x.id === plan)!;
    const booking: Booking = {
      method: how.card ? "card" : "stars",
      charge_id: charge,
      license: how.license ?? id,
      plan,
      stars: how.card ? 0 : (how.paid ?? p.stars!),
      ...(how.card
        ? { amount: Math.round((how.paid ?? p.eur!) * 100), currency: "EUR", subscription: `sub-${how.first === false ? charge.split("-")[0] : charge}` }
        : { telegram_user_id: 7 }),
      recurring: !!how.card || p.subscription,
      first: how.first ?? true,
      owner: true,
    };
    return book(billing, booking);
  };
  const grants = async (license = id) => billing.licenses.grants(license);
  const open = async (license = id) => (await grants(license)).filter((g) => g.starts <= now && now < g.ends);
  /** Spends [usd] the way a run does, from the first open window with money left. */
  const spend = async (usd: number) => {
    const g = (await open()).find((w) => w.budget - w.spent >= usd)!;
    await billing.licenses.charge(g.id, usd);
    spent += usd;
  };
  /** What the license may still spend, every window that hasn't ended counted in full (a cap only spreads it). */
  const left = async (license = id) => (await grants(license)).filter((g) => g.ends > now && !g.trial).reduce((sum, g) => sum + Math.max(0, g.budget - g.spent), 0);
  /** What the payments we keep bring, after VAT, fees, and Telegram's cut. */
  const money = async (license = id) => (await billing.licenses.payments({ license, limit: 1000 })).filter((p) => !p.refunded_at).reduce((sum, p) => sum + netOf(p), 0);
  /** The worst case: everything left gets spent. */
  const margin = async (license = id) => (await money(license)) / (spent + (await left(license)));
  return { billing, calls, failing, id, pay, grants, open, spend, left, money, margin, now: () => now, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
};

const bonuses = async (s: Awaited<ReturnType<typeof setup>>) => (await s.open()).filter((g) => g.bonus_from);

describe("refunds and chargebacks after a switch (TASK-11.2)", () => {
  test("a chargeback of the first payment of a chain takes the whole bonus it grew into", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    s.tick(DAY);
    await s.pay("advanced_month", "c2");
    s.tick(DAY);
    await s.pay("advanced_year", "c3");
    expect((await bonuses(s))[0]!.bonus_from!.sort()).toEqual(["c1", "c2"]);
    await unbook(s.billing, "c1");
    // Telegram took the 500 Stars back, so nothing of them may stay: the bonus held them next to the month's.
    expect(await bonuses(s)).toEqual([]);
    expect(await s.left()).toBe(96);
    expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
  });

  test("a card chain with a lost dispute on its first order: the bonus goes, the new subscription renews on", async () => {
    const s = await setup();
    await s.pay("month", "o1", { card: true });
    s.tick(3 * DAY);
    await s.pay("advanced_month", "o2", { card: true });
    s.tick(3 * DAY);
    await s.pay("year", "o3", { card: true });
    await handlePolarEvent(s.billing, { type: "dispute.updated", data: { id: "d1", status: "lost", order_id: "o1" } });
    expect(await bonuses(s)).toEqual([]);
    expect(await s.billing.licenses.get(s.id)).toMatchObject({ plan: "year", renews: true, subscription_charge_id: "o3" });
    expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
  });

  test("a refund of the middle payment or of the newest one leaves nothing nobody paid for", async () => {
    for (const refunded of ["c2", "c3"]) {
      const s = await setup();
      await s.pay("month", "c1");
      s.tick(DAY);
      await s.pay("advanced_month", "c2");
      s.tick(DAY);
      await s.pay("advanced_year", "c3");
      await refundPayment(s.billing, refunded);
      expect(await bonuses(s)).toEqual([]);
      // The newest refunded takes the switch along, and the old plans stay closed (the owner, TASK-11.1 Q1).
      expect(await s.left()).toBe(refunded === "c3" ? 0 : 96);
      if (refunded === "c2") expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
    }
  });

  test("revoking the license after a switch refunds both payments and leaves no budget", async () => {
    const { refundLicense } = await import("../src/features/billing/payments");
    const s = await setup();
    await s.pay("month", "c1");
    await s.pay("advanced_month", "o2", { card: true });
    await refundLicense(s.billing, (await s.billing.licenses.get(s.id))!);
    expect(await s.left()).toBe(0);
    expect(await s.money()).toBe(0);
  });
});

describe("getting the bonus twice (TASK-11.2)", () => {
  test("back and forth, at once or a day apart, by card and in Stars: never more than was paid", async () => {
    for (const gap of [0, DAY]) {
      const s = await setup();
      await s.pay("month", "c0");
      for (let i = 1; i <= 6; i++) {
        s.tick(gap);
        await s.spend(0.5);
        await s.pay(i % 2 ? "advanced_month" : "month", `c${i}`, { card: i % 3 === 0 });
        // One bonus at a time: each switch closes the one before and carries what's left of it.
        expect((await bonuses(s)).length).toBeLessThanOrEqual(1);
        expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
      }
    }
  });

  test("two payments for two plans at once (a card checkout and a Stars invoice): the old plan counts once", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    s.tick(DAY);
    await Promise.all([s.pay("advanced_month", "o2", { card: true }), s.pay("advanced_year", "c3")]);
    const credited = (await s.grants()).filter((g) => g.bonus_from?.includes("c1"));
    // The second switch carries the first one's bonus (and so c1) along; nothing else counts c1.
    expect(credited).toHaveLength(2);
    expect(credited.filter((g) => g.ends > s.now())).toHaveLength(1);
    // Whichever came second replaced the first: the old Stars month stops, and a card month that came first ends.
    expect(s.calls).toContain("editUserStarSubscription c1");
    if ((await s.billing.licenses.get(s.id))!.plan === "advanced_year") expect(s.calls).toContain("card end o2");
    expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
  });

  test("the same plan twice at once adds two periods one after the other, as one after another would", async () => {
    const s = await setup();
    await Promise.all([s.pay("year", "c1"), s.pay("year", "c2")]);
    // A payment's money is there at once and the period ends that much later (windowsFor): the second year ends a year after the first.
    const ends = (await s.grants()).map((g) => (g.ends.getTime() - T0.getTime()) / DAY).sort((a, b) => a - b);
    expect(ends).toEqual([365, 730]);
  });

  test("a refund that comes while a switch is booked never leaves the bonus behind, either way round", async () => {
    for (const first of ["switch", "refund"]) {
      const s = await setup();
      await s.pay("month", "c1");
      s.tick(DAY);
      const switching = () => s.pay("advanced_month", "c2");
      const refunding = () => unbook(s.billing, "c1");
      await Promise.all(first === "switch" ? [switching(), refunding()] : [refunding(), switching()]);
      expect((await s.grants()).filter((g) => g.bonus_from?.includes("c1"))).toEqual([]);
      expect(await s.left()).toBe(8);
    }
  });
});

describe("promo codes, gifts, and offers in a switch (TASK-11.2)", () => {
  test("a discounted payment brings what was paid, never the full price", async () => {
    const s = await setup();
    await s.pay("month", "c1", { paid: 250 });
    await s.pay("advanced_month", "c2");
    expect((await bonuses(s))[0]!.budget).toBeCloseTo((250 / 1200) * 8, 6);
    expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
    const t = await setup();
    await t.pay("month", "o1", { card: true, paid: 3.5 });
    await t.pay("advanced_month", "o2", { card: true });
    expect((await bonuses(t))[0]!.budget).toBeCloseTo((3.5 / 19) * 8, 6);
    expect(await t.margin()).toBeGreaterThanOrEqual(LEANEST);
    // A code that took the whole price brings nothing.
    const u = await setup();
    await u.pay("month", "o1", { card: true, paid: 0 });
    await u.pay("advanced_month", "o2", { card: true });
    expect(await bonuses(u)).toEqual([]);
    expect(await u.margin()).toBeGreaterThanOrEqual(LEANEST);
  });

  test("a gift or a budget an admin gave is no money: it brings no bonus, isn't closed, and isn't a plan to switch from", async () => {
    const s = await setup();
    await s.billing.licenses.grant(s.id, { budget: 8, starts: s.now(), ends: new Date(T0.getTime() + 30 * DAY), tier: "advanced" });
    await s.pay("month", "c1");
    expect(await bonuses(s)).toEqual([]);
    await s.pay("advanced_month", "c2");
    expect((await bonuses(s))[0]!.budget).toBeCloseTo((500 / 1200) * 8, 6);
    expect((await s.open()).filter((g) => !g.payment).map((g) => g.budget)).toEqual([8]);
  });
});

describe("cheaper plans and moving a license (TASK-11.2)", () => {
  test("a year → a week: the bonus is worth less and ends with the week; buying the week again doesn't stretch it", async () => {
    const s = await setup();
    await s.pay("year", "c1");
    s.tick(DAY);
    await s.pay("week", "c2");
    const bonus = (await bonuses(s))[0]!;
    expect(bonus.ends).toEqual(new Date(s.now().getTime() + 7 * DAY));
    // 5000 Stars at the week's 150 for $0.75 buy less than the year's $36 did.
    expect(bonus.budget).toBeLessThan(36);
    await s.pay("week", "c3");
    expect((await bonuses(s))[0]!.ends).toEqual(bonus.ends);
    expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
  });

  test("an Advanced year → a Basic month by card and back: the money behind the bonus never grows", async () => {
    const s = await setup();
    await s.pay("advanced_year", "o1", { card: true });
    s.tick(DAY);
    await s.pay("month", "o2", { card: true });
    s.tick(DAY);
    await s.pay("advanced_year", "o3", { card: true });
    const worth = (await bonuses(s))[0]!.bonus_worth!.reduce((sum, w) => sum + w.amount, 0);
    expect(worth).toBeLessThanOrEqual(190 + 7);
    expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
  });

  test("a move after a switch takes exactly what's paid, and a later chargeback still reaches the bonus", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    s.tick(DAY);
    await s.pay("advanced_month", "c2");
    const before = quotaOf(await s.grants(), s.now());
    const fresh = (await createLicense(s.billing, "Moonlands")).license_id;
    await moveLicense(s.billing, (await s.billing.licenses.get(s.id))!, (await s.billing.licenses.get(fresh))!);
    const after = quotaOf(await s.grants(fresh), s.now());
    expect(after.remaining).toBeCloseTo(before.remaining, 9);
    expect(await s.left(s.id)).toBe(0);
    await unbook(s.billing, "c1");
    expect((await s.grants(fresh)).filter((g) => g.bonus_from)).toEqual([]);
    expect(await s.margin(fresh)).toBeGreaterThanOrEqual(LEANEST);
  });
});

describe("the old subscription when its provider fails (TASK-11.2)", () => {
  test("Polar down at the switch: the license shows the subscription, its renewal goes back, and Polar's revoke clears it", async () => {
    const s = await setup();
    await s.pay("month", "o1", { card: true });
    s.tick(DAY);
    s.failing.card = true;
    await s.pay("advanced_month", "o2", { card: true });
    expect(await s.billing.licenses.get(s.id)).toMatchObject({ plan: "advanced_month", renews: true, subscription_charge_id: "o2", unended_subscription: "o1" });
    // Polar renews the old month anyway: the money goes back, and the new subscription is untouched.
    s.tick(29 * DAY);
    expect((await s.pay("month", "o1-r1", { card: true, first: false })).kind).toBe("returned");
    expect(s.calls).toContain("card refund o1-r1");
    expect((await s.billing.licenses.payment("o1-r1"))!.refunded_at).toBeDefined();
    expect(await s.billing.licenses.get(s.id)).toMatchObject({ plan: "advanced_month", subscription_charge_id: "o2", unended_subscription: "o1" });
    expect(await s.margin()).toBeGreaterThanOrEqual(LEANEST);
    // Ended in Polar's dashboard at last.
    await handlePolarEvent(s.billing, { type: "subscription.revoked", data: { id: "sub-o1" } });
    expect((await s.billing.licenses.get(s.id))!.unended_subscription).toBeUndefined();
  });

  test("Polar back by the next renewal: ending it then clears the mark", async () => {
    const s = await setup();
    await s.pay("month", "o1", { card: true });
    s.failing.card = true;
    await s.pay("advanced_month", "o2", { card: true });
    s.failing.card = false;
    s.tick(30 * DAY);
    await s.pay("month", "o1-r1", { card: true, first: false });
    expect(s.calls).toContain("card end o1-r1");
    expect((await s.billing.licenses.get(s.id))!.unended_subscription).toBeUndefined();
  });

  test("Telegram down at the switch, then the payer cancels it in Telegram: the mark goes", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    s.failing.stars = true;
    await s.pay("advanced_month", "o2", { card: true });
    await handleUpdate(s.billing, s.billing.bot.api!, { update_id: 1, subscription: { user: { id: 7 }, invoice_payload: `month:${s.id}`, state: "canceled" } });
    expect(await s.billing.licenses.get(s.id)).toMatchObject({ plan: "advanced_month", renews: true, subscription_charge_id: "o2" });
    expect((await s.billing.licenses.get(s.id))!.unended_subscription).toBeUndefined();
  });

  test("Telegram down at the switch: the Stars subscription shows too, and its renewal goes back", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    s.tick(DAY);
    s.failing.stars = true;
    await s.pay("advanced_month", "o2", { card: true });
    expect((await s.billing.licenses.get(s.id))!.unended_subscription).toBe("c1");
    // Another account's or another plan's update says nothing about it.
    await handleUpdate(s.billing, s.billing.bot.api!, { update_id: 1, subscription: { user: { id: 8 }, invoice_payload: `month:${s.id}`, state: "canceled" } });
    expect((await s.billing.licenses.get(s.id))!.unended_subscription).toBe("c1");
    s.failing.stars = false;
    s.tick(29 * DAY);
    expect((await s.pay("month", "c1-r1", { first: false })).kind).toBe("returned");
    expect(s.calls).toContain("refundStarPayment c1-r1");
    expect((await s.billing.licenses.get(s.id))!.unended_subscription).toBeUndefined();
  });
});
