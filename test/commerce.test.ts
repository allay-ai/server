import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AllayDeps } from "../src/agent/allay";
import { type Billing, createLicense } from "../src/features/billing/billing";
import type { PolarApi } from "../src/features/billing/card/polar.client";
import { polarMethod } from "../src/features/billing/card/polar.method";
import { createCheckout } from "../src/features/billing/card/checkout";
import { handlePay } from "../src/features/billing/pay.controller";
import { offerPlan, offersFor, resolvePlan } from "../src/features/billing/offers";
import { allocate, planOf, windowsFor } from "../src/features/billing/plans";
import { checkPromo, codeOf, countUse, eurWith, newCodes, redeemGift, starsWith } from "../src/features/billing/promos";
import { modelsOf, runningTier, tierOf, tiers } from "../src/features/billing/tiers";
import { handleUpdate } from "../src/features/telegram/telegram.bot";
import type { TelegramApi } from "../src/features/telegram/telegram.client";
import type { OfferRecord, PromoRecord } from "../src/infrastructure/billing/commerce";
import type { GrantRecord } from "../src/infrastructure/billing/licenses";
import { memoryServers } from "../src/infrastructure/servers/servers";
import { EMPTY_CONFIG, loadConfig } from "../src/features/settings/config";
import { settings } from "../src/features/settings/settings";
import { testBilling } from "./helpers";

const DAY = 86_400_000;
const T0 = new Date("2026-12-17T10:00:00Z");
const ENV = { POLAR_PRODUCT_MONTH: "11111111-1111-4111-8111-111111111111", POLAR_ORGANIZATION: "allay-sandbox", POLAR_SANDBOX: "1" };
beforeAll(() => Object.assign(process.env, ENV));
afterAll(() => {
  for (const key of Object.keys(ENV)) delete process.env[key];
  settings.useConfig(EMPTY_CONFIG);
});

const toml = (text: string) => loadConfig({ ALLAY_CONFIG_TOML: text });

/** Polar's sandbox API: checkouts, products, and discounts it makes, numbered; no network. */
const fakePolar = () => {
  const calls: Array<{ method: string; path: string; body?: any }> = [];
  let n = 0;
  const api: PolarApi = {
    async call<T>(method: string, path: string, body?: unknown) {
      calls.push({ method, path, ...(body === undefined ? {} : { body }) });
      if (method === "POST" && path === "/v1/checkouts/") return { id: `chk_${++n}`, url: `https://sandbox.polar.sh/checkout/chk_${n}` } as T;
      if (method === "POST" && path === "/v1/products/") return { id: `prod_${++n}` } as T;
      if (method === "POST" && path === "/v1/discounts/") return { id: `disc_${++n}` } as T;
      return {} as T;
    },
  };
  return { api, calls, made: (path: string) => calls.filter((c) => c.method === "POST" && c.path === path) };
};

const fakeTelegram = () => {
  const calls: Array<{ method: string; params: any }> = [];
  const api: TelegramApi = {
    async call<T>(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === "createInvoiceLink") return `https://t.me/$invoice-${calls.length}` as T;
      return true as T;
    },
  };
  return { api, calls, last: (method: string) => calls.filter((c) => c.method === method).at(-1)?.params };
};

