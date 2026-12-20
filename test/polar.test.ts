import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AllayDeps } from "../src/agent/allay";
import { type Billing, createLicense, statusOf } from "../src/entities/license/lib/billing";
import { CheckoutRefused, createCheckout } from "../src/features/billing/card/checkout";
import { POLAR_VERSION, type PolarApi, PolarFailure, polarApi } from "../src/infrastructure/polar/polar.client";
import { handlePolar } from "../src/features/billing/card/polar.controller";
import { polarMethod } from "../src/features/billing/card/polar.method";
import { signWebhook } from "../src/features/billing/card/signature";
import { book, refundLicense } from "../src/features/billing/payments";
import { testBilling } from "./helpers";

const DAY = 86_400_000;
const T0 = new Date("2026-12-11T10:00:00Z");
// A sandbox endpoint's secret in Standard Webhooks' form; the older Polar scheme signs with its UTF-8 bytes.
const SECRET = `whsec_${Buffer.from("allay-polar-sandbox-secret-for-tests").toString("base64")}`;
const MONTH = "11111111-1111-4111-8111-111111111111";
const YEAR = "22222222-2222-4222-8222-222222222222";
const SOLO_MONTH = "33333333-3333-4333-8333-333333333333";
const SUBSCRIPTION = "2b6c3f9a-0d4e-4f71-8a2c-9e5d7b1c4f20";
const ORDER = "8e0b4c8a-3f1e-4c55-9d7b-1a2b3c4d5e01";

const ENV = {
  POLAR_WEBHOOK_SECRET: SECRET,
  POLAR_PRODUCT_MONTH: MONTH,
  POLAR_PRODUCT_YEAR: YEAR,
  POLAR_PRODUCT_SOLO_MONTH: SOLO_MONTH,
  POLAR_ORGANIZATION: "allay-sandbox",
  POLAR_SANDBOX: "1",
};
beforeAll(() => Object.assign(process.env, ENV));
afterAll(() => {
  for (const key of Object.keys(ENV)) delete process.env[key];
});

const fixture = async (name: string, license: string, patch: Record<string, unknown> = {}) => {
  const event = (await Bun.file(`${import.meta.dir}/fixtures/polar/${name}`).json()) as { type: string; data: Record<string, unknown> };
  const text = JSON.stringify(event).replaceAll("LICENSE_ID", license);
  const parsed = JSON.parse(text) as typeof event;
  return { ...parsed, data: { ...parsed.data, ...patch } };
};

/** Polar's API as the sandbox answers, recording every call; no network. */
const fakePolar = (answers: Record<string, (body: any) => unknown> = {}) => {
  const calls: Array<{ method: string; path: string; body?: any }> = [];
  const api: PolarApi = {
    async call<T>(method: string, path: string, body?: unknown) {
      calls.push({ method, path, ...(body === undefined ? {} : { body }) });
      const answer = answers[`${method} ${path}`];
      if (answer) return answer(body) as T;
      if (method === "GET" && path.startsWith("/v1/orders/")) return { refundable_amount: 579 } as T;
      if (method === "POST" && path === "/v1/checkouts/") return { id: "chk_1", url: "https://sandbox.polar.sh/checkout/chk_1", expires_at: "2026-12-11T11:00:00Z" } as T;
      return {} as T;
    },
  };
  return { api, calls };
};

