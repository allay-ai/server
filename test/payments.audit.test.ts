import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import mongoose from "mongoose";
import { type Billing, createLicense, quotaFor } from "../src/entities/license/lib/billing";
import type { PolarApi } from "../src/infrastructure/polar/polar.client";
import { handlePolarEvent } from "../src/features/billing/card/polar.events";
import { polarMethod } from "../src/features/billing/card/polar.method";
import { redeemGift } from "../src/features/billing/promos";
import { handleUpdate } from "../src/features/telegram/telegram.bot";
import type { TelegramApi } from "../src/infrastructure/telegram/telegram.client";
import { mongoLicenses } from "../src/infrastructure/billing/licenses";
import type { PromoRecord } from "../src/infrastructure/billing/commerce";
import { GrantModel, LicenseModel, PaymentModel } from "../src/entities/license/license.model";
import { testBilling } from "./helpers";

/**
 * The audit of the payment system (TASK-11), past what the switch and top-up audits hold: promo codes and gifts under
 * requests at once, renewals of a blocked license, Stars for an offer or a plan off sale, Polar's events out of order.
 * Each case failed before its fix.
 */

const MONGODB = process.env.ALLAY_TEST_MONGODB;
if (MONGODB) {
  beforeAll(() => mongoose.connect(MONGODB));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
}

const T0 = new Date("2026-12-17T10:00:00Z");
const MONTH = "11111111-1111-4111-8111-111111111111";
const ENV: Record<string, string> = { POLAR_PRODUCT_MONTH: MONTH, POLAR_ORGANIZATION: "allay-sandbox", POLAR_SANDBOX: "1" };
beforeAll(() => Object.assign(process.env, ENV));
afterAll(() => {
  for (const key of Object.keys(ENV)) delete process.env[key];
});

const setup = async () => {
  const billing: Billing = testBilling({ enabled: true, now: () => T0 });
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
      return true as T;
    },
  };
  const polar: PolarApi = {
    async call<T>(method: string, path: string, body?: unknown) {
      calls.push(`polar ${method} ${path}`);
      return {} as T;
    },
  } as PolarApi;
  billing.bot.api = api;
  billing.polar = polar;
  billing.card = polarMethod(polar);
  const made = await createLicense(billing, "Moonlands", "server");
  return { billing, calls, telegram, id: made.license_id };
};

const promo = (patch: Partial<PromoRecord>): PromoRecord =>
  ({ code: "CODE", kind: "percent", percent: 50, plans: [], renewals: false, per_license: 1, uses: 0, created_at: T0, created_by: "owner", ...patch }) as PromoRecord;

const order = (id: string, license: string, patch: Record<string, unknown> = {}) => ({
  type: "order.paid",
  data: {
    id,
    status: "paid",
    billing_reason: "subscription_create",
    subscription_id: "sub_1",
    customer_id: "cus_1",
    product_id: MONTH,
    total_amount: 700,
    currency: "eur",
    metadata: { license, plan: "month" },
    customer: { email: "payer@example.com" },
    ...patch,
  },
});

describe("gift codes", () => {
  test("three redeems at once of a code for one use per license give one gift", async () => {
    const { billing, id } = await setup();
    await billing.commerce.createPromos([promo({ code: "GIFT", kind: "gift", gift: { days: 14, budget: 4 } })]);
    const license = (await billing.licenses.get(id))!;
    const done = await Promise.all([redeemGift(billing, "GIFT", license), redeemGift(billing, "GIFT", license), redeemGift(billing, "GIFT", license)]);
    expect(done.filter((d) => d.ok)).toHaveLength(1);
    expect(await billing.licenses.grants(id)).toHaveLength(1);
  });
});

describe("promo codes at payment", () => {
  test("two card checkouts with a code for one use per license: the second order goes back", async () => {
    const { billing, calls, id } = await setup();
    await billing.commerce.createPromos([promo({})]);
    await handlePolarEvent(billing, order("ord_1", id, { subscription_id: "sub_1", total_amount: 350, metadata: { license: id, plan: "month", promo: "CODE" } }));
    await handlePolarEvent(billing, order("ord_2", id, { subscription_id: "sub_2", total_amount: 350, metadata: { license: id, plan: "month", promo: "CODE" } }));
    expect(await billing.licenses.payment("ord_2")).toBeNull();
    expect(calls.some((c) => c.includes("ord_2") || c.includes("refund"))).toBe(true);
    expect(await billing.commerce.usedBy("CODE", id)).toBe(1);
    expect((await billing.licenses.get(id))!.subscription_charge_id).toBe("ord_1");
  });

  test("two Stars invoices with a code for one use per license: the second payment goes back", async () => {
    const { billing, calls, id } = await setup();
    await billing.commerce.createPromos([promo({})]);
    const pay = (charge: string) =>
      handleUpdate(billing, billing.bot.api!, {
        update_id: 1,
        message: { message_id: 1, chat: { id: 7, type: "private" }, from: { id: 7, is_bot: false, first_name: "A" }, date: 0, successful_payment: { currency: "XTR", total_amount: 250, invoice_payload: `month:${id}:CODE`, telegram_payment_charge_id: charge, provider_payment_charge_id: "p", is_recurring: true, is_first_recurring: true } },
      } as any);
    await pay("tg_1");
    await pay("tg_2");
    expect(await billing.licenses.payment("tg_1")).not.toBeNull();
    expect(await billing.licenses.payment("tg_2")).toBeNull();
    expect(calls).toContain("stars refund tg_2");
    expect(await billing.commerce.usedBy("CODE", id)).toBe(1);
  });

  test("a delivery again after the use failed to count counts it, and keeps the payer's email", async () => {
    const { billing, id } = await setup();
    await billing.commerce.createPromos([promo({})]);
    const use = billing.commerce.use.bind(billing.commerce);
    let broken = true;
    billing.commerce.use = async (...args: Parameters<typeof use>) => {
      if (broken) throw new Error("MongoDB went away");
      return use(...args);
    };
    const paid = order("ord_1", id, { total_amount: 350, metadata: { license: id, plan: "month", promo: "CODE" } });
    await expect(handlePolarEvent(billing, paid)).rejects.toThrow();
    broken = false;
    await handlePolarEvent(billing, paid);
    expect(await billing.commerce.usedBy("CODE", id)).toBe(1);
    expect((await billing.licenses.get(id))!.payer_email).toBe("payer@example.com");
  });
});

