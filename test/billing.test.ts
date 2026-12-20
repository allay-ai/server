import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { serve, type Server } from "bun";
import mongoose from "mongoose";
import { APICallError } from "ai";
import { routes } from "../src/application/routes";
import { handleAsk } from "../src/features/ask/ask.controller";
import { handleAskX } from "../src/features/askx/askx.controller";
import { type Billing, createLicense, refreshClaim } from "../src/entities/license/lib/billing";
import { isPrivateAddress, resetChecks } from "../src/entities/license/lib/byok";
import { handleLicense } from "../src/features/billing/license.controller";
import { handleLicenseStars } from "../src/features/billing/stars.controller";
import { Limiter } from "../src/entities/license/lib/limits";
import { allocate, planOf, quotaOf, windowsFor } from "../src/entities/license/lib/plans";
import { handleChat, handleToolResult } from "../src/features/chat/chat.controller";
import { handleHealth } from "../src/features/health/health.controller";
import { finishHandovers, handleUpdate, noticeEndings } from "../src/features/telegram/telegram.bot";
import { book, refundLicense } from "../src/features/billing/payments";
import type { TelegramApi } from "../src/infrastructure/telegram/telegram.client";
import { handleTelegram } from "../src/features/telegram/telegram.controller";
import { dateIn, fill, textsOf } from "../src/features/billing/stars/telegram.texts";
import { handleConsent, handleMemories, handleMemory, handleSession, handleUser } from "../src/features/users/users.controller";
import { type GrantRecord, type LicenseStore, memoryLicenses, mongoLicenses } from "../src/infrastructure/billing/licenses";
import { GrantModel, LicenseModel } from "../src/entities/license/license.model";
import { EMPTY_CONFIG, loadConfig } from "../src/shared/infra/settings/config";
import { settings } from "../src/shared/infra/settings/settings";
import { AUTH, fakeNet, finish, readSse, scripted, testBilling, testDeps, text, toolCall } from "./helpers";

const handlers = {
  handleAsk, handleAskX, handleChat, handleToolResult, handleHealth, handleUser, handleSession, handleConsent, handleMemories, handleMemory, handleLicense, handleLicenseStars, handleTelegram,
};
let server: Server<undefined> | undefined;

/** Response bodies as the tests read them. */
const body = async (response: Response | Promise<Response>): Promise<any> => (await response).json();

beforeEach(() => resetChecks());
afterEach(() => server?.stop(true));

const start = (deps: ReturnType<typeof testDeps>) => {
  server = serve({ port: 0, routes: routes(deps, handlers) });
  return `http://localhost:${server.port}`;
};

/** A license made straight in the store, as `POST /api/v2/license` would: what a BYOK plugin sends as its identity. */
const licensed = async (billing: Billing) => ({ Authorization: `Bearer ${(await createLicense(billing)).license}` });

/** A question; without headers, from a self-hosted backend's own plugin. */
const chat = (base: string, body: object, headers: Record<string, string> = AUTH) =>
  fetch(`${base}/api/v2/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...headers },
    body: JSON.stringify({ user_id: "player-1", player: { name: "Steve" }, message: "hi", server: { id: "srv-1" }, ...body }),
  });

const DAY = 86_400_000;
const T0 = new Date("2026-10-14T10:00:00Z");

/** A fake Bot API: records every call and answers what the bot needs. */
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

const user = (id = 7, language_code = "en") => ({ id, language_code });
const dm = (id = 7) => ({ id, type: "private" });
const message = (text: string, from = user()) => ({ update_id: 1, message: { message_id: 1, from, chat: dm(from.id), text } });

const payment = (plan: string, license: string, charge: string, extra: object = {}) => ({
  update_id: 2,
  message: {
    message_id: 2,
    from: user(),
    chat: dm(),
    successful_payment: {
      currency: "XTR",
      total_amount: planOf(plan)!.stars,
      invoice_payload: `${plan}:${license}`,
      telegram_payment_charge_id: charge,
      ...extra,
    },
  },
});

/** A billing backend with a clock the test moves, a license made through the API, and a fake bot. */
const hosted = async (model = scripted([[...text("Hello."), finish()]]).model) => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  const telegram = fakeTelegram();
  billing.bot.api = telegram.api;
  billing.bot.secret = "s3cret";
  const deps = testDeps(model, { billing });
  const base = start(deps);
  const created = await body(fetch(`${base}/api/v2/license`, { method: "POST", body: JSON.stringify({ name: "§aMoon§rlands  SMP" }) }));
  const code = created.claim_code;
  return {
    billing, telegram, deps, base, created, code,
    auth: { Authorization: `Bearer ${created.license}` },
    tick: (ms: number) => (now = new Date(now.getTime() + ms)),
    pay: async (plan: string, charge: string, extra: object = {}) => {
      await handleUpdate(billing, telegram.api, payment(plan, created.license_id, charge, extra) as any);
    },
  };
};

/** A Stars invoice link through the plugin's route (TASK-10.12): since TASK-10.9 the bot sells nothing itself. */
const stars = (h: Awaited<ReturnType<typeof hosted>>, input: object, headers: Record<string, string> = h.auth) =>
  fetch(`${h.base}/api/v2/license/stars`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(input) });

describe("plans and quotas", () => {
  const grants = (windows: ReturnType<typeof windowsFor>): GrantRecord[] =>
    windows.map((w, i) => ({ ...w, id: `g${i}`, license: "l", spent: 0 }));

  test("a payment during a period adds its money at once and moves the end", () => {
    const month = windowsFor(planOf("month")!, T0, null);
    expect(month).toEqual([{ budget: 3, starts: T0, ends: new Date(T0.getTime() + 30 * DAY) }]);
    const later = new Date(T0.getTime() + 10 * DAY);
    const week = windowsFor(planOf("week")!, later, month[0].ends);
    expect(week[0]).toEqual({ budget: 0.75, starts: later, ends: new Date(T0.getTime() + 37 * DAY) });
    const quota = quotaOf(grants([...month, ...week]), later);
    expect(quota.remaining).toBe(3.75);
    expect(quota.paidUntil).toEqual(new Date(T0.getTime() + 37 * DAY));
  });

  test("a year is one pool for the year, at most two months' budget per 30 days", () => {
    const [year] = grants(windowsFor(planOf("year")!, T0, null));
    expect(year).toMatchObject({ budget: 36, cap: 6, starts: T0, ends: new Date(T0.getTime() + 365 * DAY) });
    const day = new Date(T0.getTime() + DAY);
    expect(quotaOf([year], day)).toMatchObject({ remaining: 6, usedPercent: 0, resetsAt: new Date(T0.getTime() + 30 * DAY) });
    // $4.80 of this 30 days' $6: the tighter share shows.
    const busy = { ...year, spent: 4.8, period: 0, period_spent: 4.8 };
    expect(quotaOf([busy], day)).toMatchObject({ remaining: expect.closeTo(1.2, 6), usedPercent: 80 });
    // Capped: it opens again when the next 30 days begin, with the rest of the year.
    const capped = { ...year, spent: 6.2, period: 0, period_spent: 6.2 };
    expect(quotaOf([capped], day)).toMatchObject({ active: true, remaining: 0, usedPercent: 100, resetsAt: new Date(T0.getTime() + 30 * DAY) });
    expect(quotaOf([capped], new Date(T0.getTime() + 31 * DAY))).toMatchObject({ remaining: 6, usedPercent: 17 });
    // The whole pool spent: only a payment helps.
    const gone = { ...year, spent: 36, period: 11, period_spent: 2 };
    expect(quotaOf([gone], new Date(T0.getTime() + 335 * DAY))).toMatchObject({ remaining: 0, usedPercent: 100, resetsAt: null });
    // Charges say their 30 days, so the count starts over.
    expect(allocate([busy], 0.5, new Date(T0.getTime() + 45 * DAY))).toEqual([{ grant: year.id, usd: 0.5, period: 1 }]);
    expect(allocate([capped], 0.5, day)).toEqual([{ grant: year.id, usd: 0.5, period: 0 }]);
  });

  test("a year bought before 7.0 still refills monthly", () => {
    const old = Array.from({ length: 12 }, (_, i) => ({
      id: `g${i}`, license: "l", budget: 6, spent: i === 0 ? 6.2 : 0,
      starts: new Date(T0.getTime() + i * 30 * DAY), ends: new Date(T0.getTime() + (i + 1) * 30 * DAY),
    }));
    const quota = quotaOf(old, new Date(T0.getTime() + DAY));
    expect(quota).toMatchObject({ active: true, remaining: 0, usedPercent: 100, resetsAt: old[1].starts });
  });

  const countsApart = async (store: LicenseStore) => {
    const grant = await store.grant("l", { budget: 36, starts: T0, ends: new Date(T0.getTime() + 365 * DAY), cap: 6 });
    await store.charge(grant.id, 2, 0);
    await store.charge(grant.id, 1, 0);
    await store.charge(grant.id, 0.5, 1);
    const [kept] = await store.grants("l");
    expect(kept).toMatchObject({ spent: 3.5, period: 1, period_spent: 0.5 });
    // A late charge for earlier 30 days counts in the year, never in these 30 days.
    await store.charge(grant.id, 0.25, 0);
    expect((await store.grants("l"))[0]).toMatchObject({ spent: 3.75, period: 1, period_spent: 0.5 });
  };

  test("the store counts a capped window's 30 days apart", () => countsApart(memoryLicenses()));

  const MONGODB = process.env.ALLAY_TEST_MONGODB;
  if (MONGODB) {
    test("MongoDB counts a capped window's 30 days apart in one update", async () => {
      await mongoose.connect(MONGODB);
      try {
        await GrantModel.syncIndexes();
        await countsApart(mongoLicenses);
      } finally {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
      }
    });
  }

  /** A hand-over waits on the license until it's due, and clearing it takes it off the list (TASK-10.11). */
  const keepsHandovers = async (store: LicenseStore) => {
    await store.create({ id: "h1", secret_hash: "x", created_at: T0, renews: false, telegram_user_id: 7 });
    await store.create({ id: "h2", secret_hash: "x", created_at: T0, renews: false });
    await store.update("h1", { handover: { to: 8, chat: 8, language: "ru", at: T0 } });
    expect(await store.handoversDue(new Date(T0.getTime() - 1))).toEqual([]);
    const due = await store.handoversDue(T0);
    expect(due.map((l) => [l.id, l.handover])).toEqual([["h1", { to: 8, chat: 8, language: "ru", at: T0 }]]);
    await store.update("h1", { telegram_user_id: 8, handover: undefined });
    expect(await store.handoversDue(new Date(T0.getTime() + DAY))).toEqual([]);
    expect(await store.get("h1")).toMatchObject({ telegram_user_id: 8 });
    expect((await store.get("h1"))!.handover).toBeUndefined();
  };

  test("the store keeps a hand-over until it's cleared", () => keepsHandovers(memoryLicenses()));
  if (MONGODB) {
    test("MongoDB keeps a hand-over until it's cleared", async () => {
      await mongoose.connect(MONGODB);
      try {
        await LicenseModel.syncIndexes();
        await keepsHandovers(mongoLicenses);
      } finally {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
      }
    });
  }

  /** Paid plans' windows that end soon, without trials, top-ups, or budgets given by hand (TASK-10.9). */
  const findsEndings = async (store: LicenseStore) => {
    const window = (extra: object) => ({ budget: 1, starts: T0, ends: new Date(T0.getTime() + 2 * DAY), ...extra });
    await store.pay({ charge_id: "e1", license: "l1", plan: "week", stars: 150, at: T0, recurring: false }, [window({})]);
    await store.pay({ charge_id: "e2", license: "l2", plan: "week", stars: 150, at: T0, recurring: false }, [window({ ends: new Date(T0.getTime() + 9 * DAY) })]);
    await store.pay({ charge_id: "e3", license: "l3", plan: "topup", stars: 250, at: T0, recurring: false }, [window({ topup: true })]);
    await store.grant("l4", window({}));
    await store.grant("l5", window({ trial: true }));
    const found = await store.endingGrants(T0, new Date(T0.getTime() + 3 * DAY));
    expect(found.map((g) => g.license)).toEqual(["l1"]);
    expect(await store.endingGrants(new Date(T0.getTime() + 2 * DAY + 1), new Date(T0.getTime() + 3 * DAY))).toEqual([]);
  };

  test("the store finds paid plans that end soon", () => findsEndings(memoryLicenses()));
  if (MONGODB) {
    test("MongoDB finds paid plans that end soon", async () => {
      await mongoose.connect(MONGODB);
      try {
        await GrantModel.syncIndexes();
        await findsEndings(mongoLicenses);
      } finally {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
      }
    });
  }

  test("costs go to the window that ends first, and an overshoot still lands", () => {
    const g: GrantRecord[] = [
      { id: "late", license: "l", budget: 3, spent: 0, starts: T0, ends: new Date(T0.getTime() + 30 * DAY) },
      { id: "soon", license: "l", budget: 0.75, spent: 0.7, starts: T0, ends: new Date(T0.getTime() + 7 * DAY) },
    ];
    expect(allocate(g, 0.1, T0)).toEqual([{ grant: "soon", usd: expect.closeTo(0.05, 6) }, { grant: "late", usd: expect.closeTo(0.05, 6) }]);
    const spent = g.map((x) => ({ ...x, spent: x.budget }));
    expect(allocate(spent, 0.01, T0)).toEqual([{ grant: "soon", usd: 0.01 }]);
  });

  test("the limiter counts per window, frees slots, and says when to come back", () => {
    const limiter = new Limiter([{ ms: 60_000, max: 2 }], 1);
    const first = limiter.take("a", 0);
    expect(first.ok).toBe(true);
    expect(limiter.take("a", 1)).toEqual({ ok: false, retryAfter: 5 });
    if (first.ok) first.release();
    expect(limiter.take("a", 2).ok).toBe(true);
    expect(limiter.take("a", 3)).toEqual({ ok: false, retryAfter: 60 });
    expect(limiter.take("b", 3).ok).toBe(true);
  });

  test("private addresses are refused, public ones pass", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700::1111"]) expect(isPrivateAddress(ip)).toBe(false);
  });
});

describe("licenses", () => {
  test("a self-hosted backend needs no license and says so", async () => {
    const deps = testDeps(scripted([[...text("Hi."), finish()]]).model);
    const base = start(deps);
    expect(await body(fetch(`${base}/api/v2/license`, { method: "POST" }))).toEqual({ billing: false });
    expect((await body(fetch(`${base}/api/health`))).billing).toBe(false);
    const events = await readSse(await chat(base, {}));
    expect(events.at(-1)!.event).toBe("done");
  });

  test("a new license has a secret, a claim code, and a payment link; its status shows nothing paid", async () => {
    const h = await hosted();
    expect(h.created.license).toMatch(/^[A-Za-z0-9]+\.[A-Za-z0-9_-]{40,}$/);
    // Since 7.0 the link opens the site's pay page; PAY_ON_SITE off keeps the bot.
    expect(h.created.pay_url).toBe(`https://allay.chat/pay/${h.code}/`);
    process.env.PAY_ON_SITE = "0";
    try {
      expect((await body(fetch(`${h.base}/api/v2/license`, { method: "POST", headers: h.auth }))).pay_url).toStartWith("https://t.me/allay_test_bot?start=");
    } finally {
      delete process.env.PAY_ON_SITE;
    }
    expect((await h.billing.licenses.get(h.created.license_id))!.name).toBe("Moonlands SMP");
    // Only a digest of the secret is kept.
    expect(JSON.stringify(await h.billing.licenses.get(h.created.license_id))).not.toContain(h.created.license.split(".")[1]);
    const status = await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }));
    expect(status).toMatchObject({ billing: true, linked: false, active: false, plan: null, paid_until: null, renews: false, quota: { used_percent: 0, resets_at: null } });

    const again = await body(fetch(`${h.base}/api/v2/license`, { method: "POST", headers: h.auth }));
    expect(again.license).toBeUndefined();
    expect(again.claim_code).not.toBe(h.code);
    const wrong = await fetch(`${h.base}/api/v2/license`, { headers: { Authorization: `Bearer ${h.created.license_id}.nope` } });
    expect(wrong.status).toBe(401);
    expect((await body(wrong)).error.code).toBe("LICENSE_INVALID");
  });

  test("new licenses count per client address, read from a trusted proxy only", async () => {
    const billing = testBilling({ enabled: true });
    const base = start(testDeps(scripted([]).model, { billing }));
    const make = (forwarded: string) => fetch(`${base}/api/v2/license`, { method: "POST", headers: { "X-Forwarded-For": forwarded } });
    // Nobody is trusted: the header is the client's own word, and every request counts against the peer.
    for (let i = 0; i < 5; i++) expect((await make(`203.0.113.${i}`)).status).toBe(200);
    expect((await make("203.0.113.99")).status).toBe(429);

    process.env.TRUSTED_PROXIES = "127.0.0.1, ::1";
    try {
      const behind = start(testDeps(scripted([]).model, { billing: testBilling({ enabled: true }) }));
      const via = (forwarded: string) => fetch(`${behind}/api/v2/license`, { method: "POST", headers: { "X-Forwarded-For": forwarded } });
      for (let i = 0; i < 5; i++) expect((await via("198.51.100.7")).status).toBe(200);
      expect((await via("198.51.100.7")).status).toBe(429);
      // Behind the proxy, another client has its own count; a value the client put first doesn't fool it.
      expect((await via("198.51.100.8")).status).toBe(200);
      expect((await via("198.51.100.7, 198.51.100.9")).status).toBe(200);
      expect((await via("198.51.100.9, 198.51.100.7")).status).toBe(429);
    } finally {
      delete process.env.TRUSTED_PROXIES;
    }
  });

  test("without a bot there are no payment links", async () => {
    const billing = testBilling({ enabled: true });
    billing.bot.username = undefined;
    const base = start(testDeps(scripted([]).model, { billing }));
    const response = await fetch(`${base}/api/v2/license`, { method: "POST" });
    expect(response.status).toBe(503);
    expect((await body(response)).error.code).toBe("BILLING_UNAVAILABLE");
  });
});