const promo = (patch: Partial<PromoRecord> = {}): PromoRecord => ({
  code: "WINTER",
  kind: "percent",
  percent: 20,
  plans: [],
  renewals: false,
  per_license: 1,
  uses: 0,
  created_at: T0,
  created_by: "owner",
  ...patch,
});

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
  const polar = fakePolar();
  billing.polar = polar.api;
  billing.card = polarMethod(polar.api);
  const telegram = fakeTelegram();
  billing.bot.api = telegram.api;
  billing.bot.secret = "s3cret";
  billing.bot.username = "allay_test_bot";
  const deps = { billing, servers: memoryServers() } as unknown as AllayDeps;
  const made = await createLicense(billing, "Moonlands", "server");
  const pay = async (code: string, action = "", body?: unknown, query = "") => {
    const req = new Request(`http://localhost/api/v2/pay/${code}${action ? `/${action}` : ""}${query}`, {
      method: action ? "POST" : "GET",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = await handlePay(deps)(Object.assign(req, { params: { claim: code } }));
    return { status: response.status, body: (await response.json()) as any };
  };
  const from = { id: 7, language_code: "en" };
  const say = (text: string) => handleUpdate(billing, telegram.api, { update_id: 1, message: { message_id: 1, from, chat: { id: 7, type: "private" }, text } } as any);
  const press = (data: string) => handleUpdate(billing, telegram.api, { update_id: 2, callback_query: { id: "cb", from, message: { chat: { id: 7 } }, data } } as any);
  const preCheckout = (payload: string, amount: number) =>
    handleUpdate(billing, telegram.api, { update_id: 3, pre_checkout_query: { id: "pc", from, currency: "XTR", total_amount: amount, invoice_payload: payload } } as any);
  const paid = (payload: string, amount: number, charge: string, extra: object = {}) =>
    handleUpdate(billing, telegram.api, {
      update_id: 4,
      message: { message_id: 2, from, chat: { id: 7, type: "private" }, successful_payment: { currency: "XTR", total_amount: amount, invoice_payload: payload, telegram_payment_charge_id: charge, ...extra } },
    } as any);
  return { billing, polar, telegram, deps, made, pay, say, press, preCheckout, paid, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
};

describe("tiers (since 6.37)", () => {
  test("Basic and Advanced are built in, a tier of your own comes from allay.toml, and a plan names its tier", () => {
    settings.useConfig(EMPTY_CONFIG);
    expect(tiers().map((t) => [t.id, t.rank])).toEqual([["basic", 0], ["advanced", 10]]);
    expect(tierOf("advanced")).toMatchObject({ model: "~anthropic/claude-sonnet-latest" });
    expect(tierOf("nonsense").id).toBe("basic");
    expect(planOf("advanced_month")).toMatchObject({ tier: "advanced", stars: 1200, eur: 19, budget: 8, subscription: true });
    expect(planOf("advanced_year")).toMatchObject({ tier: "advanced", stars: 10000, eur: 190, budget: 96, cap: 16 });
    expect(planOf("solo_advanced_month")).toMatchObject({ tier: "advanced", stars: 400, eur: 7, budget: 2.7 });
    expect(planOf("month")!.tier).toBe("basic");

    settings.useConfig(toml(`
[tiers.advanced]
model = "~anthropic/claude-opus-latest"
reasoning = "high"
[tiers.max]
model = "openai/gpt-6"
search_model = "perplexity/sonar-pro"
rank = 20
name = { en = "Max", ru = "Макс" }
[plans.max_month]
tier = "max"
days = 30
budget = 30
stars.price = 5000
`));
    expect(tiers().map((t) => t.id)).toEqual(["basic", "advanced", "max"]);
    expect(modelsOf(tierOf("advanced"))).toMatchObject({ id: "advanced", model: "~anthropic/claude-opus-latest", reasoning: "high" });
    expect(modelsOf(tierOf("max"))).toMatchObject({ id: "max", model: "openai/gpt-6", searchModel: "perplexity/sonar-pro" });
    expect(planOf("max_month")).toMatchObject({ tier: "max", custom: true });
    expect(windowsFor(planOf("max_month")!, T0, null)[0]).toMatchObject({ tier: "max", budget: 30 });
    settings.useConfig(EMPTY_CONFIG);
  });

  test("allay.toml can't name a tier that isn't there, nor give one without a model and rank", () => {
    expect(() => toml(`[plans.x]\ntier = "gold"\ndays = 30\nbudget = 1\nstars.price = 10\n`)).toThrow();
    expect(() => toml(`[tiers.gold]\nrank = 5\n`)).toThrow();
    expect(() => toml(`[tiers.basic]\nmodel = "x"\n`)).toThrow();
  });

  test("a question runs on the best tier with money left, and charges that tier's windows first", () => {
    const now = new Date(T0.getTime() + DAY);
    const grant = (id: string, budget: number, spent: number, tier?: string, trial = false): GrantRecord =>
      ({ id, license: "l", budget, spent, starts: T0, ends: new Date(T0.getTime() + 30 * DAY), ...(tier ? { tier } : {}), ...(trial ? { trial } : {}) }) as GrantRecord;
    // The trial runs on Basic.
    expect(runningTier([grant("t", 0.1, 0, undefined, true)], now).id).toBe("basic");
    const basic = grant("b", 3, 0);
    const advanced = grant("a", 8, 0, "advanced");
    expect(runningTier([basic, advanced], now).id).toBe("advanced");
    // Advanced used up: back to Basic.
    expect(runningTier([basic, { ...advanced, spent: 8 }], now).id).toBe("basic");
    const charged = allocate([basic, advanced], 0.5, now, "advanced");
    expect(charged).toEqual([{ grant: "a", usd: 0.5 }]);
  });
});

describe("promo codes (since 6.37)", () => {
  test("a code works within its dates, uses, and plans, once per license unless it says more", async () => {
    const { billing, made } = await setup();
    const license = { id: made.license_id };
    await billing.commerce.createPromos([promo({ plans: ["month", "year"], max_uses: 2, ends_at: new Date(T0.getTime() + 10 * DAY) })]);
    expect(await checkPromo(billing, " winter ", license)).toMatchObject({ ok: true });
    expect(await checkPromo(billing, "WIN-TER", license, planOf("month"))).toMatchObject({ ok: true });
    expect(await checkPromo(billing, "WINTER", license, planOf("week"))).toEqual({ ok: false, problem: "plan" });
    expect(await checkPromo(billing, "nope", license)).toEqual({ ok: false, problem: "unknown" });
    expect(await checkPromo(billing, "../%00", license)).toEqual({ ok: false, problem: "unknown" });

    await countUse(billing, "WINTER", license.id, "charge-1", "stars", "month");
    // A provider delivering the same payment again counts it once.
    await countUse(billing, "WINTER", license.id, "charge-1", "stars", "month");
    expect((await billing.commerce.promo("WINTER"))!.uses).toBe(1);
    expect(await checkPromo(billing, "WINTER", license)).toEqual({ ok: false, problem: "used" });
    expect(await checkPromo(billing, "WINTER", { id: "other" })).toMatchObject({ ok: true });
    await countUse(billing, "WINTER", "other", "charge-2", "card", "year");
    expect(await checkPromo(billing, "WINTER", { id: "third" })).toEqual({ ok: false, problem: "used_up" });

    await billing.commerce.createPromos([promo({ code: "LATER", starts_at: new Date(T0.getTime() + DAY) }), promo({ code: "OFF", disabled_at: T0 }), promo({ code: "OLD", ends_at: T0 })]);
    expect(await checkPromo(billing, "LATER", license)).toEqual({ ok: false, problem: "not_started" });
    expect(await checkPromo(billing, "OFF", license)).toEqual({ ok: false, problem: "disabled" });
    expect(await checkPromo(billing, "OLD", license)).toEqual({ ok: false, problem: "expired" });
    // A code that exists already adds nothing, a batch none of its codes.
    expect(await billing.commerce.createPromos([promo({ code: "FRESH" }), promo({ code: "OLD" })])).toBe(false);
    expect(await billing.commerce.promo("FRESH")).toBeNull();
  });

  test("prices: a percentage or an amount off, at least a Star, never a personal offer", () => {
    const month = planOf("month")!;
    expect(starsWith(month, promo())).toBe(400);
    expect(eurWith(month, promo())).toBe(5.6);
    expect(starsWith(month, promo({ kind: "amount", percent: undefined, stars: 1000 }))).toBe(1);
    expect(eurWith(month, promo({ kind: "amount", percent: undefined, stars: 100 }))).toBeNull();
    expect(eurWith(month, promo({ kind: "amount", percent: undefined, eur: 2 }))).toBe(5);
    expect(starsWith(month, promo({ kind: "gift", percent: undefined, gift: { days: 7, budget: 1 } }))).toBeNull();
    const personal = offerPlan(offer("l"), T0);
    expect(starsWith(personal, promo())).toBeNull();
    expect(codeOf(" ab-c d ")).toBe("ABCD");
    const codes = newCodes("NY", 50);
    expect(new Set(codes).size).toBe(50);
    for (const code of codes) expect(code).toMatch(/^NY[A-HJ-NP-Z2-9]{8}$/);
  });

  test("a gift adds its days and budget on its tier at once, and counts a use", async () => {
    const { billing, made } = await setup();
    await billing.commerce.createPromos([promo({ code: "GIFT", kind: "gift", percent: undefined, gift: { days: 14, budget: 4, tier: "advanced" }, max_uses: 1 })]);
    const license = (await billing.licenses.get(made.license_id))!;
    const done = await redeemGift(billing, "gift", license);
    expect(done).toMatchObject({ ok: true });
    const grants = await billing.licenses.grants(license.id);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ budget: 4, tier: "advanced", ends: new Date(T0.getTime() + 14 * DAY) });
    expect(runningTier(grants, T0).id).toBe("advanced");
    expect(await redeemGift(billing, "GIFT", license)).toMatchObject({ ok: false });
    expect((await billing.commerce.promo("GIFT"))!.uses).toBe(1);
  });
});

