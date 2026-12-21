import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AllayDeps } from "../src/agent/allay";
import { type Billing, createLicense, refreshClaim, sha256, verifyLicense } from "../src/entities/license/lib/billing";
import type { PolarApi } from "../src/infrastructure/polar/polar.client";
import { handlePolar } from "../src/features/billing/card/polar.controller";
import { polarMethod } from "../src/features/billing/card/polar.method";
import { signWebhook } from "../src/features/billing/card/signature";
import { admit } from "../src/features/billing/gate";
import { handlePay } from "../src/features/billing/pay.controller";
import { ApiFailure } from "../src/shared/types/errors";
import { memoryServers } from "../src/infrastructure/servers/servers";
import mongoose from "mongoose";
import { GrantModel, LicenseModel, PaymentModel } from "../src/entities/license/license.model";
import { type LicenseStore, memoryLicenses, mongoLicenses } from "../src/infrastructure/billing/licenses";
import { testBilling } from "./helpers";
import { EMPTY_CONFIG, loadConfig } from "../src/shared/infra/settings/config";
import { settings } from "../src/shared/infra/settings/settings";

const DAY = 86_400_000;
const T0 = new Date("2026-12-11T10:00:00Z");
const SECRET = `whsec_${Buffer.from("allay-polar-sandbox-secret-for-tests").toString("base64")}`;
const MONTH = "11111111-1111-4111-8111-111111111111";
const YEAR = "22222222-2222-4222-8222-222222222222";
const SOLO_MONTH = "33333333-3333-4333-8333-333333333333";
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
  const text = (await Bun.file(`${import.meta.dir}/fixtures/polar/${name}`).text()).replaceAll("LICENSE_ID", license);
  const event = JSON.parse(text) as { type: string; data: Record<string, unknown> };
  return { ...event, data: { ...event.data, ...patch } };
};

/** Polar's sandbox API with the orders the webhook delivered; no network. */
const fakePolar = () => {
  const calls: Array<{ method: string; path: string; body?: any }> = [];
  const orders = new Map<string, Record<string, unknown>>();
  const api: PolarApi = {
    async call<T>(method: string, path: string, body?: unknown) {
      calls.push({ method, path, ...(body === undefined ? {} : { body }) });
      if (method === "GET" && path.startsWith("/v1/orders/")) {
        const order = orders.get(decodeURIComponent(path.slice("/v1/orders/".length)));
        if (!order) throw new (await import("../src/infrastructure/polar/polar.client")).PolarFailure(404, "ResourceNotFound");
        return order as T;
      }
      if (method === "POST" && path === "/v1/checkouts/") return { id: "chk_1", url: "https://sandbox.polar.sh/checkout/chk_1", expires_at: "2026-12-11T11:00:00Z" } as T;
      return {} as T;
    },
  };
  return { api, calls, orders };
};