describe("the subscription gate", () => {
  test("no license, an unpaid one without trials, then a paid one: each gets its answer", async () => {
    const h = await hosted();
    const none = await chat(h.base, {}, {});
    expect(none.status).toBe(401);
    expect((await body(none)).error.code).toBe("LICENSE_REQUIRED");
    process.env.TRIAL_BUDGET = "0";
    try {
      const unpaid = await chat(h.base, {}, h.auth);
      expect((await body(unpaid)).error.code).toBe("SUBSCRIPTION_INACTIVE");
    } finally {
      delete process.env.TRIAL_BUDGET;
    }

    await h.pay("week", "charge-1");
    const events = await readSse(await chat(h.base, {}, h.auth));
    expect(events.at(-1)!.event).toBe("done");
    const status = await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }));
    expect(status).toMatchObject({ active: true, plan: "week", paid_until: new Date(T0.getTime() + 7 * DAY).toISOString() });
    expect(status.last_payment_at).toBe(T0.toISOString());
  });

  test("hosted runs ignore the plugin's model and charge what the run cost, search included", async () => {
    const { model } = scripted([
      [toolCall("search_web", { query: "26.3" }), finish("tool-calls")],
      [...text("Copper golems."), finish()],
    ]);
    const h = await hosted(model);
    await h.pay("week", "charge-1");
    await readSse(await chat(h.base, { provider: { model: "gpt-ultra", base_url: "https://example.com" } }, h.auth));
    expect(h.deps.lastProvider).toBeUndefined();
    expect(h.deps.lastModel).toBeUndefined();
    await Bun.sleep(20);
    const [grant] = await h.billing.licenses.grants(h.created.license_id);
    // Two model steps at $0.0005 and a search at $0.002.
    expect(grant.spent).toBeCloseTo(0.003, 6);
  });

  test("a used-up week waits for a payment; a used-up year month says when it refills", async () => {
    const h = await hosted();
    await h.pay("week", "charge-1");
    const [week] = await h.billing.licenses.grants(h.created.license_id);
    await h.billing.licenses.charge(week.id, 0.75);
    const spent = await chat(h.base, {}, h.auth);
    expect(spent.status).toBe(402);
    const refusal = await body(spent);
    expect(refusal.error.code).toBe("QUOTA_EXCEEDED");
    expect(refusal.error.resets_at).toBeUndefined();

    await h.pay("year", "charge-2");
    const year = (await h.billing.licenses.grants(h.created.license_id)).filter((g) => g.payment === "charge-2");
    expect(year).toHaveLength(1);
    await h.billing.licenses.charge(year[0].id, 6, 0);
    const waiting = await body(chat(h.base, {}, h.auth));
    expect(waiting.error.code).toBe("QUOTA_EXCEEDED");
    expect(waiting.error.resets_at).toBe(new Date(year[0].starts.getTime() + 30 * DAY).toISOString());
    h.tick(31 * DAY);
    expect((await readSse(await chat(h.base, {}, h.auth))).at(-1)!.event).toBe("done");
  });

  test("the period ends", async () => {
    const h = await hosted();
    await h.pay("week", "charge-1");
    h.tick(8 * DAY);
    expect((await body(chat(h.base, {}, h.auth))).error.code).toBe("SUBSCRIPTION_INACTIVE");
  });

  test("v1 endpoints need a license or a key too", async () => {
    const h = await hosted();
    const response = await fetch(`${h.base}/api/ask`, { method: "POST", body: JSON.stringify({ question: "hi" }) });
    expect(response.status).toBe(401);
    expect((await body(response)).code).toBe("LICENSE_REQUIRED");
  });
});