describe("personal offers and promo codes by card (since 6.37)", () => {
  test("a checkout makes Polar's product and discount once, by id, without a code the payer could change", async () => {
    const { billing, polar, made } = await setup();
    const license = (await billing.licenses.get(made.license_id))!;
    await billing.commerce.createPromos([promo({ renewals: true, max_uses: 100, ends_at: new Date(T0.getTime() + 30 * DAY) })]);
    const winter = (await billing.commerce.promo("WINTER"))!;
    await createCheckout(billing, license, "advanced_month", { promo: winter });
    const [product] = polar.made("/v1/products/");
    expect(product!.body).toMatchObject({
      name: "Allay · Advanced month",
      recurring_interval: "month",
      prices: [{ amount_type: "fixed", price_currency: "eur", price_amount: 1900, tax_behavior: "inclusive" }],
    });
    const [discount] = polar.made("/v1/discounts/");
    expect(discount!.body).toMatchObject({ name: "WINTER", type: "percentage", basis_points: 2000, duration: "forever", max_redemptions: 100 });
    expect(discount!.body.code).toBeUndefined();
    const checkout = polar.made("/v1/checkouts/").at(-1)!.body;
    expect(checkout).toMatchObject({ products: ["prod_1"], discount_id: "disc_2", allow_discount_codes: false, metadata: { license: license.id, plan: "advanced_month", promo: "WINTER" } });
    // The second checkout reuses both.
    await createCheckout(billing, license, "advanced_month", { promo: (await billing.commerce.promo("WINTER"))! });
    expect(polar.made("/v1/products/")).toHaveLength(1);
    expect(polar.made("/v1/discounts/")).toHaveLength(1);
    // A plan with its own product in the settings uses that one, and a code for one payment is Polar's once.
    await billing.commerce.createPromos([promo({ code: "FIVE", kind: "amount", percent: undefined, eur: 5 })]);
    await createCheckout(billing, license, "month", { promo: (await billing.commerce.promo("FIVE"))! });
    expect(polar.made("/v1/discounts/").at(-1)!.body).toMatchObject({ type: "fixed", amounts: { eur: 500 }, duration: "once" });
    expect(polar.made("/v1/checkouts/").at(-1)!.body.products).toEqual([ENV.POLAR_PRODUCT_MONTH]);
  });

  test("an offer sells to its own license only, by card as a one-time product when it doesn't renew", async () => {
    const { billing, polar, made } = await setup();
    const license = (await billing.licenses.get(made.license_id))!;
    const other = await createLicense(billing, "Other", "server");
    await billing.commerce.createOffer(offer(license.id, { renews: false, days: 45 }));
    expect((await offersFor(billing, license)).map((p) => p.id)).toEqual(["offer_abcdefgh12"]);
    expect(await offersFor(billing, (await billing.licenses.get(other.license_id))!)).toEqual([]);
    await expect(createCheckout(billing, (await billing.licenses.get(other.license_id))!, "offer_abcdefgh12")).rejects.toThrow("PLAN_UNAVAILABLE");
    await createCheckout(billing, license, "offer_abcdefgh12");
    const product = polar.made("/v1/products/")[0]!.body;
    expect(product.recurring_interval).toBeUndefined();
    expect(product).toMatchObject({ name: "Allay · Personal offer", prices: [{ price_amount: 4000 }] });
    // Withdrawn, it sells no more, while a payment for it still books as its plan.
    await billing.commerce.updateOffer("abcdefgh12", { withdrawn_at: T0 });
    await expect(createCheckout(billing, license, "offer_abcdefgh12")).rejects.toThrow("PLAN_UNAVAILABLE");
    expect(await resolvePlan(billing, "offer_abcdefgh12")).toMatchObject({ sale: false, tier: "advanced", budget: 20 });
  });
});

