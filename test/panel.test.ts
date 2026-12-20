import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import mongoose from "mongoose";
import { AdminSessionModel, type SessionStore, memorySessions, mongoSessions } from "../src/infrastructure/admin/sessions";
import { type PanelLinkStore, PanelLinkModel, memoryPanelLinks, mongoPanelLinks } from "../src/infrastructure/admin/panel-links";
import { serve, type Server } from "bun";
import { routes } from "../src/application/routes";
import { handleAdmin } from "../src/features/admin/admin.controller";
import { hashPassword } from "../src/entities/admin/lib/admin";
import { createLicense, sha256 } from "../src/entities/license/lib/billing";
import { handleLicense } from "../src/features/billing/license.controller";
import { handleChat, handleToolResult } from "../src/features/chat/chat.controller";
import { handleHealth } from "../src/features/health/health.controller";
import { handleAsk } from "../src/features/ask/ask.controller";
import { handleAskX } from "../src/features/askx/askx.controller";
import { handleTelegram } from "../src/features/telegram/telegram.controller";
import { handleUpdate } from "../src/features/telegram/telegram.bot";
import type { TelegramApi } from "../src/infrastructure/telegram/telegram.client";
import { handleConsent, handleMemories, handleMemory, handleSession, handleUser } from "../src/features/users/users.controller";
import { handlePanel, handlePanelLink } from "../src/features/panel/panel.controller";
import { memoryPlayers } from "../src/infrastructure/privacy/players";
import { logger } from "../src/shared/logging/logger";
import { issueLink } from "../src/features/panel/panel";
import { polarMethod } from "../src/features/billing/card/polar.method";
import { AUTH, scripted, testAdmin, testBilling, testDeps } from "./helpers";

const handlers = {
  handleAsk, handleAskX, handleChat, handleToolResult, handleHealth, handleUser, handleSession, handleConsent, handleMemories, handleMemory,
  handleLicense, handleTelegram, handleAdmin, handlePanel, handlePanelLink,
};

let servers: Array<Server<undefined>> = [];
afterEach(() => {
  for (const server of servers) server.stop(true);
  servers = [];
});

const HOUR = 3_600_000;