describe("bring your own key", () => {
  const catalog = {
    "https://openrouter.ai/api/v1/models": () =>
      Response.json({
        data: [
          { id: "openai/gpt-6-luna", supported_parameters: ["tools", "reasoning"] },
          { id: "~anthropic/claude-haiku-latest", supported_parameters: ["tools", "reasoning"] },
          { id: "perplexity/sonar", supported_parameters: ["web_search_options"] },
          { id: "some/no-tools", supported_parameters: ["temperature"] },
        ],
      }),
  };

  test("the run uses the server's key, base URL, and model, and offers no search without a search model", async () => {
    const { model, offered } = scripted([[...text("Hi."), finish()]]);
    const deps = testDeps(model, { billing: testBilling({ enabled: true, net: fakeNet(catalog) }) });
    const base = start(deps);
    const events = await readSse(
      await chat(base, { provider: { base_url: "https://api.example.com/v1", model: "llama-4" }, tools: ["get_world"] }, { ...(await licensed(deps.billing)), "X-Provider-Key": "sk-own-key-123456" }),
    );
    expect(events.at(-1)!.event).toBe("done");
    expect(deps.lastProvider).toMatchObject({ baseURL: "https://api.example.com/v1", apiKey: "sk-own-key-123456", model: "llama-4", searchModel: undefined });
    // Its requests go through the guard that checks every address and refuses redirects.
    expect(typeof (deps.lastProvider as { fetch?: unknown }).fetch).toBe("function");
    expect(offered[0]).not.toContain("search_web");
    expect(offered[0]).toContain("get_world");
  });

  test("the v1 header still works, as OpenRouter with the backend's models and search", async () => {
    const { model, offered } = scripted([[...text("Hi."), finish()]]);
    const deps = testDeps(model, { billing: testBilling({ enabled: true, net: fakeNet(catalog) }) });
    const base = start(deps);
    await readSse(await chat(base, {}, { ...(await licensed(deps.billing)), "X-OpenRouter-Token": "sk-or-old-header-1" }));
    expect(deps.lastProvider).toMatchObject({ baseURL: "https://openrouter.ai/api/v1", apiKey: "sk-or-old-header-1", model: "~anthropic/claude-haiku-latest" });
    expect(offered[0]).toContain("search_web");
  });

  const refusedWith = async (block: object, net = fakeNet(catalog), key = "sk-or-v1-abcdef123456") => {
    const deps = testDeps(scripted([[...text("Hi."), finish()]]).model, { billing: testBilling({ enabled: true, net }) });
    const response = await chat(start(deps), { provider: block }, { ...(await licensed(deps.billing)), "X-Provider-Key": key });
    return { status: response.status, error: (await body(response)).error };
  };

  test("a backend with billing on refuses http and private addresses", async () => {
    expect((await refusedWith({ base_url: "http://api.example.com/v1", model: "m" })).error.code).toBe("PROVIDER_URL_REJECTED");
    expect((await refusedWith({ base_url: "https://redis.internal/v1", model: "m" })).error.code).toBe("PROVIDER_URL_REJECTED");
    expect((await refusedWith({ base_url: "https://169.254.169.254/v1", model: "m" })).error.code).toBe("PROVIDER_URL_REJECTED");
  });

  test("OpenRouter: a refused key, an unknown model, and a model without tools each get their code", async () => {
    const net = fakeNet({ ...catalog, "https://openrouter.ai/api/v1/key": () => new Response("{}", { status: 401 }) });
    expect(await refusedWith({ model: "openai/gpt-6-luna" }, net)).toMatchObject({ status: 401, error: { code: "PROVIDER_AUTH_FAILED" } });
    resetChecks();
    expect((await refusedWith({ model: "nobody/nothing" })).error.code).toBe("MODEL_NOT_FOUND");
    expect((await refusedWith({ model: "some/no-tools" })).error.code).toBe("MODEL_NO_TOOLS");
    expect((await refusedWith({ model: "openai/gpt-6-luna", search_model: "perplexity/nope" })).error.code).toBe("MODEL_NOT_FOUND");
  });

  test("another API: its /models answers for the key and the model", async () => {
    const net = fakeNet({ "https://api.example.com/v1/models": () => Response.json({ data: [{ id: "llama-4" }] }) });
    expect((await refusedWith({ base_url: "https://api.example.com/v1", model: "gpt-9" }, net)).error.code).toBe("MODEL_NOT_FOUND");
    expect((await refusedWith({ base_url: "https://api.example.com/v1" }, net)).error.code).toBe("MODEL_NOT_FOUND");
  });

  test("a provider's error mid-run gets a clear code and never shows the key", async () => {
    const key = "sk-secret-key-0123456789";
    const failing = scripted([]).model;
    failing.doStream = async () => {
      throw new APICallError({
        message: `Incorrect API key provided: ${key}`,
        url: "https://api.example.com/v1/chat/completions",
        requestBodyValues: {},
        statusCode: 401,
        isRetryable: false,
      });
    };
    const deps = testDeps(failing, { billing: testBilling({ enabled: true }) });
    const base = start(deps);
    const events = await readSse(await chat(base, { provider: { base_url: "https://api.example.com/v1", model: "m" } }, { ...(await licensed(deps.billing)), "X-Provider-Key": key }));
    const error = events.find((e) => e.event === "error")!;
    expect(error.data.code).toBe("PROVIDER_AUTH_FAILED");
    expect(JSON.stringify(events)).not.toContain(key);
  });

  test("a server gets 20 questions a minute, counted by its license, not by what the body claims", async () => {
    const deps = testDeps(scripted([[...text("Hi."), finish()]]).model, { billing: testBilling({ enabled: true, net: fakeNet(catalog) }) });
    const base = start(deps);
    const headers = { ...(await licensed(deps.billing)), "X-Provider-Key": "sk-or-v1-abcdef123456" };
    for (let i = 0; i < 20; i++) await readSse(await chat(base, {}, headers));
    const response = await chat(base, {}, headers);
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeTruthy();
    expect((await body(response)).error).toMatchObject({ code: "RATE_LIMITED", retry_after: expect.any(Number) });
    // Another server id in the body changes nothing: before 6.0 it was a fresh count for the asking.
    expect((await chat(base, { server: { id: "srv-2" } }, headers)).status).toBe(429);
    // Another license is another server, with its own count.
    expect((await chat(base, {}, { ...(await licensed(deps.billing)), "X-Provider-Key": "sk-or-v1-abcdef123456" })).status).toBe(200);
  });

  test("a key alone identifies nobody: without a license a hosted backend refuses it", async () => {
    const deps = testDeps(scripted([[...text("Hi."), finish()]]).model, { billing: testBilling({ enabled: true, net: fakeNet(catalog) }) });
    const response = await chat(start(deps), {}, { "X-Provider-Key": "sk-or-v1-abcdef123456" });
    expect(response.status).toBe(401);
    expect((await body(response)).error.code).toBe("LICENSE_REQUIRED");
  });

  test("a blocked server can't ask with its own key either", async () => {
    const deps = testDeps(scripted([[...text("Hi."), finish()]]).model, { billing: testBilling({ enabled: true, net: fakeNet(catalog) }) });
    const made = await createLicense(deps.billing);
    await deps.billing.licenses.update(made.license_id, { blocked_at: new Date() });
    const response = await chat(start(deps), {}, { Authorization: `Bearer ${made.license}`, "X-Provider-Key": "sk-or-v1-abcdef123456" });
    expect((await body(response)).error.code).toBe("SUBSCRIPTION_INACTIVE");
  });

  test("free servers together never take more than BYOK_ACTIVE_RUNS slots", () => {
    const deps = testDeps(scripted([]).model, { billing: testBilling({ enabled: true }) });
    const total = deps.billing.limits.byokTotal;
    const taken = Array.from({ length: 100 }, () => total.take("all"));
    expect(taken.every((t) => t.ok)).toBe(true);
    expect(total.take("all").ok).toBe(false);
    if (taken[0].ok) taken[0].release();
    expect(total.take("all").ok).toBe(true);
  });

  test("a self-hosted backend takes any URL and has no limits", async () => {
    const deps = testDeps(scripted([[...text("Hi."), finish()]]).model, { billing: testBilling({ enabled: false }) });
    const base = start(deps);
    const events = await readSse(await chat(base, { provider: { base_url: "http://localhost:11434/v1", model: "qwen3" } }, { ...AUTH, "X-Provider-Key": "ollama-local-key" }));
    expect(events.at(-1)!.event).toBe("done");
    expect(deps.lastProvider).toMatchObject({ baseURL: "http://localhost:11434/v1" });
    expect(deps.lastModel).toBeUndefined();
  });

  test("a self-hosted backend without a key runs the plugin's model on its own key", async () => {
    const { model } = scripted([[...text("Hi."), finish()]]);
    const deps = testDeps(model, { billing: testBilling({ enabled: false }) });
    const base = start(deps);
    await readSse(await chat(base, { provider: { model: "anthropic/claude-vip", base_url: "https://example.com" } }));
    expect(deps.lastProvider).toBeUndefined();
    expect(deps.lastModel).toBe("anthropic/claude-vip");
    await readSse(await chat(base, {}));
    expect(deps.lastModel).toBeUndefined();
  });
});