describe("the pay page with tiers, offers, and promo codes (since 6.37)", () => {
  test("shows offers first, prices plans with ?promo=, and checks out with the code", async () => {
    const { billing, polar, made, pay } = await setup();
    await billing.commerce.createOffer(offer(made.license_id));
    await billing.commerce.createPromos([promo({ plans: ["month", "advanced_month"] })]);
    const page = await pay(made.claim_code, "", undefined, "?promo=winter");
    expect(page.status).toBe(200);
    expect(page.body.plans[0]).toMatchObject({ id: "offer_abcdefgh12", tier: "advanced", offer: true, stars: 2500, eur: 40, stars_promo: null, eur_promo: null, name: { en: "Personal offer" } });
    expect(page.body.plans.find((p: any) => p.id === "month")).toMatchObject({ stars: 500, stars_promo: 400, eur: 7, eur_promo: 5.6 });
    expect(page.body.plans.find((p: any) => p.id === "year")).toMatchObject({ stars_promo: null, eur_promo: null });
    expect(page.body.promo).toMatchObject({ valid: true, code: "WINTER", kind: "percent", percent: 20 });
    expect(page.body.stars_url).toBe(`https://t.me/allay_test_bot?start=${made.claim_code}WINTER`);
    expect(page.body.status.tier).toBeNull();
    expect(page.body.tiers.map((t: any) => t.id)).toEqual(["basic", "advanced"]);
    expect(JSON.stringify(page.body)).not.toContain("uses");

    expect((await pay(made.claim_code, "", undefined, "?promo=NOPE")).body.promo).toEqual({ valid: false, code: "NOPE", problem: "unknown" });
    expect((await pay(made.claim_code, "checkout", { plan: "year", promo: "WINTER" })).body.error).toMatchObject({ code: "PROMO_INVALID", problem: "plan" });
    const done = await pay(made.claim_code, "checkout", { plan: "month", promo: "WINTER" });
    expect(done.status).toBe(200);
    expect(polar.made("/v1/checkouts/").at(-1)!.body).toMatchObject({ discount_id: expect.any(String), metadata: { promo: "WINTER" } });
    await pay(made.claim_code, "checkout", { plan: "offer_abcdefgh12" });
    expect(polar.made("/v1/checkouts/").at(-1)!.body.metadata.plan).toBe("offer_abcdefgh12");
  });

  test("redeems a gift, and tries a few codes an hour", async () => {
    const { billing, made, pay } = await setup();
    await billing.commerce.createPromos([promo({ code: "GIFT", kind: "gift", percent: undefined, gift: { days: 7, budget: 2 } })]);
    expect((await pay(made.claim_code, "redeem", { promo: "WINTER" })).body.error.code).toBe("PROMO_INVALID");
    const gift = await pay(made.claim_code, "redeem", { promo: "gift" });
    expect(gift.body).toMatchObject({ redeemed: true, status: { active: true, tier: "basic" } });
    expect((await pay(made.claim_code, "redeem", { promo: "GIFT" })).body.error).toMatchObject({ code: "PROMO_INVALID", problem: "used" });
    let limited = false;
    for (let i = 0; i < 25 && !limited; i++) limited = (await pay(made.claim_code, "", undefined, `?promo=TRY${i}`)).body.error?.code === "RATE_LIMITED";
    expect(limited).toBe(true);
  });
});