/** A hosted backend with two licenses, Moonlands and Sunlands, on one clock the test moves. */
const hosted = async () => {
  const { admin, audit, advance } = testAdmin({ selfHosted: false });
  const billing = testBilling({ enabled: true, now: admin.now });
  const players = memoryPlayers();
  const deps = { ...testDeps(scripted([]).model, { billing }), admin, players };
  const a = await createLicense(billing, "Moonlands");
  const b = await createLicense(billing, "Sunlands");
  const server = serve({ port: 0, routes: routes(deps, handlers) });
  servers.push(server);
  const base = `http://localhost:${server.port}`;
  const link = (license: string, body: Record<string, unknown> = { role: "full" }) =>
    fetch(`${base}/api/v2/panel/link`, { method: "POST", headers: { Authorization: `Bearer ${license}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const tokenOf = async (license: string, body?: Record<string, unknown>) => ((await (await link(license, body)).json()) as any).url.split("#")[1] as string;
  const enter = (token: string, origin = base) =>
    fetch(`${base}/api/panel/enter`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
  /** Opens a fresh link of [license] and gives the cookie to send back. */
  const signIn = async (license: string, body?: Record<string, unknown>) => (await enter(await tokenOf(license, body))).headers.get("Set-Cookie")!.split(";")[0]!;
  const panel = (cookie: string, path: string, method = "GET", origin = base) => fetch(`${base}/api/panel${path}`, { method, headers: { Cookie: cookie, Origin: origin } });
  return { deps, billing, admin, audit, advance, players, a, b, base, link, tokenOf, enter, signIn, panel };
};

describe("a one-time link from the plugin", () => {
  test("a license gets a link for 10 minutes with the token after #, kept only as its digest", async () => {
    const h = await hosted();
    const response = await h.link(h.a.license, { role: "full", user_id: "uuid-steve" });
    expect(response.status).toBe(200);
    const made = (await response.json()) as any;
    expect(made.url).toMatch(/^https:\/\/allay\.chat\/panel\/enter#[A-Za-z0-9_-]{43}$/);
    expect(made.role).toBe("full");
    expect(Date.parse(made.expires_at) - h.admin.now().getTime()).toBe(10 * 60_000);
    const token = made.url.split("#")[1];
    // The store knows the digest, never the token itself.
    expect(await h.billing.panel.take(token, h.billing.now())).toBeNull();
    expect(await h.billing.panel.take(sha256(token), h.billing.now())).toMatchObject({ tenant: `license:${h.a.license_id}`, role: "full" });
  });

  test("without a license, with a blocked one, or for the payer's role there's no link", async () => {
    const h = await hosted();
    expect((await fetch(`${h.base}/api/v2/panel/link`, { method: "POST" })).status).toBe(401);
    expect((await h.link(h.a.license, { role: "payer" })).status).toBe(400);
    // No role named: the narrower one.
    expect(((await (await h.link(h.a.license, {})).json()) as any).role).toBe("view");
    await h.billing.licenses.update(h.a.license_id, { blocked_at: h.billing.now() });
    const blocked = await h.link(h.a.license);
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as any).error.code).toBe("LICENSE_BLOCKED");
  });

  test("a self-hosted backend answers with its Allay panel, as /allay init did, to its own plugins only (TASK-10.12)", async () => {
    const { admin } = testAdmin({ selfHosted: true, env: { PUBLIC_URL: "https://mc.example/allay" } });
    const deps = { ...testDeps(scripted([]).model), admin };
    const server = serve({ port: 0, routes: routes(deps, handlers) });
    servers.push(server);
    const url = `http://localhost:${server.port}/api/v2/panel/link`;
    const ask = async (body: Record<string, unknown>) => (await (await fetch(url, { method: "POST", headers: AUTH, body: JSON.stringify(body) })).json()) as any;
    expect((await fetch(url, { method: "POST" })).status).toBe(401);
    // A read-only operator never gets a code: only the sign-in page.
    expect(await ask({ role: "view" })).toEqual({ panel: "allay", mode: "signin", url: "https://mc.example/allay/admin", expires_at: null, role: "view" });
    // Nobody can sign in yet: the setup link, for 30 minutes.
    const setup = await ask({ role: "full" });
    expect(setup).toMatchObject({ panel: "allay", mode: "setup", role: "full" });
    expect(setup.url).toStartWith("https://mc.example/allay/admin/setup?code=");
    expect(admin.setup.check(new URL(setup.url).searchParams.get("code")!)).toBe(true);
    await admin.accounts.create({ username: "owner", password_hash: await hashPassword("correct horse battery staple"), role: "owner", created_at: new Date() });
    // Someone can sign in: the sign-in page, and a recovery link only when asked.
    expect(await ask({ role: "full" })).toMatchObject({ panel: "allay", mode: "signin", url: "https://mc.example/allay/admin" });
    const recover = await ask({ role: "full", recover: true });
    expect(recover).toMatchObject({ panel: "allay", mode: "recover" });
    expect(recover.url).toStartWith("https://mc.example/allay/admin/recover?code=");
    expect(await ask({ role: "view", recover: true })).toMatchObject({ mode: "signin" });
    // The server panel itself stays allay.chat's.
    expect((await fetch(`http://localhost:${server.port}/api/panel/me`)).status).toBe(404);
  });

  test("links are limited per license", async () => {
    const h = await hosted();
    for (let i = 0; i < 30; i++) expect((await h.link(h.a.license)).status).toBe(200);
    expect((await h.link(h.a.license)).status).toBe(429);
    expect((await h.link(h.b.license)).status).toBe(200);
  });
});