describe("Solo licenses", () => {
  /** A hosted backend whose license came from a player's own game, while Solo plans are on. */
  const solo = async () => {
    process.env.SOLO_PLANS = "true";
    const h = await hosted();
    const made = await body(fetch(`${h.base}/api/v2/license`, { method: "POST", body: JSON.stringify({ name: "Steve", loader: "fabric", side: "client" }) }));
    return { ...h, made, soloAuth: { Authorization: `Bearer ${made.license}` } };
  };
  afterEach(() => delete process.env.SOLO_PLANS);

  test("a license from a player's game is Solo only while Solo plans are on; one from a server never", async () => {
    const h = await solo();
    expect((await h.billing.licenses.get(h.made.license_id))!.kind).toBe("solo");
    expect((await h.billing.licenses.get(h.created.license_id))!.kind).toBeUndefined();
    expect(await body(fetch(`${h.base}/api/v2/license`, { headers: h.soloAuth }))).toMatchObject({ kind: "solo", bound: false });
    expect(await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }))).toMatchObject({ kind: "server" });
    delete process.env.SOLO_PLANS;
    const later = await body(fetch(`${h.base}/api/v2/license`, { method: "POST", body: JSON.stringify({ side: "integrated" }) }));
    expect((await h.billing.licenses.get(later.license_id))!.kind).toBeUndefined();
  });

  test("the first player takes a Solo license; anyone else is refused before anything runs", async () => {
    const h = await solo();
    await h.billing.licenses.grant(h.made.license_id, { budget: 1, starts: T0, ends: new Date(T0.getTime() + 7 * DAY) });
    const first = await readSse(await chat(h.base, { user_id: "player-1" }, h.soloAuth));
    expect(first.at(-1)!.event).toBe("done");
    const license = (await h.billing.licenses.get(h.made.license_id))!;
    // The license keeps the player by pseudonym, never by id.
    expect(license.player).toMatch(/^p_[0-9a-f]{20}$/);
    expect(license.player_bound_at).toEqual(T0);
    const other = await chat(h.base, { user_id: "player-2" }, h.soloAuth);
    expect(other.status).toBe(403);
    expect((await body(other)).error.code).toBe("SOLO_PLAYER_TAKEN");
    const v1 = await fetch(`${h.base}/api/ask`, { method: "POST", headers: h.soloAuth, body: JSON.stringify({ question: "hi", user_id: "player-3" }) });
    expect((await body(v1)).code).toBe("SOLO_PLAYER_TAKEN");
    expect((await readSse(await chat(h.base, { user_id: "player-1" }, h.soloAuth))).at(-1)!.event).toBe("done");
    // A server's license answers everyone, as before.
    await h.pay("week", "charge-1");
    expect((await readSse(await chat(h.base, { user_id: "player-2" }, h.auth))).at(-1)!.event).toBe("done");
  });

  test("a Solo license pays Solo plans only, and its payer hands it to another player once a while in the bot", async () => {
    const h = await solo();
    const code = h.made.claim_code;
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${code}`) as any);
    const id = h.made.license_id;
    const callback = (data: string) =>
      handleUpdate(h.billing, h.telegram.api, { update_id: 3, callback_query: { id: "cb", from: user(), message: { chat: { id: 7 } }, data } } as any);
    // A server's plan isn't for sale to it: no link, and the pre-checkout refuses one too.
    expect((await stars(h, { plan: "week" }, h.soloAuth)).status).toBe(409);
    await handleUpdate(h.billing, h.telegram.api, {
      update_id: 4,
      pre_checkout_query: { id: "pc", from: user(), currency: "XTR", total_amount: planOf("week")!.stars, invoice_payload: `week:${id}` },
    } as any);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: false });
    expect((await stars(h, { plan: "solo_month" }, h.soloAuth)).status).toBe(200);
    expect(h.telegram.last("createInvoiceLink")).toMatchObject({ prices: [{ amount: planOf("solo_month")!.stars }], subscription_period: 2592000 });
    await handleUpdate(h.billing, h.telegram.api, payment("solo_week", id, "charge-s") as any);

    await h.billing.licenses.bind(id, "p_00000000000000000000", T0);
    await handleUpdate(h.billing, h.telegram.api, message("/status") as any);
    const buttons = h.telegram.last("sendMessage").reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
    expect(buttons).toContain(`release:${id}`);
    await callback(`release:${id}`);
    expect((await h.billing.licenses.get(id))!.player).toBeUndefined();
    await h.billing.licenses.bind(id, "p_11111111111111111111", T0);
    // Within SOLO_RELEASE_DAYS the bot says when it may again, and keeps the player.
    await callback(`release:${id}`);
    expect((await h.billing.licenses.get(id))!.player).toBe("p_11111111111111111111");
    h.tick(31 * DAY);
    await callback(`release:${id}`);
    expect((await h.billing.licenses.get(id))!.player).toBeUndefined();
  });
});

describe("the Telegram bot", () => {
  test("a claim code ties the server to the account and points to the server panel, for as long as it lasts", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    const license = (await h.billing.licenses.get(h.created.license_id))!;
    expect(license).toMatchObject({ telegram_user_id: 7, telegram_chat_id: 7, language: "en" });
    const sent = h.telegram.calls.filter((c) => c.method === "sendMessage");
    expect(sent[0].params.text).toContain("Moonlands SMP");
    // Since TASK-10.9 the bot sells nothing: the one message opens the server panel by the same code.
    expect(sent).toHaveLength(1);
    expect(sent[0].params.reply_markup.inline_keyboard).toEqual([[{ text: "Open the server panel", url: `https://allay.chat/pay/${h.code}/` }]]);
    // Since 7.0 opening it doesn't use it up: the site's pay page reads the same code, and the same account may come back.
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    expect(h.telegram.last("sendMessage").text).toContain("Moonlands SMP");
    // A code past its 24 hours does nothing.
    await h.billing.licenses.update(license.id, { claim_expires: new Date(h.billing.now().getTime() - 1000) });
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`, user(8, "ru")) as any);
    expect(h.telegram.last("sendMessage").text).toContain("устарела");
    expect((await h.billing.licenses.get(license.id))!.telegram_user_id).toBe(7);
    expect((await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }))).linked).toBe(true);
  });

  test("paying: a Stars invoice by link, a subscription for the month, a pre-checkout check, and the credit", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    const callback = (data: string, from = user()) =>
      handleUpdate(h.billing, h.telegram.api, { update_id: 3, callback_query: { id: "cb", from, message: { chat: { id: from.id } }, data } } as any);

    expect((await body(stars(h, { plan: "month" }))).url).toStartWith("https://t.me/$invoice");
    const invoice = h.telegram.last("createInvoiceLink");
    expect(invoice).toMatchObject({ currency: "XTR", prices: [{ amount: 500 }], payload: `month:${h.created.license_id}`, subscription_period: 2592000 });
    await stars(h, { plan: "week" });
    expect(h.telegram.last("createInvoiceLink").subscription_period).toBeUndefined();

    // Someone else's button does nothing.
    await callback(`stop:${h.created.license_id}`, user(9));
    expect(h.telegram.last("answerCallbackQuery")).toMatchObject({ show_alert: true });

    const preCheckout = (amount: number) =>
      handleUpdate(h.billing, h.telegram.api, {
        update_id: 4,
        pre_checkout_query: { id: "pc", from: user(), currency: "XTR", total_amount: amount, invoice_payload: `month:${h.created.license_id}` },
      } as any);
    await preCheckout(500);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
    await preCheckout(1);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: false });

    await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
    await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
    expect(await h.billing.licenses.grants(h.created.license_id)).toHaveLength(1);
    expect(h.telegram.last("sendMessage").text).toContain("Thank you");
    const status = await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }));
    expect(status).toMatchObject({ active: true, plan: "month", renews: true, quota: { used_percent: 0 } });

    // A renewal adds a month.
    h.tick(29 * DAY);
    await h.pay("month", "charge-2", { is_recurring: true });
    expect(h.telegram.last("sendMessage").text).toContain("renewed");
    const renewed = await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }));
    expect(renewed.paid_until).toBe(new Date(T0.getTime() + 60 * DAY).toISOString());

    // Stopping renewal goes to Telegram with the first charge of the subscription.
    await callback(`stop:${h.created.license_id}`);
    expect(h.telegram.last("editUserStarSubscription")).toEqual({ user_id: 7, telegram_payment_charge_id: "charge-1", is_canceled: true });
    expect((await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }))).renews).toBe(false);
  });

  test("/status lists the servers; /refund works for admins only and closes what was paid", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await h.pay("week", "charge-1");
    await handleUpdate(h.billing, h.telegram.api, message("/status") as any);
    // One server opens as its card.
    expect(h.telegram.last("sendMessage").text).toStartWith("Moonlands SMP");
    expect(h.telegram.last("sendMessage").text).toContain("🟢 Active until");

    await handleUpdate(h.billing, h.telegram.api, message("/refund charge-1") as any);
    expect(h.telegram.last("refundStarPayment")).toBeUndefined();
    await handleUpdate(h.billing, h.telegram.api, message("/refund charge-1", user(42)) as any);
    expect(h.telegram.last("refundStarPayment")).toEqual({ user_id: 7, telegram_payment_charge_id: "charge-1" });
    expect(await h.billing.licenses.grants(h.created.license_id)).toHaveLength(0);
    expect((await body(chat(h.base, {}, h.auth))).error.code).toBe("SUBSCRIPTION_INACTIVE");
  });

  test("a revoked license's key, claim code, status line, and invoices stop working", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await h.pay("week", "charge-1");
    const license = (await h.billing.licenses.get(h.created.license_id))!;
    const done = await refundLicense(h.billing, license);
    expect(done).toEqual({ stars: planOf("week")!.stars!, payments: 1 });
    expect(h.telegram.last("sendMessage").text).toContain("revoked");

    expect((await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }))).error.code).toBe("LICENSE_INVALID");
    expect((await body(chat(h.base, {}, h.auth))).error.code).toBe("LICENSE_INVALID");
    await handleUpdate(h.billing, h.telegram.api, message("/status") as any);
    expect(h.telegram.last("sendMessage").text).not.toContain("Moonlands SMP");
    await handleUpdate(h.billing, h.telegram.api, {
      update_id: 5,
      pre_checkout_query: { id: "pc", from: user(), currency: "XTR", total_amount: planOf("week")!.stars, invoice_payload: `week:${license.id}` },
    } as any);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: false });
  });

  test("a payment that didn't reach the books comes again and counts once", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    // The database goes away while the payment's windows are written: MongoDB's store takes its mark back then, so
    // the books hold nothing that counted.
    const pay = h.billing.licenses.pay.bind(h.billing.licenses);
    let broken = true;
    h.billing.licenses.pay = async (record, windows) => {
      if (!broken) return pay(record, windows);
      broken = false;
      throw new Error("MongoDB went away");
    };
    const deliver = () =>
      fetch(`${h.base}/api/telegram/webhook`, {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": "s3cret" },
        body: JSON.stringify(payment("week", h.created.license_id, "charge-1")),
      });
    // Telegram hears a failure, so it delivers the payment again.
    expect((await deliver()).status).toBe(500);
    expect(await h.billing.licenses.grants(h.created.license_id)).toHaveLength(0);
    expect((await deliver()).status).toBe(200);
    expect(await h.billing.licenses.grants(h.created.license_id)).toHaveLength(1);
    expect(h.telegram.last("sendMessage").text).toContain("Thank you");
    expect((await deliver()).status).toBe(200);
    expect(await h.billing.licenses.grants(h.created.license_id)).toHaveLength(1);
  });

  test("no second subscription to the plan that renews: Telegram would charge both; another plan is a switch", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    const press = (data: string) =>
      handleUpdate(h.billing, h.telegram.api, { update_id: 3, callback_query: { id: "cb", from: user(), message: { chat: { id: 7 } }, data } } as any);
    const id = h.created.license_id;

    await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
    const invoices = h.telegram.calls.filter((c) => c.method === "createInvoiceLink").length;
    expect((await body(stars(h, { plan: "month" }))).error.code).toBe("PLAN_UNAVAILABLE");
    expect(h.telegram.calls.filter((c) => c.method === "createInvoiceLink")).toHaveLength(invoices);
    expect((await stars(h, { plan: "week" })).status).toBe(200);

    // Once renewal stops, a new subscription is for sale again.
    await press(`stop:${id}`);
    expect((await stars(h, { plan: "month" })).status).toBe(200);
  });

  test("a switch in Stars: the new plan starts today with the old one's worth as a bonus, and the old renewal stops (TASK-10.5)", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    const id = h.created.license_id;
    const press = (data: string) =>
      handleUpdate(h.billing, h.telegram.api, { update_id: 3, callback_query: { id: "cb", from: user(), message: { chat: { id: 7 } }, data } } as any);
    await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
    h.tick(10 * DAY);
    const [month] = await h.billing.licenses.grants(id);
    await h.billing.licenses.charge(month!.id, 2);

    await stars(h, { plan: "advanced_month" });
    expect(h.telegram.last("createInvoiceLink")).toMatchObject({ payload: `advanced_month:${id}`, currency: "XTR", subscription_period: 2_592_000 });
    await handleUpdate(h.billing, h.telegram.api, {
      update_id: 4,
      pre_checkout_query: { id: "pc", from: user(), currency: "XTR", total_amount: 1200, invoice_payload: `advanced_month:${id}` },
    } as any);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
    await h.pay("advanced_month", "charge-2", { is_recurring: true, is_first_recurring: true });

    expect(h.telegram.last("editUserStarSubscription")).toEqual({ user_id: 7, telegram_payment_charge_id: "charge-1", is_canceled: true });
    expect(await h.billing.licenses.get(id)).toMatchObject({ plan: "advanced_month", renews: true, subscription_charge_id: "charge-2" });
    const windows = await h.billing.licenses.grants(id);
    const now = h.billing.now();
    expect(windows.find((g) => g.payment === "charge-1")!.ends).toEqual(now);
    const open = windows.filter((g) => g.ends > now);
    // min(20/30, 1/3) of 500 Stars buys $1.11 of Advanced at 1200 Stars for $8, until the new month's end.
    expect(open.map((g) => [g.budget, g.tier, g.ends.getTime() - now.getTime(), g.bonus_from ?? null])).toEqual([
      [8, "advanced", 30 * DAY, null],
      [expect.closeTo((500 / 3 / 1200) * 8, 6), "advanced", 30 * DAY, ["charge-1"]],
    ]);
    const answer = await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }));
    expect(answer).toMatchObject({ plan: "advanced_month", tier: "advanced", bonus_percent: 14, renews: true, method: "stars" });
    expect(answer.quota.used_percent).toBe(0);
    // The plan that renews now isn't sold twice; Basic's month is a switch again.
    expect((await stars(h, { plan: "month" })).status).toBe(200);
    expect((await stars(h, { plan: "advanced_month" })).status).toBe(409);
  });

  describe("another account opens a fresh code (TASK-10.11)", () => {
    /** A server paid by subscription from account 7; account 8 opens a newer code from /allay link. */
    const paidBy7 = async () => {
      const h = await hosted();
      await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
      await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
      const again = await body(fetch(`${h.base}/api/v2/license`, { method: "POST", headers: h.auth }));
      await handleUpdate(h.billing, h.telegram.api, message(`/start ${again.claim_code}`, user(8)) as any);
      const id: string = h.created.license_id;
      const press = (data: string, from = user(8)) =>
        handleUpdate(h.billing, h.telegram.api, { update_id: 5, callback_query: { id: "cb", from, message: { chat: { id: from.id } }, data } } as any);
      const to = (chat: number) => h.telegram.calls.filter((c) => c.method === "sendMessage" && c.params.chat_id === chat).map((c) => c.params);
      return { ...h, id, press, to };
    };

    test("it only sees the server and may ask; nothing of the payer's stops", async () => {
      const h = await paidBy7();
      const seen = h.to(8).at(-1)!;
      expect(seen.text).toContain("Moonlands SMP");
      expect(seen.text).toContain("managed in this bot by another Telegram account");
      expect(seen.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual([`handask:${h.id}`]);
      expect(h.telegram.calls.some((c) => c.method === "editUserStarSubscription")).toBe(false);
      expect(await h.billing.licenses.get(h.id)).toMatchObject({ telegram_user_id: 7, renews: true, subscription_charge_id: "charge-1" });
      expect(h.to(7).some((m) => m.text.includes("another Telegram account"))).toBe(false);
      // The server isn't the new account's: no card, no stopping, no resuming.
      await h.press(`stop:${h.id}`);
      expect(h.telegram.last("answerCallbackQuery")).toMatchObject({ text: "This server is linked to another Telegram account.", show_alert: true });
      expect(h.telegram.calls.some((c) => c.method === "editUserStarSubscription")).toBe(false);
    });

    test("the payer agrees: the server moves, what was paid stays, and only the payer's renewal stops", async () => {
      const h = await paidBy7();
      const [window] = await h.billing.licenses.grants(h.id);
      await h.press(`handask:${h.id}`);
      const request = h.to(7).at(-1)!;
      expect(request.text).toContain("asks for control of the server in this bot");
      expect(request.text).toContain("November 13, 2026");
      expect(request.text).toContain("October 17, 2026");
      expect(request.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual([`handyes:${h.id}:8`, `handno:${h.id}:8`]);
      expect(h.to(8).at(-1)!.text).toContain("Request sent");
      // Asking again tells the date and doesn't bother the payer twice.
      await h.press(`handask:${h.id}`);
      expect(h.to(7).filter((m) => m.text.includes("asks for control")).length).toBe(1);
      expect(h.to(8).at(-1)!.text).toContain("October 17, 2026");
      // Nobody else answers for the payer.
      await h.press(`handyes:${h.id}:8`);
      expect((await h.billing.licenses.get(h.id))!.telegram_user_id).toBe(7);

      await h.press(`handyes:${h.id}:8`, user(7));
      expect(h.telegram.last("editUserStarSubscription")).toEqual({ user_id: 7, telegram_payment_charge_id: "charge-1", is_canceled: true });
      const license = (await h.billing.licenses.get(h.id))!;
      expect(license).toMatchObject({ telegram_user_id: 8, telegram_chat_id: 8, renews: false, subscription_charge_id: "charge-1" });
      expect(license.handover).toBeUndefined();
      expect(await h.billing.licenses.grants(h.id)).toEqual([window!]);
      expect(h.to(7).at(-1)!.text).toContain("is managed in the bot by the other account now");
      expect(h.to(7).at(-1)!.text).toContain("November 13, 2026");
      expect(h.to(8).at(-1)!.text).toContain("You manage");

      // The new account manages the server, but the previous payer's subscription stays theirs.
      await handleUpdate(h.billing, h.telegram.api, message("/status", user(8)) as any);
      const buttons = h.telegram.last("sendMessage").reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
      expect(buttons).not.toContain(`panel:${h.id}`);
      expect(buttons).not.toContain(`resume:${h.id}`);
      const stops = h.telegram.calls.filter((c) => c.method === "editUserStarSubscription").length;
      await h.press(`resume:${h.id}`);
      expect(h.telegram.calls.filter((c) => c.method === "editUserStarSubscription").length).toBe(stops);
      expect(h.to(8).at(-1)!.text).toContain("can’t be done right now");
      expect((await h.billing.licenses.get(h.id))!.renews).toBe(false);
    });

    test("the payer keeps the server, and the one who asked hears it", async () => {
      const h = await paidBy7();
      await h.press(`handask:${h.id}`);
      await h.press(`handno:${h.id}:8`, user(7));
      const license = (await h.billing.licenses.get(h.id))!;
      expect(license).toMatchObject({ telegram_user_id: 7, renews: true });
      expect(license.handover).toBeUndefined();
      expect(h.to(7).at(-1)!.text).toContain("You keep control");
      expect(h.to(8).at(-1)!.text).toContain("The payer kept control");
      // Nothing waits any more: the time runs out with nothing to hand over.
      h.tick(30 * DAY);
      expect(await finishHandovers(h.billing)).toBe(0);
      expect((await h.billing.licenses.get(h.id))!.telegram_user_id).toBe(7);
      await h.press(`handyes:${h.id}:8`, user(7));
      expect(h.to(7).at(-1)!.text).toContain("no longer open");
    });

    test("without an answer in HANDOVER_DAYS the server moves, and what was paid stays", async () => {
      const h = await paidBy7();
      await h.press(`handask:${h.id}`);
      h.tick(2 * DAY);
      expect(await finishHandovers(h.billing)).toBe(0);
      expect((await h.billing.licenses.get(h.id))!.telegram_user_id).toBe(7);
      h.tick(DAY);
      expect(await finishHandovers(h.billing)).toBe(1);
      expect(h.telegram.last("editUserStarSubscription")).toEqual({ user_id: 7, telegram_payment_charge_id: "charge-1", is_canceled: true });
      const license = (await h.billing.licenses.get(h.id))!;
      expect(license).toMatchObject({ telegram_user_id: 8, renews: false });
      expect(h.to(7).at(-1)!.text).toContain("active there until November 13, 2026");
      expect(h.to(8).at(-1)!.text).toContain("You manage");
      const status = await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }));
      expect(status.paid_until).toBe("2026-11-13T10:00:00.000Z");
      expect(await finishHandovers(h.billing)).toBe(0);
    });

    test("the button needs the code opened in the last hour, and a payer hears at most 3 requests a day", async () => {
      const h = await paidBy7();
      // An account that never opened the code can't ask by forging the button.
      await h.press(`handask:${h.id}`, user(20));
      expect(h.to(20).at(-1)!.text).toContain("expired");
      expect(h.to(7).some((m) => m.text.includes("asks for control"))).toBe(false);
      const fresh = (await body(fetch(`${h.base}/api/v2/license`, { method: "POST", headers: h.auth }))).claim_code;
      for (const account of [8, 9, 10, 11]) {
        if (account !== 8) await handleUpdate(h.billing, h.telegram.api, message(`/start ${fresh}`, user(account)) as any);
        await h.press(`handask:${h.id}`, user(account));
      }
      // A newer request replaces the older one; the fourth in a day waits.
      expect(h.to(7).filter((m) => m.text.includes("asks for control")).length).toBe(3);
      expect(h.to(11).at(-1)!.text).toContain("enough requests today");
      expect((await h.billing.licenses.get(h.id))!.handover).toMatchObject({ to: 10 });
      // The first request's “Yes” answers nothing once a newer one replaced it (TASK-11): the server stays.
      expect(h.to(7).filter((m) => m.text.includes("asks for control")).map((m) => m.reply_markup.inline_keyboard[0][0].callback_data)).toEqual([`handyes:${h.id}:8`, `handyes:${h.id}:9`, `handyes:${h.id}:10`]);
      await h.press(`handyes:${h.id}:8`, user(7));
      expect(h.to(7).at(-1)!.text).toContain("no longer open");
      expect((await h.billing.licenses.get(h.id))!).toMatchObject({ telegram_user_id: 7, handover: { to: 10 } });
      await h.press(`handyes:${h.id}:10`, user(7));
      expect((await h.billing.licenses.get(h.id))!.telegram_user_id).toBe(10);
    });

    test("an account whose Stars hold nothing there loses the server at once, and a card subscription keeps renewing", async () => {
      const h = await hosted();
      await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
      const id: string = h.created.license_id;
      await book(h.billing, { method: "card", charge_id: "order-1", license: id, plan: "month", stars: 0, amount: 700, currency: "EUR", subscription: "sub-1", recurring: true, first: true, owner: true });
      expect(await h.billing.licenses.get(id)).toMatchObject({ renews: true, subscription_charge_id: "order-1" });
      const again = await body(fetch(`${h.base}/api/v2/license`, { method: "POST", headers: h.auth }));
      await handleUpdate(h.billing, h.telegram.api, message(`/start ${again.claim_code}`, user(8)) as any);
      expect(await h.billing.licenses.get(id)).toMatchObject({ telegram_user_id: 8, renews: true, subscription_charge_id: "order-1" });
      expect(h.telegram.calls.some((c) => c.method === "editUserStarSubscription")).toBe(false);
      const told = h.telegram.calls.find((c) => c.method === "sendMessage" && c.params.chat_id === 7 && c.params.text.includes("another Telegram account"));
      expect(told?.params.text).toContain("active there until");
      // Neither account stops a card subscription in the bot.
      await handleUpdate(h.billing, h.telegram.api, message("/status", user(8)) as any);
      const buttons = h.telegram.last("sendMessage").reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
      expect(buttons).not.toContain(`stop:${id}`);
    });

    test("every language has the hand-over's texts", () => {
      for (const language of ["en", "ru", "es", "pt", "de"]) {
        const t = textsOf(language);
        const request = fill(t.handover_request, { server: "Moonlands", date: dateIn(language, T0), due: dateIn(language, T0) });
        expect(request).not.toMatch(/\{\w+\}/);
        expect(request).toContain("/allay link");
        for (const key of ["handover_view", "handover_asked", "handover_given", "handover_done", "handover_kept", "handover_declined"] as const) {
          expect(fill(t[key], { server: "Moonlands", date: dateIn(language, T0) })).not.toMatch(/\{\w+\}|\.\.$/);
        }
      }
    });
  });

  test("a renewal for a license that's gone goes back with its subscription", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
    await h.billing.licenses.remove(h.created.license_id);
    h.tick(30 * DAY);
    await h.pay("month", "charge-2", { is_recurring: true });
    expect(h.telegram.last("refundStarPayment")).toEqual({ user_id: 7, telegram_payment_charge_id: "charge-2" });
    expect(h.telegram.last("editUserStarSubscription")).toEqual({ user_id: 7, telegram_payment_charge_id: "charge-2", is_canceled: true });
    expect(h.telegram.last("sendMessage").text).toContain("500 ⭐ are back");
    expect(await h.billing.licenses.payment("charge-2")).toBeNull();
  });

  test("the webhook wants Telegram's secret token", async () => {
    const h = await hosted();
    const post = (secret: string) =>
      fetch(`${h.base}/api/telegram/webhook`, {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": secret },
        body: JSON.stringify(message("/help")),
      });
    expect((await post("wrong")).status).toBe(401);
    expect((await post("s3cret")).status).toBe(200);
    expect(h.telegram.last("sendMessage").text).toContain("/allay panel");
  });

  test("someone who comes to the bot first gets the steps and the download, and any message gets an answer", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message("/start") as any);
    const welcome = h.telegram.last("sendMessage");
    expect(welcome.text).toContain("1. Install Allay");
    // Since TASK-10.9 paying happens in the server panel, and the bot never mentions a card (decision-10).
    expect(welcome.text).toContain("Open the server panel");
    for (const code of ["en", "ru", "es", "pt", "de"]) expect(JSON.stringify(textsOf(code))).not.toMatch(/card|карт|tarjeta|cartão|Karte/i);
    expect(welcome.reply_markup.inline_keyboard[0].map((b: any) => b.url)).toEqual(["https://allay.chat/#install", "https://allay.chat/wiki/plugin/installation/"]);
    await handleUpdate(h.billing, h.telegram.api, message("hello?", user(7, "ru")) as any);
    expect(h.telegram.last("sendMessage").text).toContain("Как начать");
    expect(h.telegram.last("sendMessage").reply_markup.inline_keyboard[0][0].url).toBe("https://allay.chat/ru/#install");

    // With a server, a stray message points to it instead.
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await handleUpdate(h.billing, h.telegram.api, message("hello?") as any);
    expect(h.telegram.last("sendMessage").text).toContain("/ask");
    expect(h.telegram.last("sendMessage").reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual(["list", "howto"]);
  });

  test("several servers are a list; each opens as a card in the same message and goes back", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await h.pay("week", "charge-1");
    const second = await body(fetch(`${h.base}/api/v2/license`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Creative" }) }));
    const code = second.claim_code;
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${code}`) as any);

    await handleUpdate(h.billing, h.telegram.api, message("/status") as any);
    const list = h.telegram.last("sendMessage");
    expect(list.text).toContain("🟢 Moonlands SMP");
    expect(list.text).toContain("⚪️ Creative");
    const buttons = list.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
    expect(buttons).toEqual([`server:${h.created.license_id}`, `server:${second.license_id}`, "howto"]);

    const press = (data: string) =>
      handleUpdate(h.billing, h.telegram.api, { update_id: 3, callback_query: { id: "cb", from: user(), message: { message_id: 50, chat: { id: 7 } }, data } } as any);
    await press(`server:${second.license_id}`);
    const card = h.telegram.last("editMessageText");
    expect(card).toMatchObject({ chat_id: 7, message_id: 50 });
    expect(card.text).toContain("⚪️ Not paid");
    expect(card.text).toContain("run /allay panel in the game");
    expect(card.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual(["list"]);
    await press("list");
    expect(h.telegram.last("editMessageText").text).toContain("Your servers");
  });
});