describe("a blocked license", () => {
  test("a card subscription resumed after the block stops again, and its renewal goes back", async () => {
    const { billing, calls, id } = await setup();
    await handlePolarEvent(billing, order("ord_1", id));
    await billing.licenses.update(id, { blocked_at: T0, renews: false });
    calls.length = 0;
    await handlePolarEvent(billing, { type: "subscription.uncanceled", data: { id: "sub_1" } });
    expect((await billing.licenses.get(id))!.renews).toBe(false);
    expect(calls.some((c) => c.startsWith("polar PATCH /v1/subscriptions/sub_1"))).toBe(true);
    await handlePolarEvent(billing, order("ord_2", id, { billing_reason: "subscription_cycle" }));
    expect(await billing.licenses.payment("ord_2")).toBeNull();
    expect(calls.some((c) => c.includes("refunds"))).toBe(true);
    expect(await billing.licenses.grants(id)).toHaveLength(1);
  });

  test("a Stars subscription turned on again after the block stays off", async () => {
    const { billing, telegram, id } = await setup();
    const from = { id: 7, is_bot: false, first_name: "A" };
    await handleUpdate(billing, billing.bot.api!, {
      update_id: 1,
      message: { message_id: 1, chat: { id: 7, type: "private" }, from, date: 0, successful_payment: { currency: "XTR", total_amount: 500, invoice_payload: `month:${id}`, telegram_payment_charge_id: "tg_1", provider_payment_charge_id: "p", is_recurring: true, is_first_recurring: true } },
    } as any);
    await billing.licenses.update(id, { blocked_at: T0, renews: false });
    telegram.length = 0;
    await handleUpdate(billing, billing.bot.api!, { update_id: 2, subscription: { user: from, invoice_payload: `month:${id}`, state: "active" } } as any);
    expect((await billing.licenses.get(id))!.renews).toBe(false);
    expect(telegram.some((c) => c.method === "editUserStarSubscription" && c.params.is_canceled === true)).toBe(true);
  });
});

describe("Stars pre-checkout", () => {
  const ask = (billing: Billing, id: string, plan: string, stars: number) =>
    handleUpdate(billing, billing.bot.api!, { update_id: 3, pre_checkout_query: { id: "pc", from: { id: 7, is_bot: false, first_name: "A" }, currency: "XTR", total_amount: stars, invoice_payload: `${plan}:${id}` } } as any);
  const answer = (telegram: Array<{ method: string; params: any }>) => telegram.filter((c) => c.method === "answerPreCheckoutQuery").at(-1)!.params.ok;

  test("an invoice link kept from an offer that was withdrawn sells it no more", async () => {
    const { billing, telegram, id } = await setup();
    await billing.commerce.createOffer({ id: "abcdefgh12", license: id, kind: "server", tier: "advanced", days: 30, budget: 20, renews: false, stars: 100, eur: 40, created_at: T0, created_by: "owner" } as any);
    await ask(billing, id, "offer_abcdefgh12", 100);
    expect(answer(telegram)).toBe(true);
    await billing.commerce.updateOffer("abcdefgh12", { withdrawn_at: T0 });
    await ask(billing, id, "offer_abcdefgh12", 100);
    expect(answer(telegram)).toBe(false);
  });
});

describe("Polar's events out of order", () => {
  test("a full refund delivered before its order takes the order back once it comes", async () => {
    const { billing, id } = await setup();
    await handlePolarEvent(billing, { type: "order.refunded", data: { id: "ord_9", status: "refunded" } });
    await handlePolarEvent(billing, order("ord_9", id));
    expect((await billing.licenses.payment("ord_9"))!.refunded_at).toBeDefined();
    const license = (await billing.licenses.get(id))!;
    expect((await quotaFor(billing, license)).active).toBe(false);
    expect(license.renews).toBe(false);
  });

  test("a subscription canceled before its first order doesn't renew; one resumed meanwhile does", async () => {
    const { billing, id } = await setup();
    await handlePolarEvent(billing, { type: "subscription.canceled", data: { id: "sub_1", cancel_at_period_end: true } });
    await handlePolarEvent(billing, order("ord_5", id));
    expect((await billing.licenses.get(id))!.renews).toBe(false);
    expect((await quotaFor(billing, (await billing.licenses.get(id))!)).active).toBe(true);

    const other = await setup();
    await handlePolarEvent(other.billing, { type: "subscription.canceled", data: { id: "sub_1", cancel_at_period_end: true } });
    await handlePolarEvent(other.billing, { type: "subscription.uncanceled", data: { id: "sub_1" } });
    await handlePolarEvent(other.billing, order("ord_5", other.id));
    expect((await other.billing.licenses.get(other.id))!.renews).toBe(true);
  });
});