describe("the bot with tiers, offers, and promo codes (since 6.37)", () => {
  const claim = async (h: Awaited<ReturnType<typeof setup>>, suffix = "") => {
    await h.say(`/start ${h.made.claim_code}${suffix}`);
    return h.telegram.last("sendMessage");
  };

  test("lists plans by tier with the offer first, and invoices the offer for its license only", async () => {
    const h = await setup();
    await h.billing.commerce.createOffer(offer(h.made.license_id));
    const list = await claim(h);
    expect(list.text).toContain("Personal offer");
    expect(list.text).toContain("Advanced");
    expect(list.text.indexOf("Basic")).toBeLessThan(list.text.lastIndexOf("Advanced"));
    const id = h.made.license_id;
    expect(list.reply_markup.inline_keyboard[0][0].callback_data).toBe(`buy:offer_abcdefgh12:${id}`);
    await h.press(`buy:offer_abcdefgh12:${id}`);
    expect(h.telegram.last("createInvoiceLink")).toMatchObject({ payload: `offer_abcdefgh12:${id}`, prices: [{ amount: 2500 }], subscription_period: 2592000 });
    await h.preCheckout(`offer_abcdefgh12:${id}`, 2500);
    expect(h.telegram.last("answerPreCheckoutQuery").ok).toBe(true);
    // Another license can't pay for it with a forged payload.
    const other = await createLicense(h.billing, "Other", "server");
    await h.billing.licenses.update(other.license_id, { telegram_user_id: 7 });
    await h.preCheckout(`offer_abcdefgh12:${other.license_id}`, 2500);
    expect(h.telegram.last("answerPreCheckoutQuery").ok).toBe(false);
    await h.paid(`offer_abcdefgh12:${id}`, 2500, "c-offer", { is_recurring: true, is_first_recurring: true });
    const grants = await h.billing.licenses.grants(id);
    expect(grants.at(-1)).toMatchObject({ budget: 20, tier: "advanced" });
  });

  test("a code from the pay page or the button lowers the invoice, the pre-checkout checks it, and the payment counts it", async () => {
    const h = await setup();
    await h.billing.commerce.createPromos([promo({ plans: ["month"] })]);
    const id = h.made.license_id;
    const list = await claim(h, "WINTER");
    expect(list.text).toContain("WINTER");
    expect(list.reply_markup.inline_keyboard.flat().find((b: any) => b.callback_data === `buy:month:${id}`).text).toContain("400");
    await h.press(`buy:month:${id}`);
    expect(h.telegram.last("createInvoiceLink")).toMatchObject({ payload: `month:${id}:WINTER`, prices: [{ amount: 400 }] });
    // A plan the code doesn't lower keeps its price and payload.
    await h.press(`buy:year:${id}`);
    expect(h.telegram.last("createInvoiceLink")).toMatchObject({ payload: `year:${id}`, prices: [{ amount: 5000 }] });
    // The full price with the code's payload, or the low price without it, is refused.
    await h.preCheckout(`month:${id}:WINTER`, 500);
    expect(h.telegram.last("answerPreCheckoutQuery").ok).toBe(false);
    await h.preCheckout(`month:${id}`, 400);
    expect(h.telegram.last("answerPreCheckoutQuery").ok).toBe(false);
    await h.preCheckout(`month:${id}:WINTER`, 400);
    expect(h.telegram.last("answerPreCheckoutQuery").ok).toBe(true);
    await h.paid(`month:${id}:WINTER`, 400, "c-1", { is_recurring: true, is_first_recurring: true });
    expect((await h.billing.commerce.promo("WINTER"))!.uses).toBe(1);
    // A renewal at the same price doesn't count again, and books as the plan.
    h.tick(30 * DAY);
    await h.paid(`month:${id}:WINTER`, 400, "c-2", { is_recurring: true });
    expect((await h.billing.commerce.promo("WINTER"))!.uses).toBe(1);
    expect((await h.billing.licenses.payments({ license: id, limit: 10 })).map((p) => p.charge_id).sort()).toEqual(["c-1", "c-2"]);
  });

  test("“Enter a promo code” takes the next message, and /promo a gift", async () => {
    const h = await setup();
    await h.billing.commerce.createPromos([promo(), promo({ code: "GIFT", kind: "gift", percent: undefined, gift: { days: 7, budget: 2, tier: "advanced" } })]);
    const id = h.made.license_id;
    await claim(h);
    await h.press(`promo:${id}`);
    expect(h.telegram.last("sendMessage")).toMatchObject({ reply_markup: { force_reply: true } });
    await h.say("winter");
    expect(h.telegram.last("sendMessage").text).toContain("WINTER");
    await h.say("/promo nope");
    expect(h.telegram.last("sendMessage").text).toStartWith("⚠️");
    await h.say("/promo GIFT");
    expect(h.telegram.last("sendMessage").text).toContain("7");
    expect((await h.billing.licenses.grants(id)).at(-1)).toMatchObject({ budget: 2, tier: "advanced" });
  });
});