describe("payments from another account", () => {

  test("a server another account holds with its Stars can't be paid by a stranger, and a stranger's subscription never becomes the license's", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    const id = h.created.license_id;
    // Tied to 7, but nothing of 7's holds it yet: anyone may pay (TASK-10.12).
    await checkout(h, user(8));
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
    await h.pay("month", "charge-7", { is_recurring: true, is_first_recurring: true });
    // 7's own subscription holds it now (TASK-10.11): only 7 pays, and a stranger hears why.
    await checkout(h, user(8));
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: false, error_message: textsOf("en").paid_elsewhere });
    await checkout(h, user(8), `topup:${id}:500`, 500);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: false, error_message: textsOf("en").paid_elsewhere });
    await checkout(h, user(7), `advanced_month:${id}`, 1200);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
    // A payment that slipped past pre-checkout counts, but takes neither the server nor its subscription.
    await handleUpdate(h.billing, h.telegram.api, paidBy(payment("month", id, "charge-x", { is_recurring: true, is_first_recurring: true }), user(8)) as any);
    expect(await h.billing.licenses.get(id)).toMatchObject({ telegram_user_id: 7, subscription_charge_id: "charge-7" });
  });
});

describe("paying by an invoice link (since 7.0, TASK-10.12)", () => {

  test("the plugin gets a link for a plan, and whoever pays it becomes the payer without a code", async () => {
    const h = await hosted();
    const id = h.created.license_id;
    expect((await stars(h, { plan: "month" }, {})).status).toBe(401);
    const made = await body(stars(h, { plan: "month", locale: "de" }));
    expect(made).toMatchObject({ url: expect.stringMatching(/^https:\/\/t\.me\/\$invoice/), stars: 500, renews: true });
    expect(h.telegram.last("createInvoiceLink")).toMatchObject({ payload: `month:${id}`, currency: "XTR", prices: [{ amount: 500 }], subscription_period: 2_592_000 });
    expect(h.telegram.last("createInvoiceLink").title).toBe(textsOf("de").invoice_title.month);
    // Nobody in Telegram knows this server yet, and nobody needed /start.
    expect((await h.billing.licenses.get(id))!.telegram_user_id).toBeUndefined();
    await checkout(h, user(9));
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
    await handleUpdate(h.billing, h.telegram.api, paidBy(payment("month", id, "charge-9", { is_recurring: true, is_first_recurring: true }), user(9, "ru")) as any);
    expect(await h.billing.licenses.get(id)).toMatchObject({ telegram_user_id: 9, telegram_chat_id: 9, language: "ru", subscription_charge_id: "charge-9", renews: true });
    // The payer's /panel opens this server now.
    await handleUpdate(h.billing, h.telegram.api, message("/panel", user(9)) as any);
    expect(h.telegram.last("sendMessage").reply_markup.inline_keyboard[0][0].url).toMatch(/\/panel\/enter#/);
    // The month renews already: a second subscription to it isn't sold, a switch is.
    expect((await body(stars(h, { plan: "month" }))).error.code).toBe("PLAN_UNAVAILABLE");
    expect(await body(stars(h, { plan: "advanced_month" }))).toMatchObject({ stars: 1200, renews: true });
  });

  test("an account that holds nothing gives way to the one that paid, and hears it", async () => {
    const h = await hosted();
    const id = h.created.license_id;
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await body(stars(h, { plan: "week" }));
    await checkout(h, user(9), `week:${id}`, planOf("week")!.stars!);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
    await handleUpdate(h.billing, h.telegram.api, paidBy(payment("week", id, "charge-w"), user(9)) as any);
    expect((await h.billing.licenses.get(id))!.telegram_user_id).toBe(9);
    const told = h.telegram.calls.filter((c) => c.method === "sendMessage" && c.params.chat_id === 7).at(-1)!.params.text;
    expect(told).toBe(fill(textsOf("en").taken_payer, { server: "Moonlands SMP" }));
    // 9's week holds it now: 7 can't take it back by paying.
    await checkout(h, user(7), `week:${id}`, planOf("week")!.stars!);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: false, error_message: textsOf("en").paid_elsewhere });
  });

  test("a top-up by link goes on a paid plan, paid by the account that may pay", async () => {
    const h = await hosted();
    const id = h.created.license_id;
    expect((await body(stars(h, { topup: 500 }))).error.code).toBe("TOPUP_UNAVAILABLE");
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await h.pay("month", "charge-7", { is_recurring: true, is_first_recurring: true });
    const preset = (await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }))).topups.presets.find((p: any) => p.method === "stars");
    expect(await body(stars(h, { topup: preset.stars }))).toMatchObject({ stars: preset.stars, renews: false });
    expect(h.telegram.last("createInvoiceLink")).toMatchObject({ payload: `topup:${id}:${preset.stars}` });
    expect(h.telegram.last("createInvoiceLink").subscription_period).toBeUndefined();
    await checkout(h, user(9), `topup:${id}:${preset.stars}`, preset.stars);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: false, error_message: textsOf("en").paid_elsewhere });
    await checkout(h, user(7), `topup:${id}:${preset.stars}`, preset.stars);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
  });

  test("a renewal never changes the payer, and a bad request makes no link", async () => {
    const h = await hosted();
    const id = h.created.license_id;
    const made = h.telegram.calls.length;
    for (const input of [{}, { plan: "month", topup: 500 }, { topup: 500, promo: "X" }, { plan: 5 }]) expect((await stars(h, input)).status).toBe(400);
    expect((await body(stars(h, { plan: "nope" }))).error.code).toBe("PLAN_UNAVAILABLE");
    expect(h.telegram.calls.length).toBe(made);
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await handleUpdate(h.billing, h.telegram.api, paidBy(payment("month", id, "charge-r", { is_recurring: true, is_first_recurring: false }), user(9)) as any);
    expect((await h.billing.licenses.get(id))!.telegram_user_id).toBe(7);
  });

  test("without the bot there's no link", async () => {
    const h = await hosted();
    h.billing.bot.api = undefined;
    expect((await body(stars(h, { plan: "month" }))).error.code).toBe("STARS_OFF");
  });
});

