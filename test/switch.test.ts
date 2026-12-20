import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { accountOf, limitOf } from "../src/features/billing/account";
import { type Billing, createLicense } from "../src/entities/license/lib/billing";
import type { PaymentMethod } from "../src/entities/license/lib/methods";
import { type Booking, book, record, refundPayment } from "../src/features/billing/payments";
import { type Plan, plans, quotaOf } from "../src/entities/license/lib/plans";
import { offerPlan } from "../src/features/billing/offers";
import type { PolarApi } from "../src/infrastructure/polar/polar.client";
import { EMPTY_CONFIG, loadConfig } from "../src/shared/infra/settings/config";
import { bonusFor, creditsOf } from "../src/features/billing/switch";
import type { GrantRecord, PaymentRecord } from "../src/infrastructure/billing/licenses";
import type { OfferRecord } from "../src/infrastructure/billing/commerce";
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

  test("a second switch prices the first one's bonus by the money behind it, as one switch would (TASK-11.1)", async () => {
    const s = await setup();
    await s.pay("month", "c1");
    await s.pay("advanced_month", "c2");
    const first = (await s.open()).find((g) => g.bonus_from)!;
    expect(first.budget).toBeCloseTo((500 / 1200) * 8, 6);
    expect(first.bonus_worth).toEqual([{ currency: "XTR", amount: 500, usd: expect.closeTo((500 / 1200) * 8, 6) }]);
    s.tick(15 * DAY);
    await s.pay("advanced_year", "c3");
    // Half the Advanced month's time: half of its 1200 Stars and half of the 500 behind the bonus, at the year's 10 000 for $96.
    const bonus = (await s.open()).find((g) => g.bonus_from)!;
    expect(bonus.budget).toBeCloseTo(((600 + 250) / 10_000) * 96, 6);
    // Its sources reach back to c1 (TASK-11.2), so a chargeback of the first payment still closes it.
    expect(bonus.bonus_from).toEqual(["c2", "c1"]);
    expect(bonus.bonus_worth).toEqual([{ currency: "XTR", amount: 850, usd: expect.closeTo(((600 + 250) / 10_000) * 96, 6) }]);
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

/**
 * The audit of TASK-11.1: every switch between plans on sale, each way of paying, against the owner's rule worked out
 * here on its own. The new plan is paid in full and starts today; what the old one paid × min(the share of its time
 * left, the share of its budget left), at the new plan's price in the old payment's currency, becomes a window on the
 * new plan's tier until its end; the old windows close and the old subscription ends.
 */
describe("the switch audit (TASK-11.1)", () => {
  const ENV = { SOLO_PLANS: "1" };
  beforeAll(() => Object.assign(process.env, ENV));
  afterAll(() => {
    for (const key of Object.keys(ENV)) delete process.env[key];
  });
  afterEach(() => settings.useConfig(EMPTY_CONFIG));

  type Way = "stars" | "card";
  const ways = (plan: Plan): Way[] => [...(plan.stars ? ["stars" as const] : []), ...(plan.eur ? ["card" as const] : [])];

  /** A license of [kind] that sells in Stars and by card, and pays plans as their way would. */
  const audit = async (kind: "server" | "solo" = "server") => {
    let now = T0;
    const billing: Billing = testBilling({ enabled: true, now: () => now });
    const calls: string[] = [];
    billing.card = {
      id: "card",
      stopRenewal: async (p) => void calls.push(`card stop ${p.charge_id}`),
      end: async (p) => void calls.push(`card end ${p.charge_id}`),
      refund: async (p) => void calls.push(`card refund ${p.charge_id}`),
    };
    billing.bot.api = {
      async call<T>(method: string, params: Record<string, unknown> = {}) {
        calls.push(`${method} ${String(params.telegram_payment_charge_id ?? "")}${params.is_canceled ? " cancel" : ""}`);
        return true as T;
      },
    };
    billing.polar = { call: async <T>() => ({}) as T } as PolarApi;
    const made = await createLicense(billing, "Moonlands", kind);
    const id = made.license_id;
    await billing.licenses.update(id, { telegram_user_id: 7 });
    const pay = (plan: Plan, charge: string, way: Way, how: { first?: boolean; subscription?: string; currency?: string } = {}) =>
      book(billing, {
        method: way,
        charge_id: charge,
        license: id,
        plan: plan.id,
        stars: way === "card" ? 0 : plan.stars!,
        ...(way === "card" ? { amount: Math.round(plan.eur! * 100), currency: how.currency ?? "EUR", subscription: how.subscription ?? `sub-${charge}` } : { telegram_user_id: 7 }),
        // A card sells every plan as a subscription; Stars renew a 30-day plan only.
        recurring: way === "card" ? (plan.cardRenews ?? true) : plan.subscription,
        first: how.first ?? true,
        owner: true,
      });
    const spend = async (charge: string, usd: number) => {
      for (const g of (await billing.licenses.grants(id)).filter((g) => g.payment === charge && g.starts <= now && now < g.ends)) await billing.licenses.charge(g.id, Math.min(usd, g.budget));
    };
    const license = async () => (await billing.licenses.get(id))!;
    const grants = () => billing.licenses.grants(id);
    return { billing, calls, id, pay, spend, license, grants, now: () => now, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
  };

  type Audit = Awaited<ReturnType<typeof audit>>;

  /** The rule, apart from the code: the bonus in dollars of [to] for [from] paid [way], [t] of its time gone, [s] of its budget spent. */
  const ruled = (from: Plan, to: Plan, way: Way, t: number, s: number) => {
    const share = Math.max(0, Math.min(1 - t, 1 - s));
    const paid = way === "card" ? from.eur! : from.stars!;
    const price = way === "card" ? to.eur : to.stars;
    return price ? ((paid * share) / price) * to.budget : share * from.budget;
  };

  /** Pays [from], lets [t] of its time and [s] of its budget go, reads the quote, pays [to], and checks both against the rule. */
  const check = async (kind: "server" | "solo", from: Plan, to: Plan, oldWay: Way, newWay: Way, t: number, s: number, prepare?: (a: Audit) => Promise<void>) => {
    const a = await audit(kind);
    await prepare?.(a);
    await a.pay(from, "o", oldWay);
    a.tick(Math.round(t * from.days * DAY));
    if (s > 0) await a.spend("o", s * from.budget);
    const expected = ruled(from, to, oldWay, t, s);
    const label = `${from.id} (${oldWay}) → ${to.id} (${newWay}) at ${t}, spent ${s}`;
    // The quote before paying names the same bonus, as a share of the new plan's limit.
    const quote = (await accountOf(a.billing, await a.license())).plans.find((p) => p.id === to.id);
    expect(quote, label).toBeDefined();
    if (expected > 1e-9) expect(quote!.switch?.bonus_percent, label).toBe(Math.round((expected / limitOf(to)) * 100));
    else expect(quote!.switch, label).toBeUndefined();
    const subscribed = oldWay === "card" ? (from.cardRenews ?? true) : from.subscription;
    a.calls.length = 0;
    expect((await a.pay(to, "n", newWay)).kind, label).toBe("booked");
    const at = a.now();
    const all = await a.grants();
    // The new plan from today, in full, on its tier.
    const main = all.filter((g) => g.payment === "n" && !g.bonus_from);
    expect(main.map((g) => [g.budget, g.cap, g.tier, g.starts, g.ends]), label).toEqual([
      [to.budget, to.cap, to.tier === "basic" ? undefined : to.tier, at, new Date(at.getTime() + to.days * DAY)],
    ]);
    const bonus = all.filter((g) => g.bonus_from);
    if (expected > 1e-9) {
      expect(bonus, label).toHaveLength(1);
      expect(bonus[0]!.budget, label).toBeCloseTo(expected, 6);
      expect([bonus[0]!.tier, bonus[0]!.cap, bonus[0]!.starts, bonus[0]!.ends, bonus[0]!.bonus_from], label).toEqual([
        to.tier === "basic" ? undefined : to.tier,
        undefined,
        at,
        new Date(at.getTime() + to.days * DAY),
        ["o"],
      ]);
      // After paying, the cabinet shows the same share it quoted.
      expect((await accountOf(a.billing, await a.license())).bonus_percent, label).toBe(quote!.switch!.bonus_percent);
    } else expect(bonus, label).toEqual([]);
    // The old windows close now, and the old subscription ends: a card at once, Stars stop renewing.
    expect(all.filter((g) => g.payment === "o").every((g) => g.ends <= at), label).toBe(true);
    if (subscribed) expect(a.calls, label).toContain(oldWay === "card" ? "card end o" : "editUserStarSubscription o cancel");
    else expect(a.calls, label).toEqual([]);
    expect(await a.license(), label).toMatchObject({ plan: to.id });
  };

  const MOMENTS: Array<[number, number]> = [
    [0, 0],
    [0.25, 0.5],
    [0.6, 0.1],
    [0.1, 1],
  ];

  test("every switch between the plans on sale, server and Solo, every way of paying, matches the rule and its quote", async () => {
    let checked = 0;
    for (const kind of ["server", "solo"] as const)
      for (const from of plans(kind))
        for (const to of plans(kind)) {
          if (from.id === to.id) continue;
          for (const oldWay of ways(from))
            for (const newWay of ways(to))
              for (const [t, s] of MOMENTS) {
                await check(kind, from, to, oldWay, newWay, t, s);
                checked++;
              }
        }
    expect(checked).toBeGreaterThan(300);
  });

  test("a personal offer, one past its date, and a plan of your own from allay.toml switch by the same rule, both ways", async () => {
    settings.useConfig(loadConfig({ ALLAY_CONFIG_TOML: '[plans.pro_quarter]\ndays = 90\nbudget = 40\ncap = 15\ntier = "advanced"\nrenews = true\nstars = { price = 6000 }\n' }));
    const sold = (id: string) => plans("server").find((p) => p.id === id)!;
    const [pro, month, year] = [sold("pro_quarter"), sold("month"), sold("advanced_year")];
    const offer = (license: string, patch: Partial<OfferRecord> = {}): OfferRecord => ({ id: "abcdefgh12", license, kind: "server", tier: "advanced", days: 30, budget: 20, renews: true, stars: 2500, eur: 40, created_at: T0, created_by: "owner", ...patch });
    const offered = offerPlan(offer("any"), T0);
    const withOffer = (patch: Partial<OfferRecord> = {}) => async (a: Audit) => void (await a.billing.commerce.createOffer(offer(a.id, patch)));
    for (const [from, to, prepare] of [
      [pro, month, undefined],
      [month, pro, undefined],
      [pro, year, undefined],
      [month, offered, withOffer()],
      [offered, year, withOffer()],
      // Withdrawn by its date while it runs: the cabinet still knows the plan, and quotes a switch from it.
      [offered, month, withOffer({ expires_at: new Date(T0.getTime() + DAY) })],
    ] as const)
      for (const [t, s] of MOMENTS.slice(1)) for (const oldWay of ways(from)) for (const newWay of ways(to)) await check("server", from, to, oldWay, newWay, t, s, prepare);
  });

  test("a downgrade is a purchase of the cheaper plan: the rule's bonus, none from a spent plan, and no way without paying", async () => {
    const a = await audit();
    const [advanced, month] = ["advanced_month", "month"].map((id) => plans().find((p) => p.id === id)!);
    await a.pay(advanced!, "o", "card");
    a.tick(5 * DAY);
    await a.spend("o", 8);
    expect((await accountOf(a.billing, await a.license())).plans.find((p) => p.id === "month")!.switch).toBeUndefined();
    // Polar's dashboard moving the subscription to another product books the money and changes no plan.
    await record(a.billing, { method: "card", charge_id: "u", license: a.id, plan: "month", stars: 0, amount: 0, currency: "EUR", subscription: "sub-o", recurring: true, first: false, owner: true });
    expect(await a.license()).toMatchObject({ plan: "advanced_month" });
    await a.pay(month!, "n", "card");
    const open = (await a.grants()).filter((g) => g.starts <= a.now() && a.now() < g.ends);
    expect(open.map((g) => [g.payment, g.budget, g.tier])).toEqual([["n", 3, undefined]]);
    expect(await a.license()).toMatchObject({ plan: "month", renews: true, subscription_charge_id: "n" });
    expect(a.calls).toEqual(["card end o"]);
    // The limit is the cheaper plan's now: a third of what the Advanced month gave.
    expect(quotaOf(await a.grants(), a.now())).toMatchObject({ remaining: 3, usedPercent: 0 });
  });

  test("a card paid in another currency than the plans' euros credits the dollars left, never its amount as dollars", async () => {
    const a = await audit();
    const [month, advanced] = ["month", "advanced_month"].map((id) => plans().find((p) => p.id === id)!);
    await a.pay(month!, "o", "card", { currency: "USD" });
    a.tick(15 * DAY);
    await a.pay(advanced!, "n", "card");
    expect((await a.grants()).find((g) => g.bonus_from)!.budget).toBeCloseTo(1.5, 6);
  });

  test("a year from before 7.0, twelve windows of one payment, credits what's left of the whole year, and its closed windows never open", async () => {
    for (const way of ["stars", "card"] as const) {
      const a = await audit();
      const paid = way === "card" ? { method: "card" as const, stars: 0, amount: 7000, currency: "EUR", subscription: "sub-y" } : { stars: 5000, telegram_user_id: 7 };
      await a.billing.licenses.pay(
        { charge_id: "y", license: a.id, plan: "year", ...paid, at: T0, recurring: way === "card" },
        Array.from({ length: 12 }, (_, i) => ({ budget: 6, starts: new Date(T0.getTime() + i * 30 * DAY), ends: new Date(T0.getTime() + (i + 1) * 30 * DAY) })),
      );
      await a.billing.licenses.update(a.id, { plan: "year" });
      a.tick(40 * DAY);
      await a.spend("y", 3);
      // Ten windows to come and the second's half of its money (less than two thirds of its time): 10.5 of 12.
      const advanced = plans().find((p) => p.id === "advanced_month")!;
      const expected = way === "card" ? ((70 * 10.5) / 12 / 19) * 8 : ((5000 * 10.5) / 12 / 1200) * 8;
      const quote = (await accountOf(a.billing, await a.license())).plans.find((p) => p.id === "advanced_month")!.switch!;
      expect(quote.bonus_percent).toBe(Math.round((expected / 8) * 100));
      await a.pay(advanced, "n", "stars");
      expect((await a.grants()).find((g) => g.bonus_from)!.budget).toBeCloseTo(expected, 6);
      for (const g of (await a.grants()).filter((g) => g.payment === "n")) await a.billing.licenses.charge(g.id, g.budget);
      // Spent out, the limit comes back with a new payment only, never on a day a closed window would have started.
      expect(quotaOf(await a.grants(), a.now()).resetsAt).toBeNull();
    }
  });

  test("delivered again after the backend stopped halfway, a switch ends the old subscription and gives the license its plan", async () => {
    for (const renewed of [false, true]) {
      const a = await audit();
      const [month, advanced] = ["month", "advanced_month"].map((id) => plans().find((p) => p.id === id)!);
      await a.pay(month!, "o1", "card", { subscription: "sub-o" });
      if (renewed) {
        a.tick(29 * DAY);
        await a.pay(month!, "o2", "card", { subscription: "sub-o", first: false });
      }
      a.tick(5 * DAY);
      // As if the backend stopped right after the books took the payment and its windows.
      const live = renewed ? "o2" : "o1";
      await a.billing.licenses.pay(
        { charge_id: "n", license: a.id, plan: "advanced_month", method: "card", stars: 0, amount: 1900, currency: "EUR", subscription: "sub-n", at: a.now(), recurring: true, switched_from: [live], ended_subscription: "o1" },
        [{ budget: 8, starts: a.now(), ends: new Date(a.now().getTime() + 30 * DAY), tier: "advanced" }],
      );
      const at = a.now();
      a.tick(60_000);
      a.calls.length = 0;
      expect((await a.pay(advanced!, "n", "card", { subscription: "sub-n" })).kind).toBe("again");
      expect(a.calls).toEqual(["card end o1"]);
      expect(await a.license()).toMatchObject({ plan: "advanced_month", renews: true, subscription_charge_id: "n", last_payment_at: at });
      expect((await a.grants()).filter((g) => g.payment === live).every((g) => g.ends <= at)).toBe(true);
      // A third delivery changes nothing more.
      a.calls.length = 0;
      expect((await a.pay(advanced!, "n", "card", { subscription: "sub-n" })).kind).toBe("again");
      expect(a.calls).toEqual([]);
    }
  });

  test("a renewal of the subscription a switch ended goes back and changes nothing; the new one's renewals still count", async () => {
    // By card: Polar charged the old subscription before its revoke reached it.
    const c = await audit();
    const [month, advanced] = ["month", "advanced_month"].map((id) => plans().find((p) => p.id === id)!);
    await c.pay(month!, "o1", "card", { subscription: "sub-o" });
    c.tick(10 * DAY);
    await c.pay(advanced!, "n1", "card", { subscription: "sub-n" });
    c.tick(20 * DAY);
    c.calls.length = 0;
    expect((await c.pay(month!, "o2", "card", { subscription: "sub-o", first: false })).kind).toBe("returned");
    expect(c.calls).toEqual(["card end o2", "card refund o2"]);
    expect(await c.license()).toMatchObject({ plan: "advanced_month", renews: true, subscription_charge_id: "n1" });
    expect((await c.grants()).some((g) => g.payment === "o2")).toBe(false);
    expect((await c.billing.licenses.payment("o2"))!.refunded_at).toEqual(c.now());
    expect((await c.pay(month!, "o2", "card", { subscription: "sub-o", first: false })).kind).toBe("again");
    c.tick(10 * DAY);
    expect((await c.pay(advanced!, "n2", "card", { subscription: "sub-n", first: false })).kind).toBe("booked");
    // In Stars: Telegram's renewal names the plan and the payer only.
    const s = await audit();
    await s.pay(month!, "c1", "stars");
    s.tick(10 * DAY);
    await s.pay(advanced!, "c2", "stars");
    s.calls.length = 0;
    expect((await s.pay(month!, "c3", "stars", { first: false })).kind).toBe("returned");
    expect(s.calls).toEqual(["editUserStarSubscription c3 cancel", "refundStarPayment c3"]);
    expect(await s.license()).toMatchObject({ plan: "advanced_month", renews: true, subscription_charge_id: "c2" });
    s.tick(25 * DAY);
    expect((await s.pay(advanced!, "c4", "stars", { first: false })).kind).toBe("booked");
    // Back on the month in Stars later: that new subscription's renewals are its own, not the ended one's.
    await s.pay(month!, "c5", "stars");
    s.tick(30 * DAY);
    expect((await s.pay(month!, "c6", "stars", { first: false })).kind).toBe("booked");
    expect(await s.license()).toMatchObject({ plan: "month", subscription_charge_id: "c5" });
  });

  test("the quote before paying is the bonus at that moment; paid later, the bonus is what the time between took off", async () => {
    const a = await audit();
    const [month, advanced] = ["month", "advanced_month"].map((id) => plans().find((p) => p.id === id)!);
    await a.pay(month!, "o", "stars");
    a.tick(10 * DAY);
    const quoted = (await accountOf(a.billing, await a.license())).plans.find((p) => p.id === "advanced_month")!.switch!;
    expect(quoted).toEqual({ bonus_percent: Math.round(((((500 * 2) / 3 / 1200) * 8) / 8) * 100), limit_percent: Math.round(((8 + ((500 * 2) / 3 / 1200) * 8) / 3) * 100) });
    a.tick(DAY);
    await a.pay(advanced!, "n", "stars");
    const bonus = (await a.grants()).find((g) => g.bonus_from)!.budget;
    expect(bonus).toBeCloseTo(((500 * 19) / 30 / 1200) * 8, 6);
    expect(Math.round((bonus / 8) * 100)).toBeLessThanOrEqual(quoted.bonus_percent);
  });

  test("a year's 30-day cap next to a bonus: the limit shows the bonus as room once the cap is used", async () => {
    const a = await audit();
    const [month, year] = ["advanced_month", "advanced_year"].map((id) => plans().find((p) => p.id === id)!);
    await a.pay(month!, "o", "stars");
    const quote = (await accountOf(a.billing, await a.license())).plans.find((p) => p.id === "advanced_year")!.switch!;
    await a.pay(year!, "n", "stars");
    const bonus = (await a.grants()).find((g) => g.bonus_from)!;
    const capped = (await a.grants()).find((g) => g.payment === "n" && g.cap)!;
    await a.billing.licenses.charge(capped.id, 16, 0);
    const quota = quotaOf(await a.grants(), a.now());
    expect(quota.remaining).toBeCloseTo(bonus.budget, 6);
    // The quote promised a limit of 16 + the bonus against the old 8; the cap's 16 are what's used of it.
    expect(quote.limit_percent).toBe(Math.round(((16 + bonus.budget) / 8) * 100));
    expect(quota.usedPercent).toBe(Math.round((16 / (16 + bonus.budget)) * 100));
    await a.billing.licenses.charge(bonus.id, bonus.budget);
    expect(quotaOf(await a.grants(), a.now()).usedPercent).toBe(100);
  });

  test("no switch is quoted for a plan this license can't pay for here", async () => {
    const a = await audit();
    await a.pay(plans().find((p) => p.id === "month")!, "o", "stars");
    a.billing.polar = undefined;
    a.billing.bot.username = undefined;
    const account = await accountOf(a.billing, await a.license());
    expect(account.plans.every((p) => p.stars === null && p.eur === null && !p.switch)).toBe(true);
  });
});
