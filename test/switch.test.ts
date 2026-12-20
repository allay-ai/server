import { describe, expect, test } from "bun:test";
import { accountOf } from "../src/features/billing/account";
import { type Billing, createLicense } from "../src/entities/license/lib/billing";
import type { PaymentMethod } from "../src/entities/license/lib/methods";
import { type Booking, book, refundPayment } from "../src/features/billing/payments";
import { type Plan, plans } from "../src/entities/license/lib/plans";
import { bonusFor, creditsOf } from "../src/features/billing/switch";
import type { GrantRecord, PaymentRecord } from "../src/infrastructure/billing/licenses";
import type { TelegramApi } from "../src/infrastructure/telegram/telegram.client";
import { settings } from "../src/shared/infra/settings/settings";
import { testBilling } from "./helpers";

const DAY = 86_400_000;
const T0 = new Date("2026-12-17T10:00:00Z");

/** A card provider and a Bot API that record what the rules ask of them. */
const setup = async () => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  const calls: string[] = [];
  const card: PaymentMethod = {
    id: "card",
    stopRenewal: async (p) => void calls.push(`card stop ${p.charge_id}`),
    end: async (p) => void calls.push(`card end ${p.charge_id}`),
    refund: async (p) => void calls.push(`card refund ${p.charge_id}`),
  };
  const api: TelegramApi = {
    async call<T>(method: string, params: Record<string, unknown> = {}) {
      calls.push(`${method} ${String(params.telegram_payment_charge_id ?? "")}${params.is_canceled ? " cancel" : ""}`);
      return true as T;
    },
  };
  billing.card = card;
  billing.bot.api = api;
  const made = await createLicense(billing, "Moonlands");
  await billing.licenses.update(made.license_id, { telegram_user_id: 7 });
  const id = made.license_id;
  /** A first payment of [plan]: in Stars at its price, or by card in euro cents; a month or a card plan renews. */
  const pay = (plan: string, charge: string, how: { card?: boolean; renews?: boolean; first?: boolean } = {}) => {
    const p = plans().find((x) => x.id === plan)!;
    const booking: Booking = {
      method: how.card ? "card" : "stars",
      charge_id: charge,
      license: id,
      plan,
      stars: how.card ? 0 : p.stars!,
      ...(how.card ? { amount: Math.round(p.eur! * 100), currency: "EUR", subscription: `sub-${charge}` } : { telegram_user_id: 7 }),
      recurring: how.renews ?? (how.card || p.subscription),
      first: how.first ?? true,
      owner: true,
    };
    return book(billing, booking);
  };
  const spend = async (usd: number) => {
    const open = (await billing.licenses.grants(id)).filter((g) => g.starts <= now && now < g.ends);
    await billing.licenses.charge(open[0]!.id, usd);
  };
  const license = async () => (await billing.licenses.get(id))!;
  const open = async () => (await billing.licenses.grants(id)).filter((g) => g.starts <= now && now < g.ends);
  return { billing, calls, id, pay, spend, license, open, now: () => now, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
};