/** A pre-checkout of [from] for [payload]. */
const checkout = (h: Awaited<ReturnType<typeof hosted>>, from: object, payload = `month:${h.created.license_id}`, amount = planOf("month")!.stars!) =>
  handleUpdate(h.billing, h.telegram.api, { update_id: 6, pre_checkout_query: { id: "pc", from, currency: "XTR", total_amount: amount, invoice_payload: payload } } as any);

/** A payment update sent by [from] from its own chat. */
const paidBy = (update: ReturnType<typeof payment>, from: { id: number; language_code: string }) => {
  update.message.from = from;
  update.message.chat = dm(from.id);
  return update;
};

test("a Russian date at the end of a sentence keeps one full stop", () => {
  const ru = fill(textsOf("ru").renewed, { server: "Moonlands", date: dateIn("ru", new Date("2027-02-15T00:00:00Z")) });
  expect(ru).toEndWith("2027 г.");
  expect(fill(textsOf("en").renewed, { server: "Moonlands", date: dateIn("en", new Date("2027-02-15T00:00:00Z")) })).toEndWith("2027.");
  expect(fill("{a}. {b}", { a: "x" })).toBe("x. {b}");
});

describe("restoring Stars on a new license (since 7.0)", () => {
  /** A server paid a month in Stars by subscription, then lost license.key; the operator made a new license. */
  const lost = async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
    h.tick(3 * DAY);
    const fresh = await createLicense(h.billing, "Moonlands Two");
    const callback = (data: string, from = user()) =>
      handleUpdate(h.billing, h.telegram.api, { update_id: 3, callback_query: { id: "cb", from, message: { chat: { id: from.id } }, data } } as any);
    const open = (code = fresh.claim_code, from = user()) => handleUpdate(h.billing, h.telegram.api, message(`/start ${code}`, from) as any);
    return { ...h, old: h.created.license_id, fresh, callback, open };
  };
  const buttons = (params: any) => (params.reply_markup?.inline_keyboard ?? []).map((row: any) => row[0].callback_data);

  test("offers the servers this account paid for, moves one, and the old key stops working", async () => {
    const h = await lost();
    await h.open();
    const offer = h.telegram.last("sendMessage");
    expect(offer.text).toContain("Lost license.key");
    expect(offer.text).toContain("Moonlands SMP: paid until");
    expect(buttons(offer)).toEqual([`restore:${h.old}`]);

    await h.callback(`restore:${h.old}`);
    expect(h.telegram.last("sendMessage").text).toStartWith("Done: what you paid for Moonlands SMP now runs on Moonlands Two");
    const fresh = (await h.billing.licenses.get(h.fresh.license_id))!;
    expect(fresh).toMatchObject({ plan: "month", renews: true, subscription_charge_id: "charge-1", telegram_user_id: 7 });
    expect(await h.billing.licenses.grants(h.fresh.license_id)).toHaveLength(1);
    expect(await h.billing.licenses.grants(h.old)).toHaveLength(0);
    const old = (await h.billing.licenses.get(h.old))!;
    expect(old).toMatchObject({ moved_to: h.fresh.license_id, moved_by: 7, renews: false });
    expect(old.revoked_at).toEqual(h.billing.now());
    expect((await body(fetch(`${h.base}/api/v2/license`, { headers: h.auth }))).error.code).toBe("LICENSE_INVALID");
    expect((await body(fetch(`${h.base}/api/v2/license`, { headers: { Authorization: `Bearer ${h.fresh.license}` } }))).active).toBe(true);
    // The old server's card is gone from the list; the button on it does nothing now.
    await h.callback(`restore:${h.old}`);
    expect(h.telegram.last("answerCallbackQuery")).toMatchObject({ show_alert: true });
    // Pressing the move again finds nothing left.
    await h.open();
    expect(h.telegram.last("sendMessage").text).not.toContain("Lost license.key");
  });

  test("a renewal with the old payload books on the new license through moved_to, and a refund still finds it", async () => {
    const h = await lost();
    await h.open();
    await h.callback(`restore:${h.old}`);
    h.tick(26 * DAY);
    // Telegram never changes the payload: the renewal still names the old license.
    await h.pay("month", "charge-2", { is_recurring: true });
    expect(h.telegram.last("refundStarPayment")).toBeUndefined();
    expect(h.telegram.last("editUserStarSubscription")).toBeUndefined();
    expect(h.telegram.last("sendMessage").text).toContain("renewed: Allay is active on server Moonlands Two");
    expect((await h.billing.licenses.payment("charge-2"))!.license).toBe(h.fresh.license_id);
    expect(await h.billing.licenses.grants(h.fresh.license_id)).toHaveLength(2);
    expect((await h.billing.licenses.get(h.fresh.license_id))!.renews).toBe(true);
    // Stopping it on the new server's card stops the same Telegram subscription.
    await h.callback(`stop:${h.fresh.license_id}`);
    expect(h.telegram.last("editUserStarSubscription")).toEqual({ user_id: 7, telegram_payment_charge_id: "charge-1", is_canceled: true });
    // A refund Telegram reports after the move closes what it paid for on the new license.
    await handleUpdate(h.billing, h.telegram.api, { update_id: 9, message: { message_id: 9, from: user(), chat: dm(), refunded_payment: { telegram_payment_charge_id: "charge-2" } } } as any);
    expect(await h.billing.licenses.grants(h.fresh.license_id)).toHaveLength(1);
  });

  test("a renewal for a license revoked without a move still goes back", async () => {
    const h = await lost();
    await refundLicense(h.billing, (await h.billing.licenses.get(h.old))!);
    await h.pay("month", "charge-2", { is_recurring: true });
    expect(h.telegram.last("refundStarPayment")).toMatchObject({ telegram_payment_charge_id: "charge-2" });
    expect(await h.billing.licenses.grants(h.fresh.license_id)).toHaveLength(0);
  });

  test("a stolen code of the new license moves nothing: the source is whoever paid, and only theirs", async () => {
    const h = await lost();
    // Another account opens the new server's code: it has paid for nothing, so it only sees the plans.
    await h.open(h.fresh.claim_code, user(8));
    expect(h.telegram.last("sendMessage").text).not.toContain("Lost license.key");
    await h.callback(`restore:${h.old}`, user(8));
    expect(h.telegram.last("answerCallbackQuery")).toMatchObject({ show_alert: true });
    // The payer's button without a fresh claim of the new license by the payer moves nothing either.
    await h.callback(`restore:${h.old}`);
    expect(h.telegram.last("sendMessage").text).toContain("expired");
    expect((await h.billing.licenses.get(h.old))!.revoked_at).toBeUndefined();
  });

  test("refunded payments stay behind, and a server whose Stars all went back is no source", async () => {
    const h = await lost();
    // The same plan once more, which adds to it; another plan would be a switch.
    await h.pay("month", "charge-w");
    await handleUpdate(h.billing, h.telegram.api, { update_id: 9, message: { message_id: 9, from: user(), chat: dm(), refunded_payment: { telegram_payment_charge_id: "charge-w" } } } as any);
    await h.open();
    await h.callback(`restore:${h.old}`);
    expect((await h.billing.licenses.payment("charge-1"))!.license).toBe(h.fresh.license_id);
    expect((await h.billing.licenses.payment("charge-w"))!.license).toBe(h.old);

    const other = await lost();
    await handleUpdate(other.billing, other.telegram.api, { update_id: 9, message: { message_id: 9, from: user(), chat: dm(), refunded_payment: { telegram_payment_charge_id: "charge-1" } } } as any);
    await other.open();
    expect(other.telegram.last("sendMessage").text).not.toContain("Lost license.key");
  });

  test("a server paid partly by another account or by card goes to support", async () => {
    const h = await lost();
    process.env.SUPPORT_CONTACT = "@allay_support";
    try {
      const stranger = payment("month", h.old, "charge-x");
      stranger.message.from = user(9);
      await handleUpdate(h.billing, h.telegram.api, stranger as any);
      await h.open();
      const offer = h.telegram.last("sendMessage");
      expect(offer.text).toContain("not only with your Stars");
      expect(offer.text).toContain("Support: @allay_support");
      expect(buttons(offer)).toEqual([]);
      await h.callback(`restore:${h.old}`);
      expect(h.telegram.last("sendMessage").text).toContain("only support can move it");
      expect((await h.billing.licenses.get(h.old))!.revoked_at).toBeUndefined();
    } finally {
      delete process.env.SUPPORT_CONTACT;
    }
  });

  test("won't move onto a license that renews by its own subscription, nor after the offer's 15 minutes", async () => {
    const h = await lost();
    await h.open();
    h.tick(16 * 60_000);
    await h.callback(`restore:${h.old}`);
    expect(h.telegram.last("sendMessage").text).toContain("expired");
    await handleUpdate(h.billing, h.telegram.api, payment("month", h.fresh.license_id, "charge-n", { is_recurring: true, is_first_recurring: true }) as any);
    await h.open();
    await h.callback(`restore:${h.old}`);
    expect(h.telegram.last("sendMessage").text).toContain("renews by a subscription of its own");
    expect((await h.billing.licenses.get(h.old))!.revoked_at).toBeUndefined();
  });

  test("three moves in 30 days per account, then support", async () => {
    const h = await lost();
    let from = h.old;
    for (let i = 0; i < 3; i++) {
      const next = await createLicense(h.billing, `Next ${i}`);
      await h.open(next.claim_code);
      await h.callback(`restore:${from}`);
      expect((await h.billing.licenses.get(from))!.moved_to).toBe(next.license_id);
      from = next.license_id;
    }
    const last = await createLicense(h.billing, "Last");
    await h.open(last.claim_code);
    await h.callback(`restore:${from}`);
    expect(h.telegram.last("sendMessage").text).toContain("3 servers in the last 30 days");
    expect((await h.billing.licenses.get(from))!.revoked_at).toBeUndefined();
    h.tick(31 * DAY);
    await h.pay("month", "charge-r", { is_recurring: true });
    // The renewal followed three moves to the license that serves now.
    expect((await h.billing.licenses.payment("charge-r"))!.license).toBe(from);
  });

  test("a Solo license moves like a hand-over: once in SOLO_RELEASE_DAYS", async () => {
    process.env.SOLO_PLANS = "1";
    try {
      const h = await hosted();
      const solo = await createLicense(h.billing, "Me", "solo");
      await handleUpdate(h.billing, h.telegram.api, message(`/start ${solo.claim_code}`) as any);
      await handleUpdate(h.billing, h.telegram.api, payment("solo_year", solo.license_id, "charge-s") as any);
      await h.billing.licenses.update(solo.license_id, { player: "p1", released_at: h.billing.now() });
      const fresh = await createLicense(h.billing, "Me again", "solo");
      // A server's license is no source for a Solo one.
      const server = await createLicense(h.billing, "A server");
      await handleUpdate(h.billing, h.telegram.api, message(`/start ${server.claim_code}`) as any);
      expect(h.telegram.last("sendMessage").text).not.toContain("Lost license.key");
      await handleUpdate(h.billing, h.telegram.api, message(`/start ${fresh.claim_code}`) as any);
      const callback = () => handleUpdate(h.billing, h.telegram.api, { update_id: 3, callback_query: { id: "cb", from: user(), message: { chat: { id: 7 } }, data: `restore:${solo.license_id}` } } as any);
      await callback();
      expect(h.telegram.last("sendMessage").text).toContain("hand it to another player again");
      expect((await h.billing.licenses.get(solo.license_id))!.revoked_at).toBeUndefined();
      h.tick(settings.get("SOLO_RELEASE_DAYS") * DAY + 60_000);
      // Past the code's 24 hours: the operator runs /allay link again.
      const again = await refreshClaim(h.billing, (await h.billing.licenses.get(fresh.license_id))!);
      await handleUpdate(h.billing, h.telegram.api, message(`/start ${again.claim_code}`) as any);
      await callback();
      expect((await h.billing.licenses.get(solo.license_id))!.moved_to).toBe(fresh.license_id);
      // The move starts the clock again.
      expect((await h.billing.licenses.get(fresh.license_id))!.released_at).toEqual(h.billing.now());
    } finally {
      delete process.env.SOLO_PLANS;
    }
  });
});

