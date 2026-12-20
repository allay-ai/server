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