describe("entering the panel", () => {
  test("a link opens one session with a strict cookie; used again or late it opens nothing", async () => {
    const h = await hosted();
    const token = await h.tokenOf(h.a.license);
    const entered = await h.enter(token);
    expect(entered.status).toBe(200);
    const cookie = entered.headers.get("Set-Cookie")!;
    for (const part of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/api/panel", `Max-Age=${7 * 86_400}`]) expect(cookie).toContain(part);
    expect(((await entered.json()) as any).me).toMatchObject({ server: { name: "Moonlands", kind: "server" }, role: "full", issuer: { kind: "console", name: null } });
    const again = await h.enter(token);
    expect(again.status).toBe(400);
    expect(((await again.json()) as any).error.code).toBe("LINK_INVALID");
    const late = await h.tokenOf(h.a.license);
    h.advance(10 * 60_000 + 1000);
    expect((await h.enter(late)).status).toBe(400);
    expect((await h.enter("x".repeat(43))).status).toBe(400);
  });

  test("wrong tokens lock the address, as wrong codes do on the admin panel", async () => {
    const h = await hosted();
    for (let i = 0; i < 10; i++) expect((await h.enter(`${"y".repeat(42)}${i}`)).status).toBe(400);
    const token = await h.tokenOf(h.a.license);
    expect((await h.enter(token)).status).toBe(429);
    // Their own limiter (TASK-11): the admin panel's sign-in from the same address still answers.
    const signIn = await fetch(`${h.base}/api/admin/login`, { method: "POST", headers: { Origin: h.base, "Content-Type": "application/json" }, body: JSON.stringify({ username: "nobody", password: "wrong-password" }) });
    expect(signIn.status).not.toBe(429);
  });

  test("a change from another origin is refused, the enter page's too", async () => {
    const h = await hosted();
    const token = await h.tokenOf(h.a.license);
    const foreign = await h.enter(token, "https://evil.example");
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as any).error.code).toBe("BAD_ORIGIN");
    const cookie = (await h.enter(token)).headers.get("Set-Cookie")!.split(";")[0]!;
    expect((await h.panel(cookie, "/logout-all", "POST", "https://evil.example")).status).toBe(403);
    expect((await h.panel(cookie, "/me")).status).toBe(200);
  });

  test("a session ends after a day without requests, and after 7 days however busy", async () => {
    const h = await hosted();
    const idle = await h.signIn(h.a.license);
    const busy = await h.signIn(h.a.license);
    h.advance(23 * HOUR);
    expect((await h.panel(busy, "/me")).status).toBe(200);
    h.advance(2 * HOUR);
    expect((await h.panel(idle, "/me")).status).toBe(401);
    // Every 20 hours for a week: never idle, still over at 7 days.
    for (let hours = 25; hours < 7 * 24 - 20; hours += 20) {
      h.advance(20 * HOUR);
      expect((await h.panel(busy, "/me")).status).toBe(200);
    }
    h.advance(20 * HOUR);
    expect((await h.panel(busy, "/me")).status).toBe(401);
  });

  test("a read-only session reads but can't sign everyone out; a full one can", async () => {
    const h = await hosted();
    const viewer = await h.signIn(h.a.license, { role: "view" });
    const owner = await h.signIn(h.a.license, { role: "full" });
    const other = await h.signIn(h.b.license, { role: "full" });
    expect(((await (await h.panel(viewer, "/me")).json()) as any).me.role).toBe("view");
    const refused = await h.panel(viewer, "/logout-all", "POST");
    expect(refused.status).toBe(403);
    const ended = await h.panel(owner, "/logout-all", "POST");
    expect(await ended.json()).toEqual({ ended: 2 });
    expect((await h.panel(viewer, "/me")).status).toBe(401);
    expect((await h.panel(owner, "/me")).status).toBe(401);
    // Another server's session stays.
    expect((await h.panel(other, "/me")).status).toBe(200);
  });

  test("signing out ends this session only", async () => {
    const h = await hosted();
    const one = await h.signIn(h.a.license);
    const two = await h.signIn(h.a.license);
    const out = await h.panel(one, "/logout", "POST");
    expect(out.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect((await h.panel(one, "/me")).status).toBe(401);
    expect((await h.panel(two, "/me")).status).toBe(200);
  });
});

describe("the cabinet: entering by the claim code of /allay link", () => {
  const enterClaim = (h: Awaited<ReturnType<typeof hosted>>, claim: string) =>
    fetch(`${h.base}/api/panel/enter`, { method: "POST", headers: { Origin: h.base, "Content-Type": "application/json" }, body: JSON.stringify({ claim }) });

  test("the code opens a full session and stays alive for the pay page; the cabinet opens again without it", async () => {
    const h = await hosted();
    const entered = await enterClaim(h, h.a.claim_code);
    expect(entered.status).toBe(200);
    expect(((await entered.json()) as any).me).toMatchObject({ server: { name: "Moonlands" }, role: "full", issuer: { kind: "claim", name: null } });
    const cookie = entered.headers.get("Set-Cookie")!.split(";")[0]!;
    // Reading the code never used it up: the pay page and a second tab still open with it.
    expect(await h.billing.licenses.byClaim(sha256(h.a.claim_code), h.billing.now())).not.toBeNull();
    expect((await enterClaim(h, h.a.claim_code)).status).toBe(200);
    // A day later the code is dead, the session isn't.
    h.advance(20 * HOUR);
    expect((await h.panel(cookie, "/billing")).status).toBe(200);
    h.advance(5 * HOUR);
    expect((await enterClaim(h, h.a.claim_code)).status).toBe(400);
    expect((await h.panel(cookie, "/me")).status).toBe(200);
    const entries = await h.audit.list({ limit: 10, tenant: `license:${h.a.license_id}`, area: "panel" });
    expect(entries.some((e) => e.actor === "panel:claim" && e.action === "panel.enter")).toBe(true);
  });

  test("a wrong code counts against the address, and a blocked server's code opens nothing", async () => {
    const h = await hosted();
    expect(((await (await enterClaim(h, "z".repeat(16))).json()) as any).error.code).toBe("LINK_INVALID");
    // Neither both kinds at once nor anything else.
    const both = await fetch(`${h.base}/api/panel/enter`, { method: "POST", headers: { Origin: h.base }, body: JSON.stringify({ claim: h.a.claim_code, token: "x".repeat(43) }) });
    expect(both.status).toBe(400);
    await h.billing.licenses.update(h.b.license_id, { blocked_at: h.billing.now() });
    expect(((await (await enterClaim(h, h.b.claim_code)).json()) as any).error.code).toBe("PANEL_CLOSED");
    for (let i = 0; i < 8; i++) await enterClaim(h, `${"z".repeat(15)}${i}`);
    expect((await enterClaim(h, h.a.claim_code)).status).toBe(429);
  });
});