describe("switching plans (TASK-10.5, decision-10)", () => {
  test("card month → Advanced by card: the new month starts today, the bonus is €7 × 1/3 at €19, the old subscription ends now", async () => {
    const s = await setup();
    await s.pay("month", "o1", { card: true });
    s.tick(10 * DAY);
    await s.spend(2);
    expect((await s.pay("advanced_month", "o2", { card: true })).kind).toBe("booked");
    expect(s.calls).toEqual(["card end o1"]);
    expect(await s.license()).toMatchObject({ plan: "advanced_month", renews: true, subscription_charge_id: "o2" });
    const open = await s.open();
    expect(open.map((g) => [g.payment, g.budget, g.tier, g.ends])).toEqual([
      ["o2", 8, "advanced", new Date(s.now().getTime() + 30 * DAY)],
      ["o2", expect.closeTo(((7 / 3) * 8) / 19, 6), "advanced", new Date(s.now().getTime() + 30 * DAY)],
    ]);
    // The old month is closed: nothing of it runs on, and nothing renews it.
    expect((await s.billing.licenses.grants(s.id)).find((g) => g.payment === "o1")!.ends).toEqual(s.now());
    const account = await accountOf(s.billing, await s.license());
    expect(account.bonus_percent).toBe(12);
    expect(account.status.quota.used_percent).toBe(0);
  });

  test("Stars month → a card year: Stars stop renewing, and the card year renews instead", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    s.tick(5 * DAY);
    await s.pay("year", "o2", { card: true });
    expect(s.calls).toEqual(["editUserStarSubscription c1 cancel"]);
    expect(await s.license()).toMatchObject({ plan: "year", renews: true, subscription_charge_id: "o2" });
    // 25/30 of 500 Stars at the year's 5000 Stars for $36.
    const bonus = (await s.open()).find((g) => g.bonus_from)!;
    expect(bonus).toMatchObject({ budget: expect.closeTo((((500 * 25) / 30) / 5000) * 36, 6), bonus_from: ["c1"] });
    expect(bonus.cap).toBeUndefined();
    expect(bonus.ends).toEqual(new Date(s.now().getTime() + 365 * DAY));
  });

  test("a card subscription → a year in Stars, bought once: the card ends, and nothing renews", async () => {
    const s = await setup();
    await s.pay("month", "o1", { card: true });
    s.tick(DAY);
    await s.pay("advanced_year", "c2");
    expect(s.calls).toEqual(["card end o1"]);
    expect(await s.license()).toMatchObject({ plan: "advanced_year", renews: false });
  });

  test("the same plan again adds to it, as always, and a renewal never switches", async () => {
    const s = await setup();
    await s.pay("year", "c1");
    s.tick(DAY);
    await s.pay("year", "c2");
    expect((await s.open()).map((g) => g.payment)).toEqual(["c1", "c2"]);
    expect(s.calls).toEqual([]);
    const t = await setup();
    await t.pay("month", "o1", { card: true });
    t.tick(30 * DAY);
    await t.pay("month", "o2", { card: true, first: false });
    expect(t.calls).toEqual([]);
    expect((await t.billing.licenses.grants(t.id)).some((g) => g.bonus_from)).toBe(false);
  });

  test("a trial or a window an admin gave is no plan to switch from, and stays", async () => {
    const s = await setup();
    await s.billing.licenses.grant(s.id, { budget: 0.1, starts: s.now(), ends: new Date(T0.getTime() + 7 * DAY), trial: true });
    await s.billing.licenses.grant(s.id, { budget: 5, starts: s.now(), ends: new Date(T0.getTime() + 30 * DAY) });
    await s.pay("advanced_month", "c1");
    expect((await s.open()).map((g) => g.budget)).toEqual([0.1, 5, 8]);
  });

  test("delivered again, a switch counts once; one that failed halfway closes what it replaced", async () => {
    const s = await setup();
    await s.pay("month", "o1", { card: true });
    s.tick(10 * DAY);
    await s.pay("advanced_month", "c2");
    expect((await s.pay("advanced_month", "c2")).kind).toBe("again");
    expect((await s.billing.licenses.grants(s.id)).filter((g) => g.payment === "c2")).toHaveLength(2);
    // As if the backend stopped right after booking: the old window open and its subscription renewing.
    const old = (await s.billing.licenses.grants(s.id)).find((g) => g.payment === "o1")!;
    await s.billing.licenses.moveEnd(old.id, new Date(T0.getTime() + 30 * DAY));
    await s.billing.licenses.update(s.id, { renews: true, subscription_charge_id: "o1" });
    s.calls.length = 0;
    s.tick(60_000);
    expect((await s.pay("advanced_month", "c2")).kind).toBe("again");
    expect((await s.billing.licenses.grants(s.id)).find((g) => g.payment === "o1")!.ends).toEqual(new Date(T0.getTime() + 10 * DAY));
    expect(s.calls).toEqual(["card end o1"]);
  });

  test("a refund of the old payment takes its bonus along; a refund of the new one takes both", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    s.tick(DAY);
    await s.pay("advanced_month", "c2");
    await refundPayment(s.billing, "c1");
    expect((await s.open()).map((g) => g.budget)).toEqual([8]);
    const t = await setup();
    await t.pay("month", "c1");
    t.tick(DAY);
    await t.pay("advanced_month", "c2");
    await refundPayment(t.billing, "c2");
    expect(await t.open()).toEqual([]);
  });

  test("a refund of the old subscription's payment leaves the new subscription renewing", async () => {
    const s = await setup();
    await s.pay("month", "o1", { card: true });
    s.tick(DAY);
    await s.pay("advanced_month", "o2", { card: true });
    s.calls.length = 0;
    await refundPayment(s.billing, "o1");
    expect(s.calls).toEqual(["card refund o1"]);
    expect(await s.license()).toMatchObject({ plan: "advanced_month", renews: true, subscription_charge_id: "o2" });
    const t = await setup();
    await t.pay("month", "c1");
    t.tick(DAY);
    await t.pay("advanced_month", "c2");
    t.calls.length = 0;
    await refundPayment(t.billing, "c1");
    expect(t.calls).toEqual(["refundStarPayment c1"]);
    expect((await t.license()).renews).toBe(true);
    // The new subscription's own refund still stops it.
    await refundPayment(t.billing, "c2");
    expect(t.calls).toEqual(["refundStarPayment c1", "refundStarPayment c2", "editUserStarSubscription c2 cancel"]);
    expect((await t.license()).renews).toBe(false);
  });

  test("a second switch carries the first one's bonus as the dollars it has left", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    await s.pay("advanced_month", "c2");
    const first = (await s.open()).find((g) => g.bonus_from)!.budget;
    expect(first).toBeCloseTo((500 / 1200) * 8, 6);
    s.tick(15 * DAY);
    await s.pay("advanced_year", "c3");
    // Half the Advanced month's time: half of 1200 Stars at the year's 10 000 for $96, plus half the old bonus.
    const bonus = (await s.open()).find((g) => g.bonus_from)!;
    expect(bonus.budget).toBeCloseTo((600 / 10_000) * 96 + first / 2, 6);
    expect(bonus.bonus_from).toEqual(["c2"]);
  });
});