const setup = async (kind: "server" | "solo" = "server") => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  const polar = fakePolar();
  billing.polar = polar.api;
  billing.card = polarMethod(polar.api);
  const made = await createLicense(billing, "Moonlands", kind);
  const deps = { billing } as AllayDeps;
  let n = 0;
  /** Delivers an event the way Polar does: signed, with a delivery id, now. */
  const deliver = async (event: unknown, options: { id?: string; secret?: string; signature?: string; at?: number } = {}) => {
    const body = JSON.stringify(event);
    const id = options.id ?? `msg_${++n}`;
    const at = options.at ?? Math.floor(now.getTime() / 1000);
    const headers = new Headers({ "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(at) });
    headers.set("webhook-signature", options.signature ?? signWebhook(options.secret ?? SECRET, id, at, body));
    return handlePolar(deps)(new Request("http://localhost/api/polar/webhook", { method: "POST", headers, body }));
  };
  return { billing, polar, license: made.license_id, deliver, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
};

describe("Polar's webhook", () => {
  test("takes only deliveries signed with the secret, recently", async () => {
    const s = await setup();
    const event = await fixture("order.paid.json", s.license);
    expect((await s.deliver(event, { signature: "" })).status).toBe(403);
    expect((await s.deliver(event, { secret: `whsec_${Buffer.from("someone else").toString("base64")}` })).status).toBe(403);
    expect((await s.deliver(event, { at: Math.floor(T0.getTime() / 1000) - 600 })).status).toBe(403);
    const unsigned = await handlePolar({ billing: s.billing } as AllayDeps)(new Request("http://localhost/api/polar/webhook", { method: "POST", body: JSON.stringify(event) }));
    expect(unsigned.status).toBe(403);
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(0);
    expect((await s.deliver(event)).status).toBe(202);
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(1);
  });

  test("reads secrets of both of Polar's schemes", async () => {
    const s = await setup();
    // Before 2026-09-08 Polar signed with the UTF-8 bytes of the whole whsec_ string.
    const event = await fixture("order.paid.json", s.license);
    const body = JSON.stringify(event);
    const at = Math.floor(T0.getTime() / 1000);
    const { createHmac } = await import("node:crypto");
    const old = `v1,${createHmac("sha256", Buffer.from(SECRET, "utf8")).update(`msg_old.${at}.${body}`).digest("base64")}`;
    expect((await s.deliver(event, { id: "msg_old", signature: old })).status).toBe(202);
  });

  test("answers 404 without a secret, as if it weren't there", async () => {
    const s = await setup();
    delete process.env.POLAR_WEBHOOK_SECRET;
    try {
      expect((await s.deliver(await fixture("order.paid.json", s.license))).status).toBe(404);
    } finally {
      process.env.POLAR_WEBHOOK_SECRET = SECRET;
    }
  });

  test("a delivery that comes again does nothing twice", async () => {
    const s = await setup();
    const event = await fixture("order.paid.json", s.license);
    expect((await s.deliver(event, { id: "msg_same" })).status).toBe(202);
    await s.billing.licenses.update(s.license, { payer_email: undefined });
    expect((await s.deliver(event, { id: "msg_same" })).status).toBe(202);
    expect((await s.billing.licenses.get(s.license))!.payer_email).toBeUndefined();
    // The same order under another delivery id still books once.
    expect((await s.deliver(event, { id: "msg_other" })).status).toBe(202);
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(1);
  });

  test("a payment that didn't reach the books answers 500, so Polar sends it again", async () => {
    const s = await setup();
    const pay = s.billing.licenses.pay;
    s.billing.licenses.pay = async () => {
      throw new Error("MongoDB is down");
    };
    const event = await fixture("order.paid.json", s.license);
    expect((await s.deliver(event, { id: "msg_retry" })).status).toBe(500);
    s.billing.licenses.pay = pay;
    expect((await s.deliver(event, { id: "msg_retry" })).status).toBe(202);
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(1);
  });
});

describe("paying by card", () => {
  test("the first payment opens a month, starts the subscription, and keeps the payer's email", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license));
    const grants = await s.billing.licenses.grants(s.license);
    expect(grants.map((g) => ({ budget: g.budget, ends: g.ends }))).toEqual([{ budget: 3, ends: new Date(T0.getTime() + 30 * DAY) }]);
    expect(await s.billing.licenses.get(s.license)).toMatchObject({ plan: "month", renews: true, subscription_charge_id: ORDER, payer_email: "payer@example.com" });
    expect(await s.billing.licenses.payment(ORDER)).toMatchObject({ method: "card", stars: 0, amount: 700, currency: "EUR", subscription: SUBSCRIPTION, recurring: true });
  });

  test("a renewal finds the license by its subscription and adds the next 30 days", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license));
    s.tick(30 * DAY);
    // Renewal orders may come without the checkout's metadata.
    expect((await s.deliver(await fixture("order.paid.cycle.json", s.license))).status).toBe(202);
    const grants = await s.billing.licenses.grants(s.license);
    expect(grants).toHaveLength(2);
    expect(grants[1].ends).toEqual(new Date(T0.getTime() + 60 * DAY));
    expect((await s.billing.licenses.get(s.license))!.subscription_charge_id).toBe(ORDER);
  });

  test("a year by card is a subscription renewing every 365 days, with the year's pool and cap (decision-7)", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license, { product_id: YEAR, total_amount: 7000, metadata: { license: s.license, plan: "year" } }));
    const [year] = await s.billing.licenses.grants(s.license);
    expect(year).toMatchObject({ budget: 36, cap: 6, ends: new Date(T0.getTime() + 365 * DAY) });
    expect(await s.billing.licenses.get(s.license)).toMatchObject({ plan: "year", renews: true });
    s.tick(365 * DAY);
    await s.deliver(await fixture("order.paid.cycle.json", s.license, { product_id: YEAR, total_amount: 7000 }));
    const grants = await s.billing.licenses.grants(s.license);
    expect(grants[1]).toMatchObject({ budget: 36, cap: 6, ends: new Date(T0.getTime() + 730 * DAY) });
  });

  test("a subscription moved to another product books its difference without a budget or a later end", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license));
    const before = await s.billing.licenses.grants(s.license);
    s.tick(9 * DAY);
    // A month moved to a year in Polar's dashboard: Polar charges the difference, not a whole year.
    const update = await fixture("order.paid.update.json", s.license);
    expect((await s.deliver(update)).status).toBe(202);
    expect(await s.billing.licenses.grants(s.license)).toEqual(before);
    expect(await s.billing.licenses.get(s.license)).toMatchObject({ plan: "month", renews: true, subscription_charge_id: ORDER, last_payment_at: T0 });
    const order = update.data.id as string;
    expect(await s.billing.licenses.payment(order)).toMatchObject({ method: "card", plan: "year", amount: 5800, currency: "EUR", subscription: SUBSCRIPTION, recurring: true, change: true });
    // Polar delivers it again under a new delivery id: still one payment, still no budget.
    expect((await s.deliver(update)).status).toBe(202);
    const payments = await s.billing.licenses.payments({ license: s.license, limit: 10 });
    expect(payments.map((p) => p.charge_id).sort()).toEqual([ORDER, order].sort());
    expect(await s.billing.licenses.grants(s.license)).toEqual(before);
    // The next renewal still finds the license by its subscription and opens what the new product sells.
    s.tick(21 * DAY);
    await s.deliver(await fixture("order.paid.cycle.json", s.license, { product_id: YEAR, total_amount: 7000 }));
    expect((await s.billing.licenses.grants(s.license))[1]).toMatchObject({ budget: 36, cap: 6 });
  });

  test("a year in Stars still doesn't renew", async () => {
    const s = await setup();
    await book(s.billing, { method: "stars", charge_id: "s1", license: s.license, plan: "year", stars: 5000, telegram_user_id: 7, recurring: false, first: false, owner: true });
    expect((await s.billing.licenses.get(s.license))!.renews).toBe(false);
  });

  test("the product names the plan, not what the metadata says", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license, { product_id: MONTH, metadata: { license: s.license, plan: "year" } }));
    expect((await s.billing.licenses.get(s.license))!.plan).toBe("month");
  });

  test("an order that names no license of ours is left alone", async () => {
    const s = await setup();
    expect((await s.deliver(await fixture("order.paid.json", s.license, { metadata: {}, subscription_id: "unknown", product_id: "99999999-9999-4999-8999-999999999999" }))).status).toBe(202);
    expect(s.polar.calls).toEqual([]);
  });

  test("a payment for a deleted license goes back with its subscription", async () => {
    const s = await setup();
    await s.billing.licenses.remove(s.license);
    expect((await s.deliver(await fixture("order.paid.json", s.license))).status).toBe(202);
    expect(s.polar.calls).toEqual([
      { method: "PATCH", path: `/v1/subscriptions/${SUBSCRIPTION}`, body: { cancel_at_period_end: true } },
      { method: "GET", path: `/v1/orders/${ORDER}` },
      { method: "POST", path: "/v1/refunds/", body: { order_id: ORDER, reason: "customer_request", amount: 579 } },
    ]);
  });
});