describe("plans of your own in the bot (since 7.0)", () => {
  const CONFIG = `
[plans.month]
sale = false

[plans.pro_month]
days = 30
budget = 15
renews = true
name = { en = "Pro month", ru = "Pro на месяц" }
stars = { price = 2500 }

[plans.pro_quarter]
days = 90
budget = 40
stars = { price = 6000 }
description = "Three months of Allay, our biggest pool."
`;
  beforeEach(() => settings.useConfig(loadConfig({ ALLAY_CONFIG_TOML: CONFIG })));
  afterEach(() => settings.useConfig(EMPTY_CONFIG));

  test("invoiced with its own name like a built-in plan, and booked", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`, user(7, "ru")) as any);
    // A plan off sale isn't offered.
    expect((await stars(h, { plan: "month", locale: "ru" })).status).toBe(409);

    await stars(h, { plan: "pro_month", locale: "ru" });
    const invoice = h.telegram.last("createInvoiceLink");
    expect(invoice).toMatchObject({ title: "Allay · Pro на месяц", prices: [{ amount: 2500 }], payload: `pro_month:${h.created.license_id}`, subscription_period: 2592000 });
    expect(invoice.description).toBe("Allay отвечает на вопросы игроков на сервере Moonlands SMP. Срок — 30 дн. Продлевается каждые 30 дней, отключить можно в любой момент.");

    // Longer than 30 days: bought once in Stars, with the file's own text.
    await stars(h, { plan: "pro_quarter", locale: "ru" });
    expect(h.telegram.last("createInvoiceLink")).toMatchObject({ title: "Allay · pro_quarter", description: "Three months of Allay, our biggest pool.", prices: [{ amount: 6000 }] });
    expect(h.telegram.last("createInvoiceLink").subscription_period).toBeUndefined();

    await handleUpdate(h.billing, h.telegram.api, { update_id: 4, pre_checkout_query: { id: "pc", from: user(7), currency: "XTR", total_amount: 2500, invoice_payload: `pro_month:${h.created.license_id}` } } as any);
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
    await h.pay("pro_month", "charge-pro", { is_recurring: true, is_first_recurring: true, subscription_expiration_date: 0 });
    const license = (await h.billing.licenses.get(h.created.license_id))!;
    expect(license).toMatchObject({ plan: "pro_month", renews: true });
    expect((await h.billing.licenses.grants(license.id)).map((g) => g.budget)).toEqual([15]);
  });

  test("a subscription to a plan taken off sale still passes pre-checkout, and a new one doesn't (TASK-11)", async () => {
    const h = await hosted();
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${h.code}`) as any);
    const ask = () => handleUpdate(h.billing, h.telegram.api, { update_id: 4, pre_checkout_query: { id: "pc", from: user(7), currency: "XTR", total_amount: 500, invoice_payload: `month:${h.created.license_id}` } } as any);
    await ask();
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: false });
    await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
    await ask();
    expect(h.telegram.last("answerPreCheckoutQuery")).toMatchObject({ ok: true });
  });
});