/**
 * The worst case for the margin (decision-10): whatever the old plan spent and however long it ran, the money both
 * payments bring covers what both plans and the bonus may cost at least as well as the leaner of the plans involved.
 */
describe("the margin of a switch", () => {
  // What stays with us: a Star brings STAR_USD; a card's euros less VAT (21 % inside), Polar's 6.5 % + $0.50, at $1.15.
  const net = (plan: Plan, card: boolean) => (card ? ((plan.eur! * 1.15) / 1.21) * (1 - 0.065) - 0.5 : plan.stars! * settings.get("STAR_USD"));
  const ratio = (plan: Plan, card: boolean) => net(plan, card) / plan.budget;
  const sold = plans("server");
  const ways = (plan: Plan) => [...(plan.stars ? [false] : []), ...(plan.eur ? [true] : [])];

  test("never below the leanest plan on sale, nor more than 1 % under the leaner of the two, for every pair, way, time, and spend", () => {
    // The leanest return the owner settled: Advanced's year in Stars, ×1.35 at full use (decision-9).
    const leanest = Math.min(...sold.flatMap((plan) => ways(plan).map((card) => ratio(plan, card))));
    expect(leanest).toBeGreaterThan(1.3);
    let checked = 0;
    for (const from of sold)
      for (const to of sold)
        for (const oldCard of ways(from))
          for (const newCard of ways(to)) {
            if (from.id === to.id) continue;
            for (const t of [0, 0.1, 0.33, 0.5, 0.9, 0.999])
              for (const s of [0, 0.1, 0.5, 0.9, 1]) {
                const now = new Date(T0.getTime() + t * from.days * DAY);
                const window: GrantRecord = { id: "g", license: "l", payment: "p", budget: from.budget, spent: from.budget * s, starts: T0, ends: new Date(T0.getTime() + from.days * DAY) };
                const payment: PaymentRecord = oldCard
                  ? { charge_id: "p", license: "l", plan: from.id, method: "card", stars: 0, amount: Math.round(from.eur! * 100), currency: "EUR", at: T0, recurring: true }
                  : { charge_id: "p", license: "l", plan: from.id, stars: from.stars!, at: T0, recurring: false };
                const bonus = bonusFor(to, creditsOf([window], new Map([["p", payment]]), now));
                const cost = from.budget * s + to.budget + bonus;
                const money = net(from, oldCard) + net(to, newCard);
                // The bonus is priced in the old payment's currency, so the new plan's return in that way counts too.
                const floor = Math.min(ratio(from, oldCard), ratio(to, newCard), ...(to.stars && !oldCard ? [ratio(to, false)] : []), ...(to.eur && oldCard ? [ratio(to, true)] : []));
                expect(money / cost).toBeGreaterThanOrEqual(leanest - 1e-9);
                // A card's fixed fee is paid once more for the new plan, while the credit counts the old price in full.
                expect(money / cost).toBeGreaterThanOrEqual(floor * 0.99);
                checked++;
              }
          }
    expect(checked).toBeGreaterThan(500);
  });
});