describe("money going back and subscriptions stopping", () => {
  test("a full refund in Polar closes the windows and stops the subscription; a partial one changes nothing", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license));
    await s.deliver(await fixture("order.refunded.json", s.license, { status: "partially_refunded" }));
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(1);
    await s.deliver(await fixture("order.refunded.json", s.license));
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(0);
    expect((await s.billing.licenses.payment(ORDER))!.refunded_at).toEqual(T0);
    expect((await s.billing.licenses.get(s.license))!.renews).toBe(false);
    expect(s.polar.calls).toEqual([{ method: "PATCH", path: `/v1/subscriptions/${SUBSCRIPTION}`, body: { cancel_at_period_end: true } }]);
  });

  test("a chargeback Polar lost closes what the order paid for", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license));
    await s.deliver(await fixture("dispute.updated.json", s.license, { status: "needs_response" }));
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(1);
    await s.deliver(await fixture("dispute.updated.json", s.license));
    expect(await s.billing.licenses.grants(s.license)).toHaveLength(0);
    expect((await s.billing.licenses.get(s.license))!.renews).toBe(false);
  });

  test("cancelling in Polar's portal stops renewal, and taking it back resumes it", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license));
    await s.deliver(await fixture("subscription.canceled.json", s.license));
    expect(await s.billing.licenses.get(s.license)).toMatchObject({ renews: false, stopped_at: T0 });
    await s.deliver({ ...(await fixture("subscription.canceled.json", s.license)), type: "subscription.uncanceled" });
    const resumed = (await s.billing.licenses.get(s.license))!;
    expect(resumed.renews).toBe(true);
    expect(resumed.stopped_at).toBeUndefined();
  });

  test("a subscription the license no longer renews by changes nothing", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license));
    // A Stars subscription replaced the card one.
    await book(s.billing, { method: "stars", charge_id: "s1", license: s.license, plan: "month", stars: 500, telegram_user_id: 7, recurring: true, first: true, owner: true });
    await s.deliver({ ...(await fixture("subscription.canceled.json", s.license)), type: "subscription.revoked" });
    expect(await s.billing.licenses.get(s.license)).toMatchObject({ renews: true, subscription_charge_id: "s1" });
  });

  test("the panel's refund goes through Polar with what's refundable", async () => {
    const s = await setup();
    const method = polarMethod(s.polar.api);
    const payment = { charge_id: ORDER, license: s.license, plan: "month", method: "card" as const, stars: 0, amount: 700, subscription: SUBSCRIPTION, at: T0, recurring: true };
    await method.refund(payment);
    await method.stopRenewal(payment);
    expect(s.polar.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`GET /v1/orders/${ORDER}`, "POST /v1/refunds/", `PATCH /v1/subscriptions/${SUBSCRIPTION}`]);
  });

  test("refunding and revoking a license ends its card subscription at once", async () => {
    const s = await setup();
    await s.deliver(await fixture("order.paid.json", s.license));
    const done = await refundLicense(s.billing, (await s.billing.licenses.get(s.license))!);
    expect(done.payments).toBe(1);
    expect(s.polar.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /v1/orders/${ORDER}`,
      "POST /v1/refunds/",
      `PATCH /v1/subscriptions/${SUBSCRIPTION}`,
      `DELETE /v1/subscriptions/${SUBSCRIPTION}`,
    ]);
    expect((await s.billing.licenses.get(s.license))!.revoked_at).toEqual(T0);
  });

  test("a subscription that's over already, or an order refunded already, is fine", async () => {
    const refused = (status: number, type: string) => async () => {
      throw new PolarFailure(status, type);
    };
    const polar = fakePolar({ [`PATCH /v1/subscriptions/${SUBSCRIPTION}`]: refused(403, "AlreadyCanceledSubscription"), "POST /v1/refunds/": refused(403, "RefundedAlready") });
    const method = polarMethod(polar.api);
    const payment = { charge_id: ORDER, license: "l", plan: "month", method: "card" as const, stars: 0, subscription: SUBSCRIPTION, at: T0, recurring: true };
    await method.stopRenewal(payment);
    await method.refund(payment);
    const failing = polarMethod(fakePolar({ "POST /v1/refunds/": refused(422, "ValidationError") }).api);
    expect(failing.refund(payment)).rejects.toBeInstanceOf(PolarFailure);
  });
});

describe("switching plans by card (TASK-10.5)", () => {
  test("a new subscription's order.paid on another plan books the switch and revokes the old subscription in Polar", async () => {
    const s = await setup();
    expect((await s.deliver(await fixture("order.paid.json", s.license))).status).toBe(202);
    s.tick(10 * DAY);
    const checkout = await createCheckout(s.billing, (await s.billing.licenses.get(s.license))!, "year");
    expect(checkout.url).toContain("chk_1");
    const order = await fixture("order.paid.json", s.license, {
      id: "9f1c5d9b-4a2f-4d66-8e8c-2b3c4d5e6f02",
      subscription_id: "3c7d4a0b-1e5f-4a82-9b3d-0f6e8c2d5a31",
      product_id: YEAR,
      total_amount: 7000,
      metadata: { license: s.license, plan: "year" },
    });
    expect((await s.deliver(order)).status).toBe(202);
    expect(s.polar.calls.filter((c) => c.method === "DELETE")).toEqual([{ method: "DELETE", path: `/v1/subscriptions/${SUBSCRIPTION}` }]);
    const license = (await s.billing.licenses.get(s.license))!;
    expect(license).toMatchObject({ plan: "year", renews: true, subscription_charge_id: "9f1c5d9b-4a2f-4d66-8e8c-2b3c4d5e6f02" });
    const grants = await s.billing.licenses.grants(s.license);
    expect(grants.find((g) => g.payment === ORDER)!.ends).toEqual(new Date(T0.getTime() + 10 * DAY));
    // Nothing spent, 20 of 30 days left: €7 × 2/3 buys of the year at €70 for $36.
    expect(grants.find((g) => g.bonus_from)).toMatchObject({ budget: expect.closeTo(((7 * 2) / 3 / 70) * 36, 6), bonus_from: [ORDER] });
    // Polar then says the old subscription was revoked: it renews nothing here any more, so nothing changes.
    expect((await s.deliver({ type: "subscription.revoked", data: { id: SUBSCRIPTION, status: "canceled" } })).status).toBe(202);
    expect((await s.billing.licenses.get(s.license))!.renews).toBe(true);
  });
});

describe("checkouts", () => {
  test("a checkout carries the license and the plan in its metadata, with the plan's product", async () => {
    const s = await setup();
    const checkout = await createCheckout(s.billing, (await s.billing.licenses.get(s.license))!, "year", { successUrl: "https://allay.chat/pay/done/" });
    expect(checkout).toEqual({ id: "chk_1", url: "https://sandbox.polar.sh/checkout/chk_1", expires_at: "2026-12-11T11:00:00Z" });
    expect(s.polar.calls).toEqual([
      { method: "POST", path: "/v1/checkouts/", body: { products: [YEAR], metadata: { license: s.license, plan: "year" }, allow_discount_codes: false, success_url: "https://allay.chat/pay/done/" } },
    ]);
  });

  test("only card plans of the license's kind, set up in Polar, for a license that may pay and doesn't renew that plan", async () => {
    const s = await setup();
    const license = async () => (await s.billing.licenses.get(s.license))!;
    const refused = async (plan: string) => createCheckout(s.billing, await license(), plan).then(() => "made", (e: CheckoutRefused) => e.code);
    expect(await refused("week")).toBe("PLAN_UNAVAILABLE");
    expect(await refused("solo_month")).toBe("PLAN_UNAVAILABLE");
    delete process.env.POLAR_PRODUCT_YEAR;
    expect(await refused("year")).toBe("PLAN_UNAVAILABLE");
    process.env.POLAR_PRODUCT_YEAR = YEAR;
    await s.deliver(await fixture("order.paid.json", s.license));
    expect(await refused("month")).toBe("ALREADY_RENEWING");
    // Another plan is a switch (TASK-10.5): its payment ends the month.
    expect(await refused("year")).toBe("made");
    await s.billing.licenses.update(s.license, { renews: false, blocked_at: T0 });
    expect(await refused("year")).toBe("LICENSE_BLOCKED");
    s.billing.polar = undefined;
    expect(await refused("month")).toBe("CARD_OFF");
  });

  test("a Solo license buys Solo plans by card", async () => {
    const s = await setup("solo");
    await createCheckout(s.billing, (await s.billing.licenses.get(s.license))!, "solo_month");
    expect(s.polar.calls[0].body.products).toEqual([SOLO_MONTH]);
  });

  test("the license's status links to Polar's portal while a card subscription is its", async () => {
    const s = await setup();
    expect((await statusOf(s.billing, (await s.billing.licenses.get(s.license))!)).manage_url).toBeUndefined();
    await s.deliver(await fixture("order.paid.json", s.license));
    expect((await statusOf(s.billing, (await s.billing.licenses.get(s.license))!)).manage_url).toBe("https://sandbox.polar.sh/allay-sandbox/portal");
  });
});

describe("Polar's client", () => {
  test("talks to the sandbox with the token and reports refusals without it", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const api = polarApi("polar_oat_secret", true, async (url, init) => {
      seen.push({ url, init });
      return Response.json({ error: "NotPermitted", detail: "polar_oat_secret is not allowed" }, { status: 403 });
    });
    const failure = await api.call("GET", "/v1/orders/x").catch((e: Error) => e);
    expect(seen[0].url).toBe("https://sandbox-api.polar.sh/v1/orders/x");
    expect(new Headers(seen[0].init?.headers).get("Authorization")).toBe("Bearer polar_oat_secret");
    expect(new Headers(seen[0].init?.headers).get("Polar-Version")).toBe(POLAR_VERSION);
    expect(failure).toBeInstanceOf(PolarFailure);
    expect((failure as Error).message).toBe("Polar answered 403 NotPermitted");
  });
});