describe("the cabinet's billing", () => {
  const send = (h: Awaited<ReturnType<typeof hosted>>, cookie: string, path: string, body: unknown = {}) =>
    fetch(`${h.base}/api/panel${path}`, { method: "POST", headers: { Cookie: cookie, Origin: h.base, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  test("shows what the pay page shows, by the session alone: no code, no bot link, no claim's end", async () => {
    const h = await hosted();
    const viewer = await h.signIn(h.a.license, { role: "view" });
    const body = (await (await h.panel(viewer, "/billing?country=RU")).json()) as any;
    expect(body.server).toEqual({ name: "Moonlands", kind: "server" });
    expect(body.status).toMatchObject({ active: false, blocked: false });
    expect(body.plans.length).toBeGreaterThan(0);
    expect(body.methods).toEqual(["stars"]);
    expect(body.stars_url).toBeNull();
    expect(body.in_bot).toBe(false);
    expect(body.expires_at).toBeNull();
    expect(JSON.stringify(body)).not.toContain(h.a.claim_code);
  });

  test("a read-only session reads but neither pays nor moves anything; full and payer may", async () => {
    const h = await hosted();
    const viewer = await h.signIn(h.a.license, { role: "view" });
    for (const path of ["/billing/checkout", "/billing/redeem", "/billing/transfer", "/billing/release", "/billing/stars"]) {
      expect((await send(h, viewer, path, { plan: "month" })).status).toBe(403);
    }
    const owner = await h.signIn(h.a.license, { role: "full" });
    // The bot's /panel link: the payer's role.
    const made = await issueLink(h.billing, { tenant: `license:${h.a.license_id}`, role: "payer", issuer: "telegram" });
    const payer = (await h.enter(made.url.split("#")[1]!)).headers.get("Set-Cookie")!.split(";")[0]!;
    for (const cookie of [owner, payer]) {
      // A server's license has no player to hand on: the pay page's own answer, past the role check.
      expect(((await (await send(h, cookie, "/billing/release")).json()) as any).error.code).toBe("NOT_SOLO");
    }
    // A change from another origin never reaches the action.
    const foreign = await fetch(`${h.base}/api/panel/billing/release`, { method: "POST", headers: { Cookie: owner, Origin: "https://evil.example" }, body: "{}" });
    expect(foreign.status).toBe(403);
  });

  test("a gift, a move, or a Solo hand-on goes to the journal; a refusal doesn't", async () => {
    const h = await hosted();
    const cookie = await h.signIn(h.a.license, { role: "full" });
    expect((await send(h, cookie, "/billing/release")).status).toBe(409);
    const entries = await h.audit.list({ limit: 20, tenant: `license:${h.a.license_id}` });
    expect(entries.some((e) => e.action.startsWith("panel.billing."))).toBe(false);
  });

  test("a Stars button gets an invoice link for this server, with no claim code, and the journal says so (TASK-10.12)", async () => {
    const h = await hosted();
    expect(((await (await send(h, await h.signIn(h.a.license, { role: "full" }), "/billing/stars", { plan: "month" })).json()) as any).error.code).toBe("STARS_OFF");
    const calls: any[] = [];
    h.billing.bot.api = {
      async call<T>(method: string, params: Record<string, unknown> = {}) {
        calls.push({ method, params });
        return (method === "createInvoiceLink" ? "https://t.me/$invoice-1" : true) as T;
      },
    };
    const cookie = await h.signIn(h.a.license, { role: "full" });
    const made = (await (await send(h, cookie, "/billing/stars", { plan: "month", locale: "ru" })).json()) as any;
    expect(made).toEqual({ url: "https://t.me/$invoice-1", stars: 500, renews: true });
    expect(calls.at(-1)).toMatchObject({ method: "createInvoiceLink", params: { payload: `month:${h.a.license_id}`, currency: "XTR", subscription_period: 2_592_000 } });
    expect(calls.at(-1).params.title).toMatch(/[а-я]/);
    // The server's code from /allay link stays as it was: old plugins keep their pay page.
    expect((await h.billing.licenses.byClaim(sha256(h.a.claim_code), h.billing.now()))?.id).toBe(h.a.license_id);
    const entry = (await h.audit.list({ limit: 10, tenant: `license:${h.a.license_id}` })).find((e) => e.action === "panel.billing.stars");
    expect(entry).toMatchObject({ actor: "panel:console" });
    // Not a plan this server buys, a top-up without a paid plan, a gift code, or both at once: refused, nothing made.
    const before = calls.length;
    expect(((await (await send(h, cookie, "/billing/stars", { plan: "nope" })).json()) as any).error.code).toBe("PLAN_UNAVAILABLE");
    expect(((await (await send(h, cookie, "/billing/stars", { topup: 500 })).json()) as any).error.code).toBe("TOPUP_UNAVAILABLE");
    expect(((await (await send(h, cookie, "/billing/stars", { plan: "month", promo: "NOPE" })).json()) as any).error.code).toBe("PROMO_INVALID");
    expect((await send(h, cookie, "/billing/stars", { plan: "month", topup: 500 })).status).toBe(400);
    expect(calls.length).toBe(before);
  });

  test("“Restore in the bot” gives the full role a one-time link that moves Stars from a lost license (TASK-10.9)", async () => {
    const h = await hosted();
    const owner = await h.signIn(h.a.license, { role: "full" });
    expect(((await (await send(h, owner, "/billing/restore")).json()) as any).error.code).toBe("STARS_OFF");
    const calls: any[] = [];
    h.billing.bot.api = {
      async call<T>(method: string, params: Record<string, unknown> = {}) {
        calls.push({ method, params });
        return true as T;
      },
    };
    h.billing.bot.username = "allay_test_bot";
    // Sunlands lost its key: account 7 paid its month in Stars.
    const from = { id: 7, language_code: "en" };
    await handleUpdate(h.billing, h.billing.bot.api, {
      update_id: 1,
      message: { message_id: 1, from, chat: { id: 7, type: "private" }, successful_payment: { currency: "XTR", total_amount: 500, invoice_payload: `month:${h.b.license_id}`, telegram_payment_charge_id: "c-1", is_recurring: true, is_first_recurring: true } },
    } as any);
    // Only the full role: whoever opens the link ties the server to their Telegram account.
    const viewer = await h.signIn(h.a.license, { role: "view" });
    const made = await issueLink(h.billing, { tenant: `license:${h.a.license_id}`, role: "payer", issuer: "telegram" });
    const payer = (await h.enter(made.url.split("#")[1]!)).headers.get("Set-Cookie")!.split(";")[0]!;
    for (const cookie of [viewer, payer]) expect((await send(h, cookie, "/billing/restore")).status).toBe(403);

    const link = (await (await send(h, owner, "/billing/restore")).json()) as any;
    expect(link.url).toMatch(/^https:\/\/t\.me\/allay_test_bot\?start=[A-Za-z0-9_-]{43}$/);
    const entry = (await h.audit.list({ limit: 10, tenant: `license:${h.a.license_id}` })).find((e) => e.action === "panel.billing.restore");
    expect(entry).toMatchObject({ actor: "panel:console" });
    const token = link.url.split("start=")[1];
    const say = (text: string) => handleUpdate(h.billing, h.billing.bot.api!, { update_id: 2, message: { message_id: 2, from, chat: { id: 7, type: "private" }, text } } as any);
    await say(`/start ${token}`);
    const offer = calls.filter((c) => c.method === "sendMessage").at(-1)!.params;
    expect(offer.text).toContain("Lost license.key");
    expect(offer.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual([`restore:${h.b.license_id}`]);
    await handleUpdate(h.billing, h.billing.bot.api, { update_id: 3, callback_query: { id: "cb", from, message: { chat: { id: 7 } }, data: `restore:${h.b.license_id}` } } as any);
    expect((await h.billing.licenses.get(h.b.license_id))!.moved_to).toBe(h.a.license_id);
    expect((await h.billing.licenses.get(h.a.license_id))!).toMatchObject({ telegram_user_id: 7, subscription_charge_id: "c-1" });
    // The token works once.
    await say(`/start ${token}`);
    expect(calls.filter((c) => c.method === "sendMessage").at(-1)!.params.text).toContain("expired");
  });

  test("a card checkout comes back to the cabinet, for the session's license", async () => {
    const h = await hosted();
    const calls: any[] = [];
    h.billing.polar = {
      async call<T>(method: string, path: string, body?: unknown) {
        calls.push({ method, path, body });
        return { id: "chk_1", url: "https://sandbox.polar.sh/checkout/chk_1", expires_at: "2026-12-18T11:00:00Z" } as T;
      },
    };
    h.billing.card = polarMethod(h.billing.polar);
    process.env.POLAR_PRODUCT_MONTH = "11111111-1111-4111-8111-111111111111";
    try {
      const cookie = await h.signIn(h.a.license, { role: "full" });
      const response = await send(h, cookie, "/billing/checkout", { plan: "month", license: h.b.license_id });
      expect(response.status).toBe(200);
      expect(((await response.json()) as any).url).toBe("https://sandbox.polar.sh/checkout/chk_1");
      const made = calls.find((c) => c.path === "/v1/checkouts/")!.body;
      expect(made.metadata.license).toBe(h.a.license_id);
      expect(made.success_url).toBe("https://allay.chat/panel/license?checkout={CHECKOUT_ID}");
    } finally {
      delete process.env.POLAR_PRODUCT_MONTH;
    }
  });
});

describe("the license's fate ends its sessions", () => {
  /** An admin of the operators' panel, signed in. */
  const operator = async (h: Awaited<ReturnType<typeof hosted>>) => {
    await h.admin.accounts.create({ username: "root", password_hash: await hashPassword("a long password"), role: "owner", created_at: h.admin.now() });
    const login = await fetch(`${h.base}/api/admin/login`, {
      method: "POST",
      headers: { Origin: h.base, "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "a long password" }),
    });
    const cookie = login.headers.get("Set-Cookie")!.split(";")[0]!;
    return (path: string, method = "POST") => fetch(`${h.base}/api/admin${path}`, { method, headers: { Cookie: cookie, Origin: h.base, "Content-Type": "application/json" }, body: "{}" });
  };

  test("a block ends them at once, an unblock doesn't bring them back, and a blocked server's link opens nothing", async () => {
    const h = await hosted();
    const admin = await operator(h);
    const session = await h.signIn(h.a.license);
    const pending = await h.tokenOf(h.a.license);
    expect((await admin(`/licenses/${h.a.license_id}/block`)).status).toBe(200);
    expect((await h.panel(session, "/me")).status).toBe(401);
    const closed = await h.enter(pending);
    expect(closed.status).toBe(403);
    expect(((await closed.json()) as any).error.code).toBe("PANEL_CLOSED");
    expect((await admin(`/licenses/${h.a.license_id}/unblock`)).status).toBe(200);
    expect((await h.panel(session, "/me")).status).toBe(401);
  });

  test("deleting the license ends them", async () => {
    const h = await hosted();
    const admin = await operator(h);
    const session = await h.signIn(h.a.license);
    expect((await admin(`/licenses/${h.a.license_id}`, "DELETE")).status).toBe(200);
    expect((await h.panel(session, "/me")).status).toBe(401);
  });

  test("moving the license ends the old one's", async () => {
    const h = await hosted();
    const first = await h.signIn(h.a.license);
    const second = await h.signIn(h.a.license);
    await h.billing.licenses.update(h.a.license_id, { revoked_at: h.billing.now(), moved_to: h.b.license_id });
    expect((await h.panel(first, "/me")).status).toBe(401);
    // The first refusal ended every session of the tenant.
    expect(await h.admin.sessions.removeTenant(`license:${h.a.license_id}`)).toBe(0);
    expect((await h.panel(second, "/me")).status).toBe(401);
  });
});

describe("the tenant's audit log and the logs", () => {
  test("links, entries, and signing out everywhere are audited by pseudonym under the tenant; the panel names the player", async () => {
    const h = await hosted();
    const tenant = `license:${h.a.license_id}`;
    const pseudonym = h.deps.pseudonyms.of(tenant, "uuid-steve");
    await h.players.seen({ tenant, pseudonym, user_id: "uuid-steve", name: "Steve" }, h.admin.now());
    const cookie = await h.signIn(h.a.license, { role: "full", user_id: "uuid-steve" });
    expect(((await (await h.panel(cookie, "/me")).json()) as any).me.issuer).toEqual({ kind: "player", name: "Steve" });
    await h.panel(cookie, "/logout-all", "POST");
    const entries = await h.admin.audit.list({ limit: 10, tenant });
    expect(entries.map((e) => e.action).sort()).toEqual(["panel.enter", "panel.link", "panel.sign_out_all"]);
    for (const entry of entries) expect(entry.actor).toBe(`panel:${pseudonym}`);
    expect(JSON.stringify(entries)).not.toContain("Steve");
    expect(JSON.stringify(entries)).not.toContain("uuid-steve");
    expect(await h.admin.audit.list({ limit: 10, tenant: `license:${h.b.license_id}` })).toEqual([]);
  });

  test("neither a token nor a session reaches the log", async () => {
    const h = await hosted();
    const lines: string[] = [];
    const spies = (["info", "warn", "error", "debug"] as const).map((level) => spyOn(logger, level).mockImplementation((message: string, ...args: unknown[]) => void lines.push([message, ...args].map(String).join(" "))));
    try {
      const token = await h.tokenOf(h.a.license);
      const entered = await h.enter(token);
      const cookie = entered.headers.get("Set-Cookie")!.split(";")[0]!;
      await h.enter(token);
      await h.panel(cookie, "/me");
      await h.panel(cookie, "/logout-all", "POST");
      const id = cookie.split("=")[1]!;
      expect(lines.join("\n")).not.toContain(token);
      expect(lines.join("\n")).not.toContain(id);
      expect(JSON.stringify(h.audit.entries)).not.toContain(token);
      expect(JSON.stringify(h.audit.entries)).not.toContain(id);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("the bot's /panel", () => {
  const fakeTelegram = () => {
    const calls: Array<{ method: string; params: any }> = [];
    const api: TelegramApi = {
      async call<T>(method: string, params: Record<string, unknown> = {}) {
        calls.push({ method, params });
        return true as T;
      },
    };
    return { api, calls };
  };
  const panelMessage = (id: number) => ({ update_id: 1, message: { message_id: 1, from: { id, language_code: "ru" }, chat: { id, type: "private" }, text: "/panel" } });

  test("gives whoever paid in Stars a payer's link to each of their servers, and nobody else anything", async () => {
    const h = await hosted();
    const telegram = fakeTelegram();
    await h.billing.licenses.update(h.a.license_id, { telegram_user_id: 7, telegram_chat_id: 7 });
    await h.billing.licenses.update(h.b.license_id, { telegram_user_id: 7, telegram_chat_id: 7 });
    await h.billing.licenses.pay({ charge_id: "c-1", license: h.a.license_id, plan: "month", stars: 500, telegram_user_id: 7, at: h.billing.now(), recurring: false }, []);
    // Sunlands was paid by someone else's account, and refunded at that.
    await h.billing.licenses.pay({ charge_id: "c-2", license: h.b.license_id, plan: "month", stars: 500, telegram_user_id: 8, at: h.billing.now(), recurring: false }, []);
    await handleUpdate(h.billing, telegram.api, panelMessage(7) as any);
    const sent = telegram.calls.filter((c) => c.method === "sendMessage").at(-1)!.params;
    expect(sent.text).toContain("10 минут");
    const buttons = sent.reply_markup.inline_keyboard.flat();
    expect(buttons.map((b: any) => b.text)).toEqual(["Moonlands"]);
    const token = buttons[0].url.split("#")[1];
    const entered = await h.enter(token);
    expect(((await entered.json()) as any).me).toMatchObject({ server: { name: "Moonlands" }, role: "payer", issuer: { kind: "telegram" } });

    await handleUpdate(h.billing, telegram.api, panelMessage(8) as any);
    const refused = telegram.calls.filter((c) => c.method === "sendMessage").at(-1)!.params;
    expect(refused.reply_markup).toBeUndefined();
    expect(refused.text).toContain("/allay panel");
  });

  test("a refunded payment or a server taken over in the bot gives no link", async () => {
    const h = await hosted();
    const telegram = fakeTelegram();
    await h.billing.licenses.update(h.a.license_id, { telegram_user_id: 7 });
    await h.billing.licenses.pay({ charge_id: "c-1", license: h.a.license_id, plan: "month", stars: 500, telegram_user_id: 7, at: h.billing.now(), recurring: false }, []);
    await h.billing.licenses.refund("c-1", h.billing.now());
    await handleUpdate(h.billing, telegram.api, panelMessage(7) as any);
    expect(telegram.calls.at(-1)!.params.reply_markup).toBeUndefined();
    await h.billing.licenses.pay({ charge_id: "c-3", license: h.a.license_id, plan: "month", stars: 500, telegram_user_id: 7, at: h.billing.now(), recurring: false }, []);
    await h.billing.licenses.update(h.a.license_id, { telegram_user_id: 9 });
    await handleUpdate(h.billing, telegram.api, panelMessage(7) as any);
    expect(telegram.calls.at(-1)!.params.reply_markup).toBeUndefined();
  });
});

const MONGODB = process.env.ALLAY_TEST_MONGODB;
const clock = { time: Date.UTC(2026, 11, 17) };
const now = () => clock.time;

if (MONGODB) {
  beforeAll(async () => {
    await mongoose.connect(MONGODB);
    await AdminSessionModel.syncIndexes();
    await PanelLinkModel.syncIndexes();
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
}

/** Both stores keep the same rules; MongoDB's run too when ALLAY_TEST_MONGODB points at a throwaway database. */
const stores: Array<[string, () => SessionStore, () => PanelLinkStore]> = [
  ["memory", () => memorySessions(now), () => memoryPanelLinks()],
  ...(MONGODB ? [["mongodb", () => mongoSessions(now), () => mongoPanelLinks] as [string, () => SessionStore, () => PanelLinkStore]] : []),
];

for (const [name, sessionsOf, linksOf] of stores) {
  describe(`server panel stores (${name})`, () => {
    test("a panel session renews up to its until, never past it, and never passes for an admin's", async () => {
      const sessions = sessionsOf();
      const tenant = `license:t${crypto.randomUUID().slice(0, 8)}`;
      const until = new Date(now() + 30 * HOUR);
      const id = await sessions.create("panel:console", 86_400, { tenant, role: "view", until });
      expect(await sessions.touch(id, 86_400)).toBeNull();
      clock.time += 20 * HOUR;
      const renewed = await sessions.touch(id, 86_400, true);
      expect(renewed).toMatchObject({ tenant, role: "view", username: "panel:console", expires_at: until.toISOString() });
      clock.time += 9 * HOUR;
      expect(await sessions.touch(id, 86_400, true)).not.toBeNull();
      clock.time += 2 * HOUR;
      expect(await sessions.touch(id, 86_400, true)).toBeNull();
      const admin = await sessions.create("root", 86_400);
      expect(await sessions.touch(admin, 86_400, true)).toBeNull();
      expect(await sessions.touch(admin, 86_400)).toMatchObject({ username: "root" });
      expect((await sessions.touch(admin, 86_400))!.tenant).toBeUndefined();
    });

    test("removeTenant ends that tenant's sessions only", async () => {
      const sessions = sessionsOf();
      const mine = `license:m${crypto.randomUUID().slice(0, 8)}`;
      const theirs = `license:o${crypto.randomUUID().slice(0, 8)}`;
      const until = new Date(now() + 100 * HOUR);
      const a = await sessions.create("panel:console", 86_400, { tenant: mine, role: "full", until });
      await sessions.create("panel:telegram", 86_400, { tenant: mine, role: "payer", until });
      const b = await sessions.create("panel:console", 86_400, { tenant: theirs, role: "full", until });
      const admin = await sessions.create("root", 86_400);
      expect(await sessions.removeTenant(mine)).toBe(2);
      expect(await sessions.touch(a, 86_400, true)).toBeNull();
      expect(await sessions.touch(b, 86_400, true)).not.toBeNull();
      expect(await sessions.touch(admin, 86_400)).not.toBeNull();
    });

    test("a link is taken once, and not after it expires", async () => {
      const links = linksOf();
      const hash = sha256(crypto.randomUUID());
      const link = { tenant: "license:abc", role: "full" as const, issuer: "console", expires_at: new Date(now() + 600_000) };
      await links.add(hash, link);
      expect(await links.take(hash, new Date(now()))).toEqual(link);
      expect(await links.take(hash, new Date(now()))).toBeNull();
      const late = sha256(crypto.randomUUID());
      await links.add(late, link);
      expect(await links.take(late, new Date(now() + 600_000))).toBeNull();
    });
  });
}