describe("the bot keeps the Stars things only (since 7.0, TASK-10.9)", () => {
  /** A server whose month account 7 pays in Stars by subscription. */
  const subscribed = async () => {
    const h = await hosted();
    await h.pay("month", "charge-1", { is_recurring: true, is_first_recurring: true });
    const id: string = h.created.license_id;
    const update = (state: string, from = user(), payload = `month:${id}`) =>
      handleUpdate(h.billing, h.telegram.api, { update_id: 7, subscription: { user: from, invoice_payload: payload, state } } as any);
    const press = (data: string, from = user()) =>
      handleUpdate(h.billing, h.telegram.api, { update_id: 3, callback_query: { id: "cb", from, message: { chat: { id: from.id } }, data } } as any);
    return { ...h, id, update, press };
  };

  test("the card shows the plan and tier, and its payer opens the panel and stops renewal there", async () => {
    const h = await subscribed();
    await handleUpdate(h.billing, h.telegram.api, message("/status") as any);
    const card = h.telegram.last("sendMessage");
    expect(card.text).toContain("Plan: Month · Basic");
    expect(card.text).toContain("Renews by itself");
    expect(card.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual([`panel:${h.id}`, `stop:${h.id}`, "howto"]);
    await h.press(`panel:${h.id}`);
    expect(h.telegram.last("sendMessage").reply_markup.inline_keyboard[0][0].url).toMatch(/enter#[A-Za-z0-9_-]{43}$/);
    // Anyone else's press is refused before a link is made.
    const links = h.telegram.calls.filter((c) => c.method === "sendMessage").length;
    await h.press(`panel:${h.id}`, user(9));
    expect(h.telegram.last("answerCallbackQuery")).toMatchObject({ show_alert: true });
    expect(h.telegram.calls.filter((c) => c.method === "sendMessage")).toHaveLength(links);
  });

  test("Telegram's subscription updates: cancelled, resumed, and a failed renewal the payer hears about", async () => {
    const h = await subscribed();
    await h.update("canceled");
    expect(await h.billing.licenses.get(h.id)).toMatchObject({ renews: false });
    await h.update("active");
    expect(await h.billing.licenses.get(h.id)).toMatchObject({ renews: true });
    expect((await h.billing.licenses.get(h.id))!.stopped_at).toBeUndefined();
    // Another account, or another plan's payload, names no subscription of this license.
    await h.update("canceled", user(9));
    await h.update("canceled", user(), `week:${h.id}`);
    await h.update("canceled", user(), `month:nope`);
    expect(await h.billing.licenses.get(h.id)).toMatchObject({ renews: true });

    const sent = h.telegram.calls.filter((c) => c.method === "sendMessage").length;
    await h.update("failed");
    expect(await h.billing.licenses.get(h.id)).toMatchObject({ renews: false });
    expect(h.telegram.calls.filter((c) => c.method === "sendMessage")).toHaveLength(sent + 1);
    const notice = h.telegram.last("sendMessage");
    expect(notice).toMatchObject({ chat_id: 7 });
    expect(notice.text).toContain("didn’t go through");
    expect(notice.text).toContain("November 13, 2026");
    expect(notice.reply_markup.inline_keyboard[0][0].callback_data).toBe(`panel:${h.id}`);
    // A renewal that goes through after all turns it back on.
    h.tick(30 * DAY);
    await h.pay("month", "charge-2", { is_recurring: true });
    expect(await h.billing.licenses.get(h.id)).toMatchObject({ renews: true });
  });

  test("a subscription moved to a new license is found through moved_to", async () => {
    const h = await subscribed();
    const fresh = await createLicense(h.billing, "Moonlands Two");
    await handleUpdate(h.billing, h.telegram.api, message(`/start ${fresh.claim_code}`) as any);
    await h.press(`restore:${h.id}`);
    expect((await h.billing.licenses.get(h.id))!.moved_to).toBe(fresh.license_id);
    await h.update("canceled");
    expect(await h.billing.licenses.get(fresh.license_id)).toMatchObject({ renews: false });
  });

  test("a plan that ends without renewing: its payer in Stars hears it three days before and on its last day", async () => {
    const h = await hosted();
    await h.pay("week", "charge-w");
    const id = h.created.license_id;
    const notices = () => h.telegram.calls.filter((c) => c.method === "sendMessage" && c.params.text.includes("doesn’t renew by itself") && !c.params.text.includes("within a day"));
    h.tick(3 * DAY);
    expect(await noticeEndings(h.billing)).toBe(0);
    h.tick(1 * DAY + 60_000);
    expect(await noticeEndings(h.billing)).toBe(1);
    expect(notices().at(-1)!.params).toMatchObject({ chat_id: 7 });
    expect(notices().at(-1)!.params.text).toContain("October 21, 2026");
    expect(await noticeEndings(h.billing)).toBe(0);
    // Within the last day, a second notice, once.
    const today = () => h.telegram.calls.filter((c) => c.method === "sendMessage" && c.params.text.includes("ends within a day"));
    h.tick(2 * DAY);
    expect(await noticeEndings(h.billing)).toBe(1);
    expect(today()).toHaveLength(1);
    expect(await noticeEndings(h.billing)).toBe(0);
    // Another week moves the end: the new end gets its own notices.
    await h.pay("week", "charge-w2");
    h.tick(5 * DAY);
    expect(await noticeEndings(h.billing)).toBe(1);
    expect(notices()).toHaveLength(2);
    // Its last day comes too.
    h.tick(2.5 * DAY);
    expect(await noticeEndings(h.billing)).toBe(1);
    expect(today()).toHaveLength(2);
    expect(notices()).toHaveLength(2);
    expect(await noticeEndings(h.billing)).toBe(0);

    // A plan first seen within its last day gets that notice only.
    const late = await hosted();
    await late.pay("week", "charge-l");
    late.tick(6.5 * DAY);
    expect(await noticeEndings(late.billing)).toBe(1);
    expect(late.telegram.last("sendMessage").text).toContain("ends within a day");
    expect(await noticeEndings(late.billing)).toBe(0);

    // A month that renews, or a server nobody pays in Stars, hears nothing.
    const other = await hosted();
    await other.pay("month", "charge-m", { is_recurring: true, is_first_recurring: true });
    other.tick(28 * DAY);
    expect(await noticeEndings(other.billing)).toBe(0);
    await other.billing.licenses.update(other.created.license_id, { renews: false });
    expect(await noticeEndings(other.billing)).toBe(1);
    const given = await hosted();
    await given.billing.licenses.update(given.created.license_id, { telegram_user_id: 7, telegram_chat_id: 7 });
    await given.billing.licenses.grant(given.created.license_id, { budget: 1, starts: given.billing.now(), ends: new Date(given.billing.now().getTime() + DAY) });
    expect(await noticeEndings(given.billing)).toBe(0);
  });
});