const setup = async (options: { kind?: "server" | "solo"; card?: boolean } = {}) => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  const polar = fakePolar();
  if (options.card !== false) {
    billing.polar = polar.api;
    billing.card = polarMethod(polar.api);
  }
  const servers = memoryServers();
  const deps = { billing, servers } as unknown as AllayDeps;
  let n = 0;
  /** Delivers a Polar event signed, as the sandbox does, and remembers its order for the API. */
  const deliver = async (event: { data: Record<string, unknown> }) => {
    if (typeof event.data.id === "string" && "total_amount" in event.data) polar.orders.set(event.data.id, event.data);
    const body = JSON.stringify(event);
    const id = `msg_${++n}`;
    const at = Math.floor(now.getTime() / 1000);
    const headers = new Headers({ "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": signWebhook(SECRET, id, at, body) });
    return handlePolar(deps)(new Request("http://localhost/api/polar/webhook", { method: "POST", headers, body }));
  };
  /** The pay page's API as the site calls it. */
  const pay = async (code: string, action = "", body?: unknown, address = "203.0.113.7") => {
    const req = new Request(`http://localhost/api/v2/pay/${code}${action ? `/${action}` : ""}`, {
      method: action ? "POST" : "GET",
      headers: { "content-type": "application/json", "x-forwarded-for": address },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = await handlePay(deps)(Object.assign(req, { params: { claim: code } }));
    return { status: response.status, body: (await response.json()) as any, headers: response.headers };
  };
  const made = await createLicense(billing, "Moonlands", options.kind ?? "server");
  return { billing, polar, servers, deps, deliver, pay, made, tick: (ms: number) => (now = new Date(now.getTime() + ms)), now: () => now };
};

describe("the pay page by claim code", () => {
  test("shows the server, its plans in Stars and euros, and its network, and nothing secret", async () => {
    const s = await setup();
    const tenant = `license:${s.made.license_id}`;
    // A network: three servers behind one license.
    await s.servers.seen({ tenant, server_id: "lobby", ip: "198.51.100.1", software: "Paper", version: "26.3" }, s.now());
    await s.servers.seen({ tenant, server_id: "survival", ip: "198.51.100.2", software: "Paper", version: "26.3" }, s.now());
    await s.servers.register({ tenant, server_id: "creative", ip: "198.51.100.3", software: "Purpur", version: "26.3", name: "Creative" }, s.now());
    await s.billing.licenses.update(s.made.license_id, { payer_email: "payer@example.com", telegram_user_id: 4242, telegram_chat_id: 4242 });
    const page = await s.pay(s.made.claim_code);
    expect(page.status).toBe(200);
    expect(page.headers.get("Cache-Control")).toBe("no-store");
    expect(page.body.server).toEqual({ name: "Creative", kind: "server" });
    expect(page.body.status).toMatchObject({ active: false, blocked: false, plan: null, renews: false, method: null, trial: null, trial_busy: null });
    expect(page.body.plans).toEqual([
      { id: "week", tier: "basic", days: 7, stars: 150, eur: null, stars_renews: false, card_renews: true },
      { id: "month", tier: "basic", days: 30, stars: 500, eur: 7, stars_renews: true, card_renews: true },
      { id: "year", tier: "basic", days: 365, stars: 5000, eur: 70, stars_renews: false, card_renews: true },
      // Since 7.0 (decision-9): Advanced, whose Polar products the backend makes at the first checkout.
      { id: "advanced_month", tier: "advanced", days: 30, stars: 1200, eur: 19, stars_renews: true, card_renews: true },
      { id: "advanced_year", tier: "advanced", days: 365, stars: 10000, eur: 190, stars_renews: false, card_renews: true },
    ]);
    expect(page.body.tiers).toEqual([
      { id: "basic", rank: 0, name: { en: "Basic" } },
      { id: "advanced", rank: 10, name: { en: "Advanced" } },
    ]);
    expect(page.body.servers).toHaveLength(3);
    expect(page.body.servers.find((x: any) => x.name === "Creative")).toEqual({ name: "Creative", software: "Purpur", version: "26.3", loader: null, last_seen: T0.toISOString() });
    expect(page.body.stars_url).toBe(`https://t.me/allay_test_bot?start=${s.made.claim_code}`);
    expect(page.body).toMatchObject({ card: true, transfer: true, expires_at: new Date(T0.getTime() + DAY).toISOString() });
    const all = JSON.stringify(page.body);
    for (const secret of [s.made.license.split(".")[1], "payer@example.com", "4242", "198.51.100", "lobby", s.made.license_id]) expect(all).not.toContain(secret);
  });

  test("lives 24 hours, isn't used up by reading, and a new /allay link replaces it", async () => {
    const s = await setup();
    for (let i = 0; i < 3; i++) expect((await s.pay(s.made.claim_code)).status).toBe(200);
    s.tick(DAY - 1000);
    expect((await s.pay(s.made.claim_code)).status).toBe(200);
    s.tick(2000);
    expect((await s.pay(s.made.claim_code)).body.error.code).toBe("CLAIM_INVALID");
    const fresh = await refreshClaim(s.billing, (await s.billing.licenses.get(s.made.license_id))!);
    expect((await s.pay(fresh.claim_code)).status).toBe(200);
    const newer = await refreshClaim(s.billing, (await s.billing.licenses.get(s.made.license_id))!);
    expect((await s.pay(fresh.claim_code)).status).toBe(404);
    expect((await s.pay(newer.claim_code)).status).toBe(200);
    expect((await s.pay("x".repeat(16))).status).toBe(404);
    expect((await s.pay("../../admin")).status).toBe(404);
  });

  test("makes a Polar checkout for a card plan, back to the page, and nothing else", async () => {
    const s = await setup();
    const code = s.made.claim_code;
    const made = await s.pay(code, "checkout", { plan: "month", locale: "de" });
    expect(made).toMatchObject({ status: 200, body: { url: "https://sandbox.polar.sh/checkout/chk_1" } });
    expect(s.polar.calls.at(-1)).toEqual({
      method: "POST",
      path: "/v1/checkouts/",
      body: {
        products: [MONTH],
        metadata: { license: s.made.license_id, plan: "month" },
        allow_discount_codes: false,
        success_url: `https://allay.chat/pay/${code}/?checkout={CHECKOUT_ID}`,
        return_url: `https://allay.chat/pay/${code}/`,
        locale: "de",
      },
    });
    expect((await s.pay(code, "checkout", { plan: "week" })).body.error.code).toBe("PLAN_UNAVAILABLE");
    expect((await s.pay(code, "checkout", { plan: "solo_month" })).body.error.code).toBe("PLAN_UNAVAILABLE");
    expect((await s.pay(code, "checkout", {})).status).toBe(400);
    // Once a card subscription renews the license, the same plan isn't sold again, by card or Stars; others are a switch.
    expect((await s.deliver(await fixture("order.paid.json", s.made.license_id))).status).toBe(202);
    const page = await s.pay(code);
    expect(page.body.status).toMatchObject({ active: true, plan: "month", renews: true, method: "card", manage_url: "https://sandbox.polar.sh/allay-sandbox/portal" });
    expect(page.body.plans.map((p: any) => [p.id, p.stars, p.eur])).toEqual([["week", 150, null], ["month", null, null], ["year", 5000, 70], ["advanced_month", 1200, 19], ["advanced_year", 10000, 190]]);
    expect(page.body.card).toBe(true);
    expect((await s.pay(code, "checkout", { plan: "month" })).body.error.code).toBe("PLAN_UNAVAILABLE");
    expect((await s.pay(code, "checkout", { plan: "year" })).status).toBe(200);
  });

  test("a card checkout asked for directly from RU or BY is refused, by Cloudflare's country only (TASK-11)", async () => {
    const s = await setup();
    const code = s.made.claim_code;
    process.env.TRUSTED_PROXIES = "127.0.0.1";
    try {
      const proxy = { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } as unknown as Parameters<ReturnType<typeof handlePay>>[1];
      const checkout = async (country: string, body: unknown, query = "") => {
        const req = new Request(`http://localhost/api/v2/pay/${code}/checkout${query}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", "cf-ipcountry": country },
          body: JSON.stringify(body),
        });
        const response = await handlePay(s.deps)(Object.assign(req, { params: { claim: code } }), proxy);
        return { status: response.status, body: (await response.json()) as any };
      };
      expect(await checkout("RU", { plan: "month" })).toMatchObject({ status: 409, body: { error: { code: "CARD_OFF" } } });
      expect(await checkout("BY", { plan: "month" }, "?country=DE")).toMatchObject({ status: 409, body: { error: { code: "CARD_OFF" } } });
      expect((await checkout("DE", { plan: "month" })).status).toBe(200);
    } finally {
      delete process.env.TRUSTED_PROXIES;
    }
  });

  test("without Polar the page offers Stars only, and without both nothing", async () => {
    const s = await setup({ card: false });
    const page = await s.pay(s.made.claim_code);
    expect(page.body.plans.every((p: any) => p.eur === null)).toBe(true);
    expect(page.body).toMatchObject({ card: false, transfer: false });
    expect((await s.pay(s.made.claim_code, "checkout", { plan: "month" })).status).toBe(409);
    expect((await s.pay(s.made.claim_code, "transfer", { email: "a@b.c", order: ORDER })).body.error.code).toBe("CARD_OFF");
  });

  test("hands a Solo license to the next player, once in SOLO_RELEASE_DAYS", async () => {
    process.env.SOLO_PLANS = "1";
    try {
      const s = await setup({ kind: "solo" });
      const code = s.made.claim_code;
      expect((await s.pay(code)).body.plans.map((p: any) => p.id)).toEqual(["solo_week", "solo_month", "solo_year", "solo_advanced_month", "solo_advanced_year"]);
      expect(await s.billing.licenses.bind(s.made.license_id, "p_1", s.now())).toBe(true);
      expect((await s.pay(code)).body.solo).toEqual({ bound: true, release_at: null });
      expect(await s.pay(code, "release")).toMatchObject({ status: 200, body: { released: true } });
      expect((await s.billing.licenses.get(s.made.license_id))!.player).toBeUndefined();
      await s.billing.licenses.bind(s.made.license_id, "p_2", s.now());
      const wait = await s.pay(code, "release");
      expect(wait.body.error).toMatchObject({ code: "RELEASE_WAIT", retry_at: new Date(T0.getTime() + 30 * DAY).toISOString() });
      expect((await s.billing.licenses.get(s.made.license_id))!.player).toBe("p_2");
    } finally {
      delete process.env.SOLO_PLANS;
    }
    const server = await setup();
    expect((await server.pay(server.made.claim_code, "release")).body.error.code).toBe("NOT_SOLO");
  });

  test("says when trials are busy for a license that would start one, as TRIAL_BUSY does", async () => {
    const s = await setup();
    // Other servers' trials fill the last 24 hours' window of $3.
    const other = await createLicense(s.billing, "Elsewhere", "server");
    await s.billing.licenses.grant(other.license_id, { budget: 3, starts: new Date(T0.getTime() - DAY / 2), ends: new Date(T0.getTime() + 7 * DAY), trial: true });
    expect((await s.pay(s.made.claim_code)).body.status.trial_busy).toEqual({ retry_at: new Date(T0.getTime() + DAY / 2).toISOString() });
    s.tick(DAY / 2);
    expect((await s.pay(s.made.claim_code)).body.status.trial_busy).toBeNull();
    // A license that had its trial, or paid, never waits for one.
    s.tick(-DAY / 2);
    const own = await s.billing.licenses.grant(s.made.license_id, { budget: 0.1, starts: s.now(), ends: new Date(T0.getTime() + 7 * DAY), trial: true });
    await s.billing.licenses.update(s.made.license_id, { trial_grant: own.id });
    expect((await s.pay(s.made.claim_code)).body.status).toMatchObject({ trial: "active", trial_busy: null });
  });

  test("never answers for a revoked or blocked license as if it could pay", async () => {
    const s = await setup();
    await s.billing.licenses.update(s.made.license_id, { blocked_at: T0 });
    const page = await s.pay(s.made.claim_code);
    expect(page.body.status.blocked).toBe(true);
    expect(page.body.plans).toEqual([]);
    await s.billing.licenses.update(s.made.license_id, { revoked_at: T0 });
    expect((await s.pay(s.made.claim_code)).status).toBe(404);
  });
});

describe("moving a card subscription to a new license", () => {
  /** A server paid a month by card, then lost license.key and made a new license. */
  const lost = async () => {
    const s = await setup();
    const old = s.made;
    expect((await s.deliver(await fixture("order.paid.json", old.license_id))).status).toBe(202);
    s.tick(3 * DAY);
    const fresh = await createLicense(s.billing, "Moonlands");
    return { ...s, old, fresh };
  };

  test("takes the email and the order id from the receipt, and the old key stops working", async () => {
    const s = await lost();
    const moved = await s.pay(s.fresh.claim_code, "transfer", { email: " Payer@Example.com ", order: ORDER });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ transferred: true, status: { active: true, plan: "month", renews: true, method: "card" } });
    const fresh = (await s.billing.licenses.get(s.fresh.license_id))!;
    expect(fresh).toMatchObject({ plan: "month", renews: true, subscription_charge_id: ORDER, payer_email: "payer@example.com" });
    expect(await s.billing.licenses.grants(s.fresh.license_id)).toHaveLength(1);
    expect(await s.billing.licenses.grants(s.old.license_id)).toHaveLength(0);
    const old = (await s.billing.licenses.get(s.old.license_id))!;
    expect(old.revoked_at).toEqual(s.now());
    expect(old.payer_email).toBeUndefined();
    expect(old.moved_to).toBe(s.fresh.license_id);
    expect(await verifyLicense(s.billing, `Bearer ${s.old.license}`)).toBeInstanceOf(ApiFailure);
    expect((await s.pay(s.old.claim_code)).status).toBe(404);
    // Polar confirmed the order: the backend read it, and only it.
    expect(s.polar.calls.filter((c) => c.method === "GET").map((c) => c.path)).toEqual([`/v1/orders/${ORDER}`]);

    // The next renewal still names the old license in its metadata, and lands on the new one.
    s.tick(27 * DAY);
    const cycle = await fixture("order.paid.cycle.json", s.old.license_id, { metadata: { license: s.old.license_id, plan: "month" } });
    expect((await s.deliver(cycle)).status).toBe(202);
    expect(await s.billing.licenses.grants(s.fresh.license_id)).toHaveLength(2);
    expect(s.polar.calls.some((c) => c.path === "/v1/refunds/")).toBe(false);
    expect((await s.billing.licenses.payment("8e0b4c8a-3f1e-4c55-9d7b-1a2b3c4d5e02"))!.license).toBe(s.fresh.license_id);
    // Cancelling in the portal stops the new license's renewal.
    expect((await s.deliver(await fixture("subscription.canceled.json", s.old.license_id))).status).toBe(202);
    expect((await s.billing.licenses.get(s.fresh.license_id))!.renews).toBe(false);
  });

  test("takes the order id only: an invoice number, which counts up from 1, is refused before anything is looked up (TASK-11)", async () => {
    const s = await lost();
    const before = s.polar.calls.length;
    for (const order of ["#allaysbx-0001", "ALLAYSBX-0001", "1"]) {
      const refused = await s.pay(s.fresh.claim_code, "transfer", { email: "payer@example.com", order });
      expect(refused.status).toBe(400);
    }
    expect(s.polar.calls.length).toBe(before);
    expect((await s.billing.licenses.get(s.fresh.license_id))!.subscription_charge_id).toBeUndefined();
    // The id in any case, as the portal's address shows it.
    expect((await s.pay(s.fresh.claim_code, "transfer", { email: "payer@example.com", order: ` ${ORDER.toUpperCase()} ` })).status).toBe(200);
  });

  test("refuses anyone without both the payer's email and their order, saying nothing about which was wrong", async () => {
    const s = await lost();
    const tries = [
      { email: "someone@example.com", order: ORDER },
      { email: "payer@example.com", order: "8e0b4c8a-3f1e-4c55-9d7b-1a2b3c4d5e99" },
      { email: "someone@example.com", order: "8e0b4c8a-3f1e-4c55-9d7b-1a2b3c4d5e98" },
    ];
    const asked = s.polar.calls.length;
    for (const body of tries) {
      const refused = await s.pay(s.fresh.claim_code, "transfer", body);
      expect(refused.status).toBe(404);
      expect(refused.body.error.code).toBe("TRANSFER_NOT_FOUND");
    }
    // A wrong email or id is answered from the books alone: no call to Polar, so the time tells nothing.
    expect(s.polar.calls.length).toBe(asked);
    // Polar has another email for the order than the one the backend kept: no.
    s.polar.orders.set(ORDER, { ...s.polar.orders.get(ORDER)!, customer: { email: "other@example.com" } });
    expect((await s.pay(s.fresh.claim_code, "transfer", { email: "payer@example.com", order: ORDER })).status).toBe(404);
    // Five tries an hour per license, then it waits.
    expect((await s.pay(s.fresh.claim_code, "transfer", { email: "payer@example.com", order: "8e0b4c8a-3f1e-4c55-9d7b-1a2b3c4d5e97" })).status).toBe(404);
    const limited = await s.pay(s.fresh.claim_code, "transfer", { email: "payer@example.com", order: ORDER });
    expect(limited.status).toBe(429);
    expect((await s.billing.licenses.get(s.old.license_id))!.revoked_at).toBeUndefined();
    expect((await s.pay(s.fresh.claim_code, "transfer", { email: "not an email", order: ORDER })).status).toBe(400);
  });

  test("counts tries per payer's email in a day too, however many licenses and addresses ask (TASK-11)", async () => {
    const s = await lost();
    const now = s.now().getTime();
    // Nine tries at this payer's receipts from elsewhere today; the tenth is the last one that day.
    for (let i = 0; i < 9; i++) {
      const take = s.billing.limits.transferEmails.take(sha256("payer@example.com"), now);
      if (take.ok) take.release();
    }
    expect((await s.pay(s.fresh.claim_code, "transfer", { email: "payer@example.com", order: "8e0b4c8a-3f1e-4c55-9d7b-1a2b3c4d5e96" })).status).toBe(404);
    expect((await s.pay(s.fresh.claim_code, "transfer", { email: " Payer@Example.com ", order: ORDER })).status).toBe(429);
    expect((await s.pay(s.fresh.claim_code, "transfer", { email: "someone@example.com", order: ORDER })).status).toBe(404);
  });

  test("counts tries per address too, across licenses", async () => {
    const s = await lost();
    for (let i = 0; i < 5; i++) {
      const other = await createLicense(s.billing, `Other ${i}`);
      expect((await s.pay(other.claim_code, "transfer", { email: "x@example.com", order: ORDER }, "198.51.100.200")).status).toBe(404);
    }
    expect((await s.pay(s.fresh.claim_code, "transfer", { email: "payer@example.com", order: ORDER }, "198.51.100.200")).status).toBe(429);
  });

  test("won't move onto a license with a subscription of its own, of another kind, or onto itself", async () => {
    const s = await lost();
    const again = await refreshClaim(s.billing, (await s.billing.licenses.get(s.old.license_id))!);
    expect((await s.pay(again.claim_code, "transfer", { email: "payer@example.com", order: ORDER })).body.error.code).toBe("TRANSFER_NOT_FOUND");
    process.env.SOLO_PLANS = "1";
    try {
      const solo = await createLicense(s.billing, "Me", "solo");
      expect((await s.pay(solo.claim_code, "transfer", { email: "payer@example.com", order: ORDER })).body.error.code).toBe("TRANSFER_KIND_DIFFERS");
    } finally {
      delete process.env.SOLO_PLANS;
    }
    const busy = await createLicense(s.billing, "Busy");
    await s.deliver(await fixture("order.paid.json", busy.license_id, {
      id: "8e0b4c8a-3f1e-4c55-9d7b-1a2b3c4d5e77",
      subscription_id: "2b6c3f9a-0d4e-4f71-8a2c-9e5d7b1c4f77",
      customer: { email: "busy@example.com" },
    }));
    expect((await s.pay(busy.claim_code, "transfer", { email: "payer@example.com", order: ORDER })).body.error.code).toBe("TRANSFER_ALREADY_RENEWING");
    expect((await s.billing.licenses.get(s.old.license_id))!.revoked_at).toBeUndefined();
  });
});

describe("a network on one license", () => {
  test("each server asks HOSTED_CONCURRENT at once, the license HOSTED_CONCURRENT_LICENSE in all", async () => {
    const s = await setup();
    await s.billing.licenses.grant(s.made.license_id, { budget: 10, starts: new Date(T0.getTime() - 1000), ends: new Date(T0.getTime() + DAY) });
    const license = (await s.billing.licenses.get(s.made.license_id))!;
    const caller = { tenant: `license:${license.id}`, license };
    const ask = (server: string) => admit(s.billing, new Headers(), undefined, caller, undefined, server);
    const held: Array<() => void> = [];
    // Three servers ask four questions each at once: twelve run, the default for a license.
    for (const server of ["lobby", "survival", "creative"]) {
      for (let i = 0; i < 4; i++) {
        const admitted = await ask(server);
        expect(admitted.ok).toBe(true);
        if (admitted.ok) held.push(admitted.admission.release);
      }
      // A fifth from the same server waits; that's its own share.
      const fifth = await ask(server);
      expect(fifth.ok).toBe(false);
    }
    // A fourth server finds the license's twelve taken.
    expect((await ask("skyblock")).ok).toBe(false);
    held.pop()!();
    expect((await ask("skyblock")).ok).toBe(true);
    // A smaller cap for the whole license holds across its servers.
    for (const release of held) release();
    process.env.HOSTED_CONCURRENT_LICENSE = "5";
    try {
      const fresh = await setup();
      await fresh.billing.licenses.grant(fresh.made.license_id, { budget: 10, starts: new Date(T0.getTime() - 1000), ends: new Date(T0.getTime() + DAY) });
      const own = (await fresh.billing.licenses.get(fresh.made.license_id))!;
      const results: boolean[] = [];
      for (const server of ["a", "b", "c", "a", "b", "c"]) results.push((await admit(fresh.billing, new Headers(), undefined, { tenant: `license:${own.id}`, license: own }, undefined, server)).ok);
      expect(results).toEqual([true, true, true, true, true, false]);
    } finally {
      delete process.env.HOSTED_CONCURRENT_LICENSE;
    }
  });
});

/** What the pay page and a transfer need from a store, the same in memory and in MongoDB. */
const storeKeeps = async (store: LicenseStore) => {
  const base = { secret_hash: "h", created_at: T0, renews: false };
  await store.create({ ...base, id: "old", claim_hash: "c1", claim_expires: new Date(T0.getTime() + DAY), payer_email: "Payer@Example.com" });
  await store.create({ ...base, id: "new" });
  await store.create({ ...base, id: "other", payer_email: "payer@example.com.evil" });
  // Reading a code never uses it up; past its end it's gone.
  expect((await store.byClaim("c1", T0))?.id).toBe("old");
  expect((await store.byClaim("c1", T0))?.id).toBe("old");
  expect(await store.byClaim("c1", new Date(T0.getTime() + DAY + 1))).toBeNull();
  // An email matches whole, case aside; a pattern in it is plain text.
  expect((await store.byPayerEmail("payer@example.com")).map((l) => l.id)).toEqual(["old"]);
  expect(await store.byPayerEmail("payer@example.com.*")).toEqual([]);
  // A transfer moves the payments and the paid windows, never a trial.
  await store.pay({ charge_id: "o1", license: "old", plan: "month", method: "card", stars: 0, at: T0, recurring: true, subscription: "s1" }, [
    { budget: 3, starts: T0, ends: new Date(T0.getTime() + 30 * DAY) },
  ]);
  await store.grant("old", { budget: 0.1, starts: T0, ends: new Date(T0.getTime() + 7 * DAY), trial: true });
  // A refunded payment stays behind with the old license (since 7.0).
  await store.pay({ charge_id: "o0", license: "old", plan: "week", stars: 150, at: T0, recurring: false, telegram_user_id: 7 }, [
    { budget: 1, starts: T0, ends: new Date(T0.getTime() + 7 * DAY) },
  ]);
  await store.refund("o0", T0);
  await store.transfer("old", "new");
  expect((await store.grants("new")).map((g) => g.budget)).toEqual([3]);
  expect((await store.grants("old")).map((g) => g.budget)).toEqual([0.1]);
  expect((await store.bySubscription("s1"))?.license).toBe("new");
  expect((await store.payments({ license: "new", limit: 10 })).map((p) => p.charge_id)).toEqual(["o1"]);
  expect((await store.payments({ license: "old", limit: 10 })).map((p) => p.charge_id)).toEqual(["o0"]);
  // The bot counts an account's moves in 30 days.
  await store.update("old", { revoked_at: T0, moved_to: "new", moved_at: T0, moved_by: 7 });
  expect(await store.movedBy(7, new Date(T0.getTime() - DAY))).toBe(1);
  expect(await store.movedBy(7, new Date(T0.getTime() + 1))).toBe(0);
  expect(await store.movedBy(8, new Date(T0.getTime() - DAY))).toBe(0);
  expect((await store.get("old"))?.moved_to).toBe("new");
  expect(await store.movedFrom("new")).toEqual(["old"]);
  expect(await store.movedFrom("old")).toEqual([]);
};

test("the store reads claim codes, finds payers, and moves what a license paid for", () => storeKeeps(memoryLicenses()));

const MONGODB = process.env.ALLAY_TEST_MONGODB;
if (MONGODB) {
  test("MongoDB reads claim codes, finds payers, and moves what a license paid for", async () => {
    await mongoose.connect(MONGODB);
    try {
      await Promise.all([LicenseModel.syncIndexes(), GrantModel.syncIndexes(), PaymentModel.syncIndexes()]);
      await storeKeeps(mongoLicenses);
    } finally {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });
}

test("the claim code is kept only as a digest", async () => {
  const s = await setup();
  const kept = JSON.stringify(await s.billing.licenses.get(s.made.license_id));
  expect(kept).not.toContain(s.made.claim_code);
  expect(kept).toContain(sha256(s.made.claim_code));
});

describe("plans of your own on the pay page (since 7.0)", () => {
  const PRO = "44444444-4444-4444-8444-444444444444";
  const CONFIG = `
[plans.pro_month]
days = 30
budget = 15
renews = true
questions = 3000
name = { en = "Pro month", de = "Pro-Monat" }
stars = { price = 2500 }
polar = { price = 35, product = "${PRO}" }
`;
  beforeAll(() => settings.useConfig(loadConfig({ ALLAY_CONFIG_TOML: CONFIG })));
  afterAll(() => settings.useConfig(EMPTY_CONFIG));

  test("shows it with its names and questions beside the built-in ones", async () => {
    const s = await setup();
    const page = await s.pay(s.made.claim_code);
    expect(page.body.plans.map((p: any) => p.id)).toEqual(["week", "month", "year", "advanced_month", "advanced_year", "pro_month"]);
    expect(page.body.plans.at(-1)).toEqual({ id: "pro_month", tier: "basic", days: 30, stars: 2500, eur: 35, stars_renews: true, card_renews: true, name: { en: "Pro month", de: "Pro-Monat" }, questions: 3000 });
  });

  test("sells it by card through its own product, and books the order by that product", async () => {
    const s = await setup();
    const made = await s.pay(s.made.claim_code, "checkout", { plan: "pro_month" });
    expect(made.status).toBe(200);
    expect(s.polar.calls.at(-1)).toMatchObject({ method: "POST", path: "/v1/checkouts/", body: { products: [PRO], metadata: { license: s.made.license_id, plan: "pro_month" } } });
    const paid = await fixture("order.paid.json", s.made.license_id, { product_id: PRO, metadata: { license: s.made.license_id } });
    expect((await s.deliver(paid)).status).toBe(202);
    expect((await s.billing.licenses.get(s.made.license_id))!.plan).toBe("pro_month");
  });

  test("PAYMENT_PROVIDERS without polar keeps it off the card", async () => {
    settings.useConfig(loadConfig({ ALLAY_CONFIG_TOML: `${CONFIG}\n[payments]\nproviders = ["stars"]` }));
    try {
      const s = await setup();
      const page = await s.pay(s.made.claim_code);
      expect(page.body.plans.every((p: any) => p.eur === null)).toBe(true);
      expect(page.body.card).toBe(false);
      expect((await s.pay(s.made.claim_code, "checkout", { plan: "pro_month" })).status).toBe(409);
    } finally {
      settings.useConfig(loadConfig({ ALLAY_CONFIG_TOML: CONFIG }));
    }
  });
});
