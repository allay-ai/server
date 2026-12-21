import { afterEach, describe, expect, test } from "bun:test";
import { serve, type Server } from "bun";
import { routes } from "../src/application/routes";
import { envAdminOf } from "../src/entities/admin/lib/admin";
import { handleAdmin } from "../src/features/admin/admin.controller";
import { handleAdminInit } from "../src/features/admin/init.controller";
import { handleAsk } from "../src/features/ask/ask.controller";
import { handleAskX } from "../src/features/askx/askx.controller";
import { createLicense, verifyLicense } from "../src/entities/license/lib/billing";
import { handleLicense } from "../src/features/billing/license.controller";
import { handleChat, handleToolResult } from "../src/features/chat/chat.controller";
import { handleHealth } from "../src/features/health/health.controller";
import { handleTelegram } from "../src/features/telegram/telegram.controller";
import { handleConsent, handleMemories, handleMemory, handlePrivacy, handleSession, handleUser } from "../src/features/users/users.controller";
import { handleServer } from "../src/features/servers/server.controller";
import { tenantValues } from "../src/shared/infra/settings/overrides";
import { AUTH, scripted, testAdmin, testBilling, testDeps, text, finish, thread } from "./helpers";

const handlers = {
  handleAsk, handleAskX, handleChat, handleToolResult, handleHealth, handleUser, handleSession, handleConsent, handlePrivacy, handleServer, handleMemories, handleMemory, handleLicense, handleTelegram,
  handleAdminInit, handleAdmin,
};
let server: Server<undefined> | undefined;

afterEach(() => server?.stop(true));

const PASSWORD = "correct horse battery";

const start = (options: Parameters<typeof testAdmin>[0] & { billing?: boolean } = {}) => {
  const { admin, audit, advance } = testAdmin(options);
  const deps = { ...testDeps(scripted([[...text("ok"), finish()]]).model, { billing: testBilling({ enabled: options.billing }) }), admin };
  server = serve({ port: 0, routes: routes(deps, handlers) });
  const base = `http://localhost:${server.port}`;
  let cookie = "";
  /** A browser on the panel's page: same origin, and it keeps the session cookie. */
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { Origin: base, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const set = response.headers.get("Set-Cookie");
    if (set) cookie = set.split(";")[0].endsWith("=") ? "" : set.split(";")[0];
    return { status: response.status, body: (await response.json().catch(() => null)) as any, headers: response.headers };
  };
  /** `/allay init` from the backend's own plugin, or from whoever sends [headers]. */
  const init = (headers: Record<string, string> = AUTH) =>
    fetch(`${base}/api/v2/admin/init`, { method: "POST", headers }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const codeOf = (url: string) => new URL(url).searchParams.get("code")!;
  return { admin, audit, advance, base, call, init, codeOf, signOut: () => (cookie = ""), session: () => cookie, deps };
};

describe("setup", () => {
  test("/allay init gives a single-use link that makes the first owner", async () => {
    const { call, init, codeOf, audit } = start({ env: { PUBLIC_URL: "https://mc.example/allay" } });
    expect((await call("GET", "/api/admin/state")).body).toMatchObject({ setup: "init", me: null, selfhosted: true });

    const link = await init();
    expect(link.status).toBe(200);
    expect(link.body.url).toStartWith("https://mc.example/allay/admin/setup?code=");
    const code = codeOf(link.body.url);

    const made = await call("POST", "/api/admin/setup", { code, username: "Mairwunnx", password: PASSWORD });
    expect(made.status).toBe(201);
    expect(made.body.me).toEqual({ username: "mairwunnx", role: "owner", env: false });
    expect(made.headers.get("Set-Cookie")).toContain("HttpOnly");
    expect(made.headers.get("Set-Cookie")).toContain("SameSite=Strict");
    expect((await call("GET", "/api/admin/me")).body.me.username).toBe("mairwunnx");

    // The code is spent, and /allay init now hands out recovery links instead.
    expect((await call("POST", "/api/admin/setup", { code, username: "other", password: PASSWORD })).status).toBe(409);
    expect(link.body.mode).toBe("setup");
    expect(await init()).toMatchObject({ status: 200, body: { url: expect.stringMatching(/^https:\/\/mc\.example\/allay\/admin\/recover\?code=/), mode: "recover" } });
    expect(audit.entries.map((e) => e.action)).toContain("setup");
    expect(JSON.stringify(audit.entries)).not.toContain(code);
  });

  test("a code dies after 30 minutes, and a new one replaces the old", async () => {
    const { call, init, codeOf, advance } = start();
    const first = codeOf((await init()).body.url);
    const second = codeOf((await init()).body.url);
    expect((await call("POST", "/api/admin/setup", { code: first, username: "owner", password: PASSWORD })).body.error.code).toBe("BAD_CODE");
    advance(31 * 60_000);
    expect((await call("POST", "/api/admin/setup", { code: second, username: "owner", password: PASSWORD })).body.error.code).toBe("BAD_CODE");
  });

  test("only the backend's own plugin gets a code from /allay init", async () => {
    const { init, admin } = start();
    expect(await init({})).toMatchObject({ status: 401, body: { error: { code: "TOKEN_REQUIRED" } } });
    expect(await init({ Authorization: "Bearer guessed-token-guessed-token-123" })).toMatchObject({ status: 401, body: { error: { code: "TOKEN_INVALID" } } });
    // Nothing was issued for them: a code someone else got would still work otherwise.
    expect(admin.setup.check("anything")).toBe(false);
    expect((await init()).status).toBe(200);
  });

  test("a self-hosted backend without PLUGIN_TOKEN answers no plugin at all", async () => {
    const { init } = start();
    const token = process.env.PLUGIN_TOKEN;
    try {
      delete process.env.PLUGIN_TOKEN;
      expect(await init()).toMatchObject({ status: 503, body: { error: { code: "TOKEN_NOT_SET" } } });
      process.env.PLUGIN_TOKEN = "too-short";
      expect(await init({ Authorization: "Bearer too-short" })).toMatchObject({ status: 503, body: { error: { code: "TOKEN_NOT_SET" } } });
    } finally {
      process.env.PLUGIN_TOKEN = token;
    }
  });

  test("a hosted backend refuses /allay init and takes the log's code", async () => {
    const { init, call, admin } = start({ selfHosted: false, billing: true });
    expect(await init({})).toMatchObject({ status: 401, body: { error: { code: "LICENSE_REQUIRED" } } });
    expect((await call("GET", "/api/admin/state")).body.setup).toBe("log");
    const { code } = admin.setup.issue(null);
    expect((await call("POST", "/api/admin/setup", { code, username: "owner", password: PASSWORD })).status).toBe(201);
  });

  test("an admin from the environment skips setup", async () => {
    const envAdmin = envAdminOf({ ADMIN_USERNAME: "Root", ADMIN_PASSWORD: PASSWORD });
    const { init, call } = start({ envAdmin });
    expect(await init()).toMatchObject({ status: 409, body: { error: { code: "ADMIN_EXISTS" } } });
    expect((await call("GET", "/api/admin/state")).body.setup).toBeNull();
    expect((await call("POST", "/api/admin/login", { username: "root", password: PASSWORD })).body.me).toEqual({ username: "root", role: "owner", env: true });
    expect((await call("DELETE", "/api/admin/accounts/root")).body.error.code).toBe("ENV_ADMIN");
  });

  test("ADMIN_PASSWORD_HASH works instead of the password", async () => {
    const hash = await Bun.password.hash(PASSWORD, { algorithm: "argon2id" });
    const envAdmin = envAdminOf({ ADMIN_USERNAME: "root", ADMIN_PASSWORD_HASH: hash })!;
    expect(await envAdmin.verify(PASSWORD)).toBe(true);
    expect(await envAdmin.verify("wrong password")).toBe(false);
  });

  test("a weak password or a bad name is refused", async () => {
    const { call, init, codeOf } = start();
    const code = codeOf((await init()).body.url);
    expect((await call("POST", "/api/admin/setup", { code, username: "owner", password: "short" })).body.fields.password).toBeDefined();
    expect((await call("POST", "/api/admin/setup", { code, username: "a b", password: PASSWORD })).body.fields.username).toBeDefined();
  });
});

const withOwner = async (options: Parameters<typeof start>[0] = {}) => {
  const ctx = start(options);
  // A hosted backend's code comes from its log, not from /allay init.
  const code = options.selfHosted === false ? ctx.admin.setup.issue(null).code : ctx.codeOf((await ctx.init()).body.url);
  await ctx.call("POST", "/api/admin/setup", { code, username: "owner", password: PASSWORD });
  return ctx;
};

describe("recovery", () => {
  const NEW = "a brand new password";

  test("/allay init gives a single-use link that sets a new password and signs in", async () => {
    const { call, init, codeOf, audit, signOut, admin } = await withOwner({ env: { PUBLIC_URL: "https://mc.example/allay" } });
    const link = await init();
    expect(link).toMatchObject({ status: 200, body: { mode: "recover", expires_at: "2026-10-18T12:30:00.000Z" } });
    expect(link.body.url).toStartWith("https://mc.example/allay/admin/recover?code=");
    const code = codeOf(link.body.url);
    // Recovery and setup codes are apart: this one makes no account.
    expect((await call("POST", "/api/admin/setup", { code, username: "intruder", password: NEW })).status).toBe(409);

    signOut();
    const done = await call("POST", "/api/admin/recover", { code, username: "Owner", password: NEW });
    expect(done.status).toBe(200);
    expect(done.body.me).toEqual({ username: "owner", role: "owner", env: false });
    expect(done.headers.get("Set-Cookie")).toContain("HttpOnly");
    expect((await call("GET", "/api/admin/me")).body.me.username).toBe("owner");

    signOut();
    expect((await call("POST", "/api/admin/login", { username: "owner", password: PASSWORD })).status).toBe(401);
    expect((await call("POST", "/api/admin/login", { username: "owner", password: NEW })).status).toBe(200);

    // Spent: the same code doesn't work twice.
    expect((await call("POST", "/api/admin/recover", { code, username: "owner", password: PASSWORD })).body.error.code).toBe("BAD_CODE");
    expect(audit.entries.find((e) => e.action === "recover")).toMatchObject({ actor: "owner", target: "owner" });
    expect(JSON.stringify(audit.entries)).not.toContain(code);
    expect(admin.setup.check(code)).toBe(false);
  });

  test("a new password ends every session of the account", async () => {
    const { call, init, codeOf, signOut, session } = await withOwner();
    const old = session();
    expect((await call("GET", "/api/admin/me")).status).toBe(200);
    const code = codeOf((await init()).body.url);
    // Recover from another browser, then come back with the first one's cookie.
    signOut();
    expect((await call("POST", "/api/admin/recover", { code, username: "owner", password: NEW })).status).toBe(200);
    const fresh = session();
    signOut();
    expect((await call("GET", "/api/admin/me", undefined, { Cookie: old })).status).toBe(401);
    expect((await call("GET", "/api/admin/me", undefined, { Cookie: fresh })).status).toBe(200);
  });

  test("a wrong code is refused, and ten from one address lock it out of recovery for a while", async () => {
    const { call, init, codeOf, advance } = await withOwner();
    const code = codeOf((await init()).body.url);
    for (let i = 0; i < 10; i++) {
      const wrong = await call("POST", "/api/admin/recover", { code: `x${i}`, username: "owner", password: NEW });
      expect(wrong).toMatchObject({ status: 400, body: { error: { code: "BAD_CODE" } } });
    }
    // Locked now, even with the right code.
    const locked = await call("POST", "/api/admin/recover", { code, username: "owner", password: NEW });
    expect(locked.status).toBe(429);
    expect(locked.body.retry_after).toBeGreaterThan(0);
    advance(16 * 60_000);
    const fresh = codeOf((await init()).body.url);
    expect((await call("POST", "/api/admin/recover", { code: fresh, username: "owner", password: NEW })).status).toBe(200);
  });

  test("a code dies after 30 minutes, and a new one replaces the old", async () => {
    const { call, init, codeOf, advance } = await withOwner();
    const first = codeOf((await init()).body.url);
    const second = codeOf((await init()).body.url);
    expect((await call("POST", "/api/admin/recover", { code: first, username: "owner", password: NEW })).body.error.code).toBe("BAD_CODE");
    advance(31 * 60_000);
    expect((await call("POST", "/api/admin/recover", { code: second, username: "owner", password: NEW })).body.error.code).toBe("BAD_CODE");
  });

  test("an unknown name keeps the code alive", async () => {
    const { call, init, codeOf } = await withOwner();
    const code = codeOf((await init()).body.url);
    expect((await call("POST", "/api/admin/recover", { code, username: "nobody", password: NEW })).body.error.code).toBe("NO_ACCOUNT");
    expect((await call("POST", "/api/admin/recover", { code, username: "owner", password: NEW })).status).toBe(200);
  });

  test("the environment's admin isn't recovered here, and a weak password is refused", async () => {
    const envAdmin = envAdminOf({ ADMIN_USERNAME: "root", ADMIN_PASSWORD: PASSWORD });
    const { call, init, codeOf } = start({ envAdmin });
    // Only the environment's admin: nothing to recover from the game.
    expect(await init()).toMatchObject({ status: 409, body: { error: { code: "ADMIN_EXISTS" } } });
    await call("POST", "/api/admin/login", { username: "root", password: PASSWORD });
    await call("POST", "/api/admin/accounts", { username: "helper", password: PASSWORD, role: "admin" });
    const code = codeOf((await init()).body.url);
    expect((await call("POST", "/api/admin/recover", { code, username: "root", password: NEW })).body.error.code).toBe("ENV_ADMIN");
    expect((await call("POST", "/api/admin/recover", { code, username: "helper", password: "short" })).body.fields.password).toBeDefined();
    expect((await call("POST", "/api/admin/login", { username: "root", password: PASSWORD })).status).toBe(200);
  });

  test("a hosted backend has no recovery from the game", async () => {
    const { call, init, admin } = await withOwner({ selfHosted: false, billing: true });
    expect(await init({})).toMatchObject({ status: 401, body: { error: { code: "LICENSE_REQUIRED" } } });
    const { code } = admin.recovery.issue();
    expect((await call("POST", "/api/admin/recover", { code, username: "owner", password: NEW })).body.error.code).toBe("NOT_SELFHOSTED");
  });
});

describe("sign-in", () => {
  test("wrong passwords lock the name for a while", async () => {
    const { call, signOut, advance } = await withOwner();
    signOut();
    for (let i = 0; i < 5; i++) expect((await call("POST", "/api/admin/login", { username: "owner", password: "wrong password!" })).status).toBe(401);
    const locked = await call("POST", "/api/admin/login", { username: "owner", password: PASSWORD });
    expect(locked.status).toBe(429);
    expect(locked.body.retry_after).toBeGreaterThan(0);
    advance(16 * 60_000);
    expect((await call("POST", "/api/admin/login", { username: "owner", password: PASSWORD })).status).toBe(200);
  });

  test("a request from another site is refused", async () => {
    const { call } = await withOwner();
    expect((await call("PUT", "/api/admin/settings", { version: 0, values: {} }, { Origin: "https://evil.example" })).status).toBe(403);
  });

  test("signing out ends the session", async () => {
    const { call } = await withOwner();
    expect((await call("POST", "/api/admin/logout")).status).toBe(200);
    expect((await call("GET", "/api/admin/me")).status).toBe(401);
  });

  test("a session lasts seven days from its last use", async () => {
    const { call, advance } = await withOwner();
    advance(6 * 86_400_000);
    expect((await call("GET", "/api/admin/me")).status).toBe(200);
    advance(6 * 86_400_000);
    expect((await call("GET", "/api/admin/me")).status).toBe(200);
    advance(8 * 86_400_000);
    expect((await call("GET", "/api/admin/me")).status).toBe(401);
  });
});

describe("roles", () => {
  test("a viewer reads, an admin changes settings, only an owner manages accounts", async () => {
    const { call, signOut } = await withOwner();
    expect((await call("POST", "/api/admin/accounts", { username: "viewer", password: PASSWORD, role: "viewer" })).status).toBe(201);
    expect((await call("POST", "/api/admin/accounts", { username: "helper", password: PASSWORD, role: "admin" })).status).toBe(201);

    signOut();
    await call("POST", "/api/admin/login", { username: "viewer", password: PASSWORD });
    expect((await call("GET", "/api/admin/settings")).status).toBe(200);
    expect((await call("PUT", "/api/admin/settings", { version: 0, values: { MAX_AGENT_STEPS: 9 } })).status).toBe(403);
    expect((await call("GET", "/api/admin/accounts")).status).toBe(403);

    signOut();
    await call("POST", "/api/admin/login", { username: "helper", password: PASSWORD });
    expect((await call("PUT", "/api/admin/settings", { version: 0, values: { MAX_AGENT_STEPS: 9 } })).status).toBe(200);
    expect((await call("GET", "/api/admin/accounts")).status).toBe(403);
  });

  test("a new role or password signs the account out everywhere", async () => {
    const { call, signOut } = await withOwner();
    await call("POST", "/api/admin/accounts", { username: "helper", password: PASSWORD, role: "admin" });
    signOut();
    await call("POST", "/api/admin/login", { username: "helper", password: PASSWORD });
    const helper = await call("GET", "/api/admin/me");
    expect(helper.status).toBe(200);
    signOut();
    await call("POST", "/api/admin/login", { username: "owner", password: PASSWORD });
    await call("PATCH", "/api/admin/accounts/helper", { role: "viewer" });
    signOut();
    // The helper's old cookie is gone; signing in again gives the new role.
    expect((await call("POST", "/api/admin/login", { username: "helper", password: PASSWORD })).body.me.role).toBe("viewer");
  });

  test("the last owner can't be removed or demoted", async () => {
    const { call } = await withOwner();
    expect((await call("PATCH", "/api/admin/accounts/owner", { role: "admin" })).body.error.code).toBe("LAST_OWNER");
    expect((await call("DELETE", "/api/admin/accounts/owner")).body.error.code).toBe("LAST_OWNER");
  });
});

describe("settings in the panel", () => {
  test("a change applies to the next read and lands in the audit log, secrets masked", async () => {
    const { call, admin, audit } = await withOwner();
    const before = (await call("GET", "/api/admin/settings")).body;
    expect(before.fields.find((f: any) => f.key === "MAX_AGENT_STEPS")).toMatchObject({ value: 26, source: "default" });
    // A self-hosted backend has no billing or bot fields.
    expect(before.fields.some((f: any) => f.group === "billing" || f.group === "telegram")).toBe(false);

    const saved = await call("PUT", "/api/admin/settings", { version: before.version, values: { MAX_AGENT_STEPS: 11, PERPLEXITY_API_KEY: "pplx-0123456789abcdefWXYZ" } });
    expect(saved.body).toEqual({ version: 1, changed: ["MAX_AGENT_STEPS", "PERPLEXITY_API_KEY"] });
    expect(admin.settings.get("MAX_AGENT_STEPS")).toBe(11);

    const after = (await call("GET", "/api/admin/settings")).body;
    expect(JSON.stringify(after)).not.toContain("0123456789abcdef");
    const entry = audit.entries.find((e) => e.action === "settings.update")!;
    expect(entry.changes).toEqual([
      { field: "MAX_AGENT_STEPS", old: "unset", new: "11" },
      { field: "PERPLEXITY_API_KEY", old: "unset", new: "set …WXYZ" },
    ]);

    expect((await call("PUT", "/api/admin/settings", { version: 0, values: { MAX_AGENT_STEPS: 12 } })).status).toBe(409);
  });

  test("a field the environment sets is locked", async () => {
    const { call } = await withOwner({ env: { MAX_AGENT_STEPS: "6" } });
    const field = (await call("GET", "/api/admin/settings")).body.fields.find((f: any) => f.key === "MAX_AGENT_STEPS");
    expect(field).toMatchObject({ value: 6, source: "env" });
    expect((await call("PUT", "/api/admin/settings", { version: 0, values: { MAX_AGENT_STEPS: 9 } })).body.error.code).toBe("LOCKED");
  });

  test("a model OpenRouter doesn't know, or one without tools, is refused", async () => {
    const { call, deps } = await withOwner();
    deps.billing.net.fetch = async () => Response.json({ data: [{ id: "good/model", supported_parameters: ["tools"] }, { id: "chat/only", supported_parameters: ["temperature"] }] });
    expect((await call("PUT", "/api/admin/settings", { version: 0, values: { OPENROUTER_API_MODEL: "made/up" } })).body.fields.OPENROUTER_API_MODEL).toContain("doesn't know");
    expect((await call("PUT", "/api/admin/settings", { version: 0, values: { OPENROUTER_API_MODEL: "chat/only" } })).body.fields.OPENROUTER_API_MODEL).toContain("tools");
    expect((await call("PUT", "/api/admin/settings", { version: 0, values: { OPENROUTER_API_MODEL: "good/model" } })).status).toBe(200);
    // An alias that follows a line of models isn't in the catalog, and passes.
    expect((await call("PUT", "/api/admin/settings", { version: 1, values: { OPENROUTER_API_MODEL: "~openai/gpt-luna-latest" } })).status).toBe(200);
  });
});

describe("billing in the panel", () => {
  const paid = async (ctx: Awaited<ReturnType<typeof withOwner>>) => {
    const { billing } = ctx.deps;
    const now = billing.now();
    await billing.licenses.create({ id: "lic1", secret_hash: "x", name: "Moonlands", created_at: now, renews: true, telegram_user_id: 7 });
    await billing.licenses.pay(
      { charge_id: "ch1", license: "lic1", plan: "month", stars: 500, telegram_user_id: 7, at: now, recurring: true },
      [{ budget: 3, starts: new Date(now.getTime() - 1000), ends: new Date(now.getTime() + 30 * 86_400_000) }],
    );
    await billing.licenses.update("lic1", { plan: "month", last_payment_at: now, subscription_charge_id: "ch1" });
  };

  test("a self-hosted backend has no billing pages", async () => {
    const { call } = await withOwner();
    expect((await call("GET", "/api/admin/licenses")).body.error.code).toBe("BILLING_OFF");
  });

  test("licenses show in dollars, and admins grant, extend, and block", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    const { call, audit } = ctx;
    const list = (await call("GET", "/api/admin/licenses")).body;
    expect(list.licenses[0]).toMatchObject({ id: "lic1", name: "Moonlands", status: "active", plan: "month", budget: 3, spent: 0, renews: true });

    expect((await call("POST", "/api/admin/licenses/lic1/grant", { usd: 2, days: 10 })).status).toBe(200);
    expect((await call("GET", "/api/admin/licenses/lic1")).body.license.budget).toBe(5);

    const before = (await call("GET", "/api/admin/licenses/lic1")).body.license.paid_until;
    const extended = await call("POST", "/api/admin/licenses/lic1/extend", { days: 7 });
    expect(Date.parse(extended.body.paid_until) - Date.parse(before)).toBe(7 * 86_400_000);

    // A blocked server can't ask, so its subscription stops charging.
    const calls: Array<{ method: string; params: any }> = [];
    ctx.deps.billing.bot.api = { call: async <T>(method: string, params?: any) => (calls.push({ method, params }), true as T) };
    const blocked = (await call("POST", "/api/admin/licenses/lic1/block")).body.license;
    expect(blocked).toMatchObject({ status: "blocked", renews: false });
    expect(calls).toEqual([{ method: "editUserStarSubscription", params: { user_id: 7, telegram_payment_charge_id: "ch1", is_canceled: true } }]);
    expect(audit.entries.map((e) => e.action)).toEqual(expect.arrayContaining(["license.grant", "license.extend", "license.block"]));
  });

  test("a license whose subscription moved names where it went, and the new one where it came from", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    const { call, deps } = ctx;
    const now = deps.billing.now();
    await deps.billing.licenses.create({ id: "old1", secret_hash: "x", created_at: now, renews: false, revoked_at: now, moved_to: "new1", moved_at: now });
    await deps.billing.licenses.create({ id: "new1", secret_hash: "y", created_at: now, renews: false });
    expect((await call("GET", "/api/admin/licenses/old1")).body.license).toMatchObject({ status: "revoked", moved_to: "new1", moved_at: now.toISOString(), moved_from: [], unended_subscription: null });
    // A subscription a switch replaced that its provider didn't end (TASK-11.2) shows on the license's page.
    await deps.billing.licenses.update("new1", { unended_subscription: "o1" });
    expect((await call("GET", "/api/admin/licenses/new1")).body.license).toMatchObject({ unended_subscription: "o1" });
    expect((await call("GET", "/api/admin/licenses/new1")).body.license).toMatchObject({ moved_to: null, moved_from: ["old1"] });
  });

  test("an admin gives a license a trial by hand; it counts against the shared windows, and its fingerprints go with it", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    const { call, audit, deps } = ctx;
    const now = deps.billing.now();
    await deps.billing.licenses.create({ id: "new1", secret_hash: "x", name: "Moonlands", created_at: now, renews: false });
    await deps.billing.trials.prints.add({ license: "new1", grant: "g0", address: "a".repeat(32), name: "moonlands", at: now });
    expect((await call("GET", "/api/admin/billing/trial")).body).toMatchObject({ on: true, budget: 0.1, days: 7, started: 0 });

    const given = await call("POST", "/api/admin/licenses/new1/trial");
    expect(given.status).toBe(200);
    expect(given.body.grant).toMatchObject({ budget: 0.1, trial: true });
    const detail = (await call("GET", "/api/admin/licenses/new1")).body;
    expect(detail.license).toMatchObject({ status: "trial", trial: { shared: false } });
    expect(detail.grants[0]).toMatchObject({ trial: true, shared: false });
    expect(detail.prints).toEqual([expect.objectContaining({ name: "moonlands", address: true })]);
    const pressure = (await call("GET", "/api/admin/billing/trial")).body;
    expect(pressure.windows.map((w: any) => w.used)).toEqual([0.1, 0.1, 0.1]);
    expect(audit.entries.find((e) => e.action === "license.trial")).toMatchObject({ target: "new1" });

    expect((await call("DELETE", "/api/admin/licenses/new1")).status).toBe(200);
    expect(await deps.billing.trials.prints.of("new1", now)).toHaveLength(0);
  });

  test("deleting a paid license anyway stops its subscription first", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    const calls: string[] = [];
    ctx.deps.billing.bot.api = { call: async <T>(method: string) => (calls.push(method), true as T) };
    expect((await ctx.call("DELETE", "/api/admin/licenses/lic1", { force: true })).body).toMatchObject({ deleted: true, forced: true });
    expect(calls).toEqual(["editUserStarSubscription"]);
  });

  test("a refund goes through the bot and closes the period", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    const calls: string[] = [];
    ctx.deps.billing.bot.api = { call: async <T>(method: string) => (calls.push(method), true as T) };
    const refunded = await ctx.call("POST", "/api/admin/payments/ch1/refund");
    expect(refunded.body).toEqual({ refunded: true, stars: 500 });
    expect(calls).toEqual(["refundStarPayment", "editUserStarSubscription"]);
    expect((await ctx.call("GET", "/api/admin/licenses/lic1")).body.license.status).toBe("expired");
    expect((await ctx.call("POST", "/api/admin/payments/ch1/refund")).status).toBe(404);
  });

  test("a license's refund returns every payment, stops the subscription, and revokes its key", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    const { billing } = ctx.deps;
    const now = billing.now();
    await billing.licenses.pay({ charge_id: "ch2", license: "lic1", plan: "week", stars: 150, telegram_user_id: 7, at: now, recurring: false }, [
      { budget: 0.75, starts: now, ends: new Date(now.getTime() + 7 * 86_400_000) },
    ]);
    await billing.licenses.refund("ch2", now);
    await billing.licenses.pay({ charge_id: "ch3", license: "lic1", plan: "week", stars: 150, telegram_user_id: 7, at: now, recurring: false }, [
      { budget: 0.75, starts: now, ends: new Date(now.getTime() + 7 * 86_400_000) },
    ]);
    const made = await createLicense(billing);
    const secret = made.license.split(".")[1];
    await billing.licenses.update("lic1", { secret_hash: (await billing.licenses.get(made.license_id))!.secret_hash, telegram_chat_id: 7, language: "ru" });

    const calls: Array<{ method: string; params: any }> = [];
    billing.bot.api = { call: async <T>(method: string, params?: any) => (calls.push({ method, params }), true as T) };
    const done = await ctx.call("POST", "/api/admin/licenses/lic1/refund");
    expect(done.body).toEqual({ revoked: true, stars: 650, card: [], payments: 2 });
    expect(calls.filter((c) => c.method === "refundStarPayment").map((c) => c.params.telegram_payment_charge_id).sort()).toEqual(["ch1", "ch3"]);
    expect(calls.some((c) => c.method === "editUserStarSubscription" && c.params.is_canceled)).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: "sendMessage", params: { chat_id: 7 } });
    expect(calls.at(-1)!.params.text).toContain("650 ⭐");

    const view = (await ctx.call("GET", "/api/admin/licenses/lic1")).body;
    expect(view.license).toMatchObject({ status: "revoked", renews: false });
    expect(view.payments.every((p: any) => p.refunded_at)).toBe(true);
    expect(await verifyLicense(billing, `Bearer lic1.${secret}`)).toMatchObject({ code: "LICENSE_INVALID" });
    for (const action of ["refund", "grant", "extend", "block"]) {
      expect((await ctx.call("POST", `/api/admin/licenses/lic1/${action}`, { usd: 1, days: 1 })).body.error.code).toBe("REVOKED");
    }
    expect(ctx.audit.entries.map((e) => e.action)).toContain("license.refund");
  });

  test("an owner writes to every license holder through the bot, a few at a time; the log keeps counts, not the text", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    const { billing } = ctx.deps;
    const now = billing.now();
    await billing.licenses.create({ id: "n1", secret_hash: "x", created_at: now, renews: false, telegram_user_id: 11 });
    await billing.licenses.create({ id: "n2", secret_hash: "x", created_at: now, renews: false, telegram_user_id: 12, telegram_chat_id: 22 });
    await billing.licenses.create({ id: "n3", secret_hash: "x", created_at: now, renews: false });
    await billing.licenses.create({ id: "n4", secret_hash: "x", created_at: now, renews: false, telegram_user_id: 14 });
    const calls: Array<{ method: string; params: any }> = [];
    let busy = true;
    billing.bot.api = {
      call: async <T>(method: string, params?: any) => {
        calls.push({ method, params });
        if (params?.chat_id === 14) throw new Error("Telegram sendMessage: Forbidden: bot was blocked by the user");
        // The first message hits Telegram's limit once; the route waits and sends it again.
        if (busy) {
          busy = false;
          throw new Error("Telegram sendMessage: Too Many Requests: retry after 0");
        }
        return true as T;
      },
    };
    const text = "We found a leak on 23 October; your players' data may be affected.";
    const done = await ctx.call("POST", "/api/admin/licenses/notify", { text });
    expect(done.body).toEqual({ sent: 2, failed: 1, unclaimed: 1 });
    const sent = calls.filter((c) => c.method === "sendMessage");
    expect(sent.map((c) => c.params.chat_id).sort()).toEqual([11, 11, 14, 22]);
    expect(sent.every((c) => c.params.text === text)).toBe(true);
    const entry = ctx.audit.entries.find((e) => e.action === "licenses.notify")!;
    expect(entry.changes).toEqual([{ field: "sent", old: "", new: "2" }, { field: "failed", old: "", new: "1" }, { field: "unclaimed", old: "", new: "1" }]);
    expect(JSON.stringify(ctx.audit.entries)).not.toContain("leak");

    // Only the listed licenses, and only for owners.
    calls.length = 0;
    expect((await ctx.call("POST", "/api/admin/licenses/notify", { text: "hi", licenses: ["n2"] })).body).toEqual({ sent: 1, failed: 0, unclaimed: 0 });
    expect(calls.map((c) => c.params.chat_id)).toEqual([22]);
    expect((await ctx.call("POST", "/api/admin/licenses/notify", { text: "" })).status).toBe(400);
    await ctx.call("POST", "/api/admin/accounts", { username: "helper", password: PASSWORD, role: "admin" });
    await ctx.call("POST", "/api/admin/logout");
    await ctx.call("POST", "/api/admin/login", { username: "helper", password: PASSWORD });
    expect((await ctx.call("POST", "/api/admin/licenses/notify", { text: "hi" })).status).toBe(403);
  });

  test("a license nobody paid for has nothing to refund", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await ctx.deps.billing.licenses.create({ id: "free1", secret_hash: "x", created_at: ctx.deps.billing.now(), renews: false });
    expect((await ctx.call("POST", "/api/admin/licenses/free1/refund")).body.error.code).toBe("NOT_PAID");
  });

  test("when Telegram refuses a refund, the license stays and a second try returns the rest", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    const { billing } = ctx.deps;
    let fail = true;
    billing.bot.api = {
      call: async <T>(method: string) => {
        if (method === "refundStarPayment" && fail) throw new Error("Telegram refundStarPayment: BALANCE_TOO_LOW");
        return true as T;
      },
    };
    const failed = await ctx.call("POST", "/api/admin/licenses/lic1/refund");
    expect(failed.status).toBe(502);
    expect(failed.body.error.message).toContain("0 payments, 1 left");
    expect((await ctx.call("GET", "/api/admin/licenses/lic1")).body.license.status).toBe("active");
    fail = false;
    expect((await ctx.call("POST", "/api/admin/licenses/lic1/refund")).body).toEqual({ revoked: true, stars: 500, card: [], payments: 1 });
  });

  test("a paid license deletes after a refund, or when an owner insists", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    const { call, deps, audit } = ctx;
    const refused = await call("DELETE", "/api/admin/licenses/lic1");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: { code: "PAID" }, stars: 500, payments: 1 });
    expect(await deps.billing.licenses.get("lic1")).not.toBeNull();

    await call("POST", "/api/admin/accounts", { username: "helper", password: PASSWORD, role: "admin" });
    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "helper", password: PASSWORD });
    expect((await call("DELETE", "/api/admin/licenses/lic1", { force: true })).status).toBe(403);
    await deps.billing.licenses.create({ id: "free1", secret_hash: "x", name: "Free", created_at: deps.billing.now(), renews: false });
    expect((await call("DELETE", "/api/admin/licenses/free1")).body).toEqual({ deleted: true, forced: false });

    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "owner", password: PASSWORD });
    expect((await call("DELETE", "/api/admin/licenses/lic1", { force: true })).body).toEqual({ deleted: true, forced: true });
    expect(await deps.billing.licenses.get("lic1")).toBeNull();
    expect(await deps.billing.licenses.grants("lic1")).toEqual([]);
    // The payment stays: it's the record of money that moved.
    expect(await deps.billing.licenses.payment("ch1")).not.toBeNull();
    expect(audit.entries.filter((e) => e.action === "license.delete").map((e) => e.target)).toEqual(["free1", "lic1"]);
    expect((await call("DELETE", "/api/admin/licenses/lic1")).status).toBe(404);
  });

  test("an owner grants Infinity: its budget for 366 days, and the license says so; an admin can't", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    const { call, deps } = ctx;
    await deps.billing.licenses.create({ id: "inf1", secret_hash: "x", name: "Moonlands", created_at: deps.billing.now(), renews: false });
    const granted = await call("POST", "/api/admin/licenses/inf1/grant", { plan: "infinity" });
    expect(granted.body.grant.budget).toBe(1000);
    // The clock moves between the grant and this line, so a second's slack.
    expect(Math.abs(new Date(granted.body.grant.ends).getTime() - deps.billing.now().getTime() - 366 * 86_400_000)).toBeLessThan(1_000);
    expect((await deps.billing.licenses.get("inf1"))!.plan).toBe("infinity");
    expect(ctx.audit.entries.find((e) => e.action === "license.grant")!.changes![0]).toEqual({ field: "plan", old: "", new: "infinity" });
    // The end reads as a date, not a raw timestamp.
    expect(ctx.audit.entries.find((e) => e.action === "license.grant")!.changes![1].new).toMatch(/^\+\$1000 until \d{1,2} [A-Z][a-z]+ \d{4}$/);
    await call("POST", "/api/admin/accounts", { username: "helper", password: PASSWORD, role: "admin" });
    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "helper", password: PASSWORD });
    expect((await call("POST", "/api/admin/licenses/inf1/grant", { plan: "infinity" })).status).toBe(403);
    expect((await call("POST", "/api/admin/licenses/inf1/grant", { usd: 5, days: 7 })).status).toBe(200);
  });

  test("an owner renames a license and sets its language; a grant stands in for a payment; admins can't edit", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    const { call, deps, audit } = ctx;
    await deps.billing.licenses.create({ id: "lic2", secret_hash: "x", name: "☾ Moonlands ☾ Hard survival", created_at: deps.billing.now(), renews: false });
    await call("POST", "/api/admin/licenses/lic2/grant", { plan: "infinity" });
    const edited = await call("PATCH", "/api/admin/licenses/lic2", { name: "Moonlands", language: "RU" });
    expect(edited.body.license).toMatchObject({ name: "Moonlands", language: "ru", plan: "infinity", last_payment_at: null });
    expect(edited.body.license.granted_at).toBeString();
    expect(audit.entries.find((e) => e.action === "license.edit")!.changes).toEqual([
      { field: "name", old: "☾ Moonlands ☾ Hard survival", new: "Moonlands" },
      { field: "language", old: "", new: "ru" },
    ]);
    expect((await call("PATCH", "/api/admin/licenses/lic2", { language: "not a code" })).status).toBe(400);
    expect((await call("PATCH", "/api/admin/licenses/lic2", { language: null })).body.license.language).toBeNull();
    expect((await call("GET", "/api/admin/audit?area=license")).body.entries.every((e: { action: string }) => e.action.startsWith("license."))).toBeTrue();
    expect((await call("GET", "/api/admin/audit?actor=nobody")).body.entries).toEqual([]);
    await call("POST", "/api/admin/accounts", { username: "helper", password: PASSWORD, role: "admin" });
    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "helper", password: PASSWORD });
    expect((await call("PATCH", "/api/admin/licenses/lic2", { name: "Mine" })).status).toBe(403);
  });

  test("an owner makes a license Solo and back; an admin hands a Solo license to the next player", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    const { call, deps, audit } = ctx;
    await deps.billing.licenses.create({ id: "solo1", secret_hash: "x", created_at: deps.billing.now(), renews: false });
    expect((await call("POST", "/api/admin/licenses/solo1/release")).status).toBe(409);
    const made = await call("PATCH", "/api/admin/licenses/solo1", { kind: "solo" });
    expect(made.body.license).toMatchObject({ kind: "solo", bound_at: null });
    await deps.billing.licenses.bind("solo1", "p_00000000000000000000", deps.billing.now());
    expect((await call("GET", "/api/admin/licenses/solo1")).body.license.bound_at).toBeString();
    const released = await call("POST", "/api/admin/licenses/solo1/release");
    expect(released.body.license.bound_at).toBeNull();
    expect((await deps.billing.licenses.get("solo1"))!.player).toBeUndefined();
    expect(audit.entries.map((e) => e.action)).toEqual(expect.arrayContaining(["license.edit", "license.release"]));
    expect((await call("PATCH", "/api/admin/licenses/solo1", { kind: "server" })).body.license.kind).toBe("server");
    expect((await deps.billing.licenses.get("solo1"))!.kind).toBeUndefined();
  });

  test("a license goes by its server's own name, never the MOTD, and a hand-given budget of Infinity's size is Infinity", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    Object.assign(ctx.deps, { runs: (await import("../src/infrastructure/runs/runs")).memoryRuns() });
    const { call, deps } = ctx;
    const now = deps.billing.now();
    await deps.billing.licenses.create({ id: "old1", secret_hash: "x", name: "☾ Moonlands ☾ Hard survival", created_at: now, renews: false });
    // Infinity as 6.8 and older granted it: a hand-given $1000, with no plan on the license.
    await call("POST", "/api/admin/licenses/old1/grant", { usd: 1000, days: 366 });
    const before = (await call("GET", "/api/admin/licenses/old1")).body.license;
    expect(before).toMatchObject({ name: "☾ Moonlands ☾ Hard survival", own_name: "☾ Moonlands ☾ Hard survival", plan: "infinity", daily_spend: null });
    await deps.servers!.register({ tenant: "license:old1", server_id: "srv-1", ip: "10.0.0.2", name: "Moonlands", motd: "☾ Moonlands ☾\nHard survival" }, now);
    const page = (await call("GET", "/api/admin/licenses/old1")).body;
    expect(page.license).toMatchObject({ name: "Moonlands", own_name: "☾ Moonlands ☾ Hard survival", server: { name: "Moonlands", address: null } });
    expect(page.license.server.motd).toBeUndefined();
    expect((await call("GET", "/api/admin/licenses")).body.licenses[0].name).toBe("Moonlands");
    const [server] = (await call("GET", "/api/admin/servers")).body.servers;
    expect(server.license).toEqual({ id: "old1", name: "Moonlands" });
    // The server's own page keeps the MOTD, lines and all.
    expect((await call("GET", "/api/admin/servers/license:old1/srv-1")).body.server.motd).toBe("☾ Moonlands ☾\nHard survival");
  });

  test("revenue sums payments by week", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    const revenue = (await ctx.call("GET", "/api/admin/billing/revenue?range=30d")).body;
    expect(revenue.totals).toMatchObject({ payments: 1, stars: 500, net_stars: 500, usd: 6.5 });
    expect(revenue.series).toHaveLength(1);
  });

  /** A card payment of [cents] euros on lic1, as Polar's order.paid books it. */
  const paidByCard = async (ctx: Awaited<ReturnType<typeof withOwner>>, charge: string, cents: number, refunded = false) => {
    const { billing } = ctx.deps;
    const now = billing.now();
    await billing.licenses.pay(
      { charge_id: charge, license: "lic1", plan: "month", method: "card", stars: 0, amount: cents, currency: "EUR", subscription: `sub-${charge}`, customer: "cus-1", at: now, recurring: true },
      [{ budget: 3, starts: now, ends: new Date(now.getTime() + 30 * 86_400_000) }],
    );
    if (refunded) await billing.licenses.refund(charge, now);
  };

  test("revenue counts card payments by currency next to Stars, and the dollars count both", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    await paidByCard(ctx, "ord1", 700);
    await paidByCard(ctx, "ord2", 7000, true);
    const revenue = (await ctx.call("GET", "/api/admin/billing/revenue?range=30d")).body;
    expect(revenue.eur_usd).toBe(1.15);
    // The Stars' fields keep their meaning: a card payment adds no Stars.
    expect(revenue.totals).toMatchObject({ payments: 3, stars: 500, refunded: 0, net_stars: 500, refunds: 1, stars_usd: 6.5, card_usd: 8.05, usd: 14.55 });
    expect(revenue.totals.card).toEqual([{ currency: "EUR", paid: 7700, refunded: 7000, net: 700 }]);
    expect(revenue.series).toHaveLength(1);
    expect(revenue.series[0]).toMatchObject({ stars: 500, card: [{ currency: "EUR", paid: 7700, refunded: 7000, net: 700 }], usd: 14.55 });
  });

  test("a card subscription's change of product counts as money, not as a renewal, and says so", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paidByCard(ctx, "ord1", 700);
    const { billing } = ctx.deps;
    await billing.licenses.pay({ charge_id: "ord2", license: "lic1", plan: "year", method: "card", stars: 0, amount: 5800, currency: "EUR", subscription: "sub-ord1", at: billing.now(), recurring: true, change: true }, []);
    const revenue = (await ctx.call("GET", "/api/admin/billing/revenue?range=30d")).body;
    expect(revenue.totals).toMatchObject({ payments: 2, renewals: 0, card: [{ currency: "EUR", paid: 6500, refunded: 0, net: 6500 }] });
    const listed = (await ctx.call("GET", "/api/admin/payments")).body;
    expect(listed.payments.find((p: { charge_id: string }) => p.charge_id === "ord2")).toMatchObject({ plan: "year", amount: 5800, change: true });
  });

  test("a viewer sees only the start of a card payment's order id, which moves its subscription with the email (TASK-11)", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    await paidByCard(ctx, "8e0b4c8a-3f1e-4c55-9d7b-1a2b3c4d5e6f", 700);
    await ctx.call("POST", "/api/admin/accounts", { username: "viewer", password: PASSWORD, role: "viewer" });
    await ctx.call("POST", "/api/admin/logout");
    await ctx.call("POST", "/api/admin/login", { username: "viewer", password: PASSWORD });
    const ids = (await ctx.call("GET", "/api/admin/payments")).body.payments.map((p: { charge_id: string }) => p.charge_id);
    expect(ids).toContain("8e0b4c8a…");
    expect(JSON.stringify((await ctx.call("GET", "/api/admin/licenses/lic1")).body)).not.toContain("3f1e-4c55");
    expect(ids.some((id: string) => id.includes("3f1e"))).toBe(false);
  });

  test("a license's refund and its deletion name the card money next to the Stars", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    await paidByCard(ctx, "ord1", 700);
    const { billing } = ctx.deps;
    const refused = await ctx.call("DELETE", "/api/admin/licenses/lic1");
    expect(refused.body).toMatchObject({ error: { code: "PAID" }, stars: 500, card: [{ currency: "EUR", amount: 700 }], payments: 2 });

    const refunds: string[] = [];
    billing.card = { id: "card", stopRenewal: async () => undefined, refund: async (p) => void refunds.push(p.charge_id) };
    billing.bot.api = { call: async <T>() => true as T };
    const done = await ctx.call("POST", "/api/admin/licenses/lic1/refund");
    expect(done.body).toEqual({ revoked: true, stars: 500, card: [{ currency: "EUR", amount: 700 }], payments: 2 });
    expect(refunds).toEqual(["ord1"]);
    const entry = ctx.audit.entries.find((e) => e.action === "license.refund")!;
    expect(entry.changes).toContainEqual({ field: "card", old: "7.00 EUR", new: "refunded" });
  });

  test("a card payment's refund answers its amount", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    await paid(ctx);
    await paidByCard(ctx, "ord1", 700);
    ctx.deps.billing.card = { id: "card", stopRenewal: async () => undefined, refund: async () => undefined };
    expect((await ctx.call("POST", "/api/admin/payments/ord1/refund")).body).toEqual({ refunded: true, stars: 0, amount: 700, currency: "EUR" });
    expect(ctx.audit.entries.find((e) => e.action === "payment.refund")!.changes).toEqual([{ field: "card", old: "7.00 EUR", new: "refunded" }]);
  });
});

describe("players in the panel", () => {
  test("the panel knows players by pseudonym, finds one by id, and an admin erases one on request", async () => {
    const ctx = await withOwner();
    const runs = (await import("../src/infrastructure/runs/runs")).memoryRuns();
    Object.assign(ctx.deps, { runs });
    const { call, deps, audit } = ctx;
    await deps.memories.add({ tenant: "self", userId: "uuid-steve" }, { text: "base at 120 64 -300" });
    const pseudonym = deps.pseudonyms.of("self", "uuid-steve");
    await runs.add({
      id: "r1", at: new Date(), kind: "ask", payer: "self", server: "self", user_id: pseudonym, model: "m",
      input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, cost: 0.001, steps: 1, tools: [], searches: 0, duration_ms: 10, result: "ok",
    });
    const list = (await call("GET", "/api/admin/players")).body;
    expect(list.players.map((p: any) => p.user_id)).toEqual([pseudonym]);
    expect(JSON.stringify(list)).not.toContain("uuid-steve");
    // An operator with a player's id finds them; the id itself never shows.
    expect((await call("GET", "/api/admin/players?search=uuid-steve")).body.players.map((p: any) => p.user_id)).toEqual([pseudonym]);
    const detail = (await call("GET", `/api/admin/players/${pseudonym}`)).body;
    expect(detail).toMatchObject({ user_id: pseudonym, questions: 1 });
    expect(detail.memories).toBeUndefined();

    const erased = await call("POST", "/api/admin/players/erase", { server: "self", user_id: "uuid-steve" });
    expect(erased.body).toMatchObject({ erased: true, memories: 1, runs: 1 });
    expect(await deps.memories.list({ tenant: "self", userId: "uuid-steve" })).toEqual([]);
    expect(runs.all[0].user_id).toBe("erased");
    const entry = audit.entries.find((e) => e.action === "player.erase")!;
    expect(entry.target).toBe(`self ${pseudonym}`);
    expect(JSON.stringify(audit.entries)).not.toContain("uuid-steve");
    expect((await call("POST", "/api/admin/players/erase", { server: "anything", user_id: "x" })).status).toBe(400);
  });

  test("an admin blocks, resets, and erases a player by pseudonym, and a blocked player gets PLAYER_BLOCKED", async () => {
    const ctx = await withOwner();
    const runs = (await import("../src/infrastructure/runs/runs")).memoryRuns();
    Object.assign(ctx.deps, { runs });
    const { call, deps, audit } = ctx;
    const steve = { tenant: "self", userId: "uuid-steve" };
    await deps.consents.give(steve, { version: 1 });
    await deps.memories.add(steve, { text: "base at 120 64 -300" });
    await deps.history.append(thread("uuid-steve"), { role: "user", content: "hi" });
    const pseudonym = deps.pseudonyms.of("self", "uuid-steve");
    await runs.add({
      id: "r1", at: new Date(), kind: "ask", payer: "self", server: "self", user_id: pseudonym, model: "m",
      input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, cost: 0.001, steps: 1, tools: [], searches: 0, duration_ms: 10, result: "ok",
    });
    expect((await call("GET", `/api/admin/players/${pseudonym}`)).body.servers).toEqual([{ server: "self", name: null, op: null, first_seen: null, blocked_at: null, known: true }]);

    expect((await call("POST", `/api/admin/players/${pseudonym}/block`, { server: "self" })).body).toEqual({ blocked: true });
    expect((await call("GET", "/api/admin/players")).body.players[0].blocked).toBe(true);
    const asked = await fetch(`${ctx.base}/api/v2/chat`, {
      method: "POST",
      headers: { ...AUTH, "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: "uuid-steve", player: { name: "Steve" }, message: "hi" }),
    });
    expect(asked.status).toBe(403);
    expect(((await asked.json()) as any).error.code).toBe("PLAYER_BLOCKED");
    // Another server's player of the same id isn't blocked: bans are per tenant.
    expect(await deps.bans.has("license:other", pseudonym)).toBe(false);
    expect((await call("POST", `/api/admin/players/${pseudonym}/block`, { server: "license:other" })).status).toBe(404);

    expect((await call("POST", `/api/admin/players/${pseudonym}/reset`, { server: "self" })).body).toEqual({ cleared: true });
    expect((await deps.history.load(thread("uuid-steve"))).messages).toEqual([]);
    expect(await deps.memories.list(steve)).toHaveLength(1);

    expect((await call("POST", `/api/admin/players/${pseudonym}/erase`, { server: "self" })).body).toMatchObject({ erased: true, memories: 1, runs: 1 });
    expect(await deps.consents.get(steve)).toBeNull();
    // The ban outlives the erasure; an unblock lifts it.
    expect(await deps.bans.has("self", pseudonym)).toBe(true);
    expect((await call("GET", "/api/admin/players/blocked")).body.bans).toMatchObject([{ user_id: pseudonym, server: "self" }]);
    expect((await call("GET", `/api/admin/players/${pseudonym}`)).body).toMatchObject({ questions: 0, servers: [{ server: "self", known: false }] });
    expect((await call("POST", `/api/admin/players/${pseudonym}/unblock`, { server: "self" })).body).toEqual({ blocked: false });
    expect(await deps.bans.has("self", pseudonym)).toBe(false);

    expect(audit.entries.map((e) => e.action)).toEqual(expect.arrayContaining(["player.block", "player.reset", "player.erase", "player.unblock"]));
    expect(JSON.stringify(audit.entries)).not.toContain("uuid-steve");
  });

  test("a question names its player in the panel, and search, the picker, and erasure work by name", async () => {
    const ctx = await withOwner();
    const runs = (await import("../src/infrastructure/runs/runs")).memoryRuns();
    Object.assign(ctx.deps, { runs });
    const { call, deps } = ctx;
    await deps.consents.give({ tenant: "self", userId: "uuid-steve" }, { version: 1 });
    const asked = await fetch(`${ctx.base}/api/v2/chat`, {
      method: "POST",
      headers: { ...AUTH, "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: "uuid-steve", player: { name: "Steve", op: true }, message: "hi" }),
    });
    await asked.text();
    const pseudonym = deps.pseudonyms.of("self", "uuid-steve");
    for (let i = 0; i < 50 && !(await deps.players!.get("self", pseudonym)); i++) await Bun.sleep(10);
    expect(await deps.players!.get("self", pseudonym)).toMatchObject({ name: "Steve", user_id: "uuid-steve", op: true });

    expect((await call("GET", "/api/admin/players?search=ste")).body.players).toMatchObject([{ user_id: pseudonym, player: { name: "Steve", uuid: "uuid-steve" }, questions: 1, servers: 1 }]);
    expect((await call("GET", "/api/admin/players?search=alex")).body.players).toEqual([]);
    expect((await call("GET", "/api/admin/players/lookup?server=self&q=St")).body.players).toMatchObject([{ user_id: pseudonym, name: "Steve", uuid: "uuid-steve" }]);
    expect((await call("GET", "/api/admin/players/lookup?server=license:other&q=St")).body.players).toEqual([]);
    expect((await call("GET", `/api/admin/players/${pseudonym}`)).body).toMatchObject({ player: { name: "Steve" }, op: true, profile: { kinds: { ask: 1 } } });
    expect((await call("GET", "/api/admin/runs")).body.runs[0].player).toEqual({ name: "Steve", uuid: "uuid-steve" });

    // A viewer sees the pseudonym and its numbers, never who it is, and can't find it by name.
    await call("POST", "/api/admin/accounts", { username: "viewer", password: PASSWORD, role: "viewer" });
    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "viewer", password: PASSWORD });
    expect((await call("GET", "/api/admin/runs")).body.runs[0]).toMatchObject({ user_id: pseudonym, player: null });
    expect((await call("GET", "/api/admin/players?search=ste")).body.players).toEqual([]);
    expect((await call("GET", `/api/admin/players/${pseudonym}`)).body).toMatchObject({ player: null, op: null });
    expect((await call("GET", "/api/admin/players/lookup?server=self&q=St")).status).toBe(403);
    expect((await call("GET", `/api/admin/players/${pseudonym}/head`)).status).toBe(403);
    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "owner", password: PASSWORD });

    expect((await call("POST", "/api/admin/players/erase", { server: "self", user_id: "steve" })).body).toMatchObject({ erased: true, runs: 1 });
    expect(await deps.players!.get("self", pseudonym)).toBeNull();
    expect((await call("GET", "/api/admin/runs")).body.runs[0].player).toBeNull();
    expect((await call("POST", "/api/admin/players/erase", { server: "self", user_id: "Some Body" })).status).toBe(404);
    expect(JSON.stringify(ctx.audit.entries)).not.toContain("Steve");
  });

  test("the Servers page shows where a server joins and runs, and only admins see where it connects from", async () => {
    const ctx = await withOwner();
    const runs = (await import("../src/infrastructure/runs/runs")).memoryRuns();
    Object.assign(ctx.deps, { runs });
    const { call, deps } = ctx;
    await deps.consents.give({ tenant: "self", userId: "uuid-steve" }, { version: 1 });
    const response = await fetch(`${ctx.base}/api/v2/chat`, {
      method: "POST",
      headers: { ...AUTH, "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: "uuid-steve",
        player: { name: "Steve" },
        message: "hi",
        server: { id: "srv-1", software: "Paper", version: "26.3", plugin_version: "6.4.0", address: "mc.example.com", port: 25565 },
      }),
    });
    await response.text();
    await Bun.sleep(50);
    const [listed] = (await call("GET", "/api/admin/servers")).body.servers;
    expect(listed).toMatchObject({ server: "self", server_id: "srv-1", address: "mc.example.com", port: 25565, software: "Paper", version: "26.3", plugin_version: "6.4.0", internal: true });
    expect(listed.ip).toMatch(/127\.0\.0\.1|::1/);

    await call("POST", "/api/admin/accounts", { username: "viewer", password: PASSWORD, role: "viewer" });
    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "viewer", password: PASSWORD });
    const [seen] = (await call("GET", "/api/admin/servers")).body.servers;
    expect(seen.ip).toBeNull();
    expect(seen.address).toBe("mc.example.com");
  });

  test("a server has its own page with its players and runs, and a player's page lists the servers they asked on", async () => {
    const ctx = await withOwner();
    const runs = (await import("../src/infrastructure/runs/runs")).memoryRuns();
    Object.assign(ctx.deps, { runs });
    const { call, deps } = ctx;
    await deps.consents.give({ tenant: "self", userId: "uuid-steve" }, { version: 1 });
    const registered = await fetch(`${ctx.base}/api/v2/server`, {
      method: "PUT",
      headers: { ...AUTH, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "srv-1", name: "Moonlands", motd: "A hard survival", address: "mc.example.com" }),
    });
    expect(registered.status).toBe(200);
    const asked = await fetch(`${ctx.base}/api/v2/chat`, {
      method: "POST",
      headers: { ...AUTH, "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: "uuid-steve", player: { name: "Steve" }, message: "hi", server: { id: "srv-1", address: "mc.example.com" } }),
    });
    await asked.text();
    const pseudonym = deps.pseudonyms.of("self", "uuid-steve");
    for (let i = 0; i < 50 && !(await runs.list({ limit: 1 })).length; i++) await Bun.sleep(10);

    const page = (await call("GET", "/api/admin/servers/self/srv-1")).body;
    expect(page.server).toMatchObject({ server: "self", server_id: "srv-1", name: "Moonlands", address: "mc.example.com", questions: 1, players: 1, license: null });
    expect(page.players).toMatchObject([{ user_id: pseudonym, player: { name: "Steve" }, questions: 1 }]);
    expect(page.runs).toMatchObject([{ user_id: pseudonym, server_id: "srv-1", server_name: "Moonlands" }]);
    expect((await call("GET", "/api/admin/servers/self/nope")).status).toBe(404);
    expect((await call("GET", "/api/admin/servers/bad tenant/srv-1")).status).toBe(404);

    const player = (await call("GET", `/api/admin/players/${pseudonym}`)).body;
    expect(player.seen_on).toMatchObject([{ server: "self", server_id: "srv-1", name: "Moonlands", questions: 1 }]);
    expect(player.runs[0].server_name).toBe("Moonlands");
    // The erase form's picker finds players on every server when it names none.
    expect((await call("GET", "/api/admin/players/lookup?q=Ste")).body.players).toMatchObject([{ user_id: pseudonym, name: "Steve", server: "self" }]);
  });

  test("full privacy keeps a player's name out of the panel, from the switch and from each question", async () => {
    const ctx = await withOwner();
    const runs = (await import("../src/infrastructure/runs/runs")).memoryRuns();
    Object.assign(ctx.deps, { runs });
    const { call, deps } = ctx;
    await deps.consents.give({ tenant: "self", userId: "uuid-steve" }, { version: 1 });
    const pseudonym = deps.pseudonyms.of("self", "uuid-steve");
    const ask = async (player: Record<string, unknown>) => {
      const response = await fetch(`${ctx.base}/api/v2/chat`, {
        method: "POST",
        headers: { ...AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: "uuid-steve", player, message: "hi" }),
      });
      await response.text();
      await Bun.sleep(50);
    };
    await ask({ name: "Steve" });
    expect(await deps.players!.get("self", pseudonym)).not.toBeNull();

    const privacy = (full: unknown, headers: Record<string, string> = AUTH) =>
      fetch(`${ctx.base}/api/v2/users/uuid-steve/privacy`, { method: "PUT", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ full }) });
    expect(await (await privacy(true)).json()).toEqual({ full: true, forgotten: true });
    expect(await deps.players!.get("self", pseudonym)).toBeNull();
    expect((await privacy("yes")).status).toBe(400);
    expect((await privacy(true, {})).status).toBe(401);

    await ask({ name: "Steve", private: true });
    expect(await deps.players!.get("self", pseudonym)).toBeNull();
    expect((await call("GET", "/api/admin/runs")).body.runs[0].player).toBeNull();
    // Off: the next question names the player again.
    expect(await (await privacy(false)).json()).toEqual({ full: false, forgotten: false });
    await ask({ name: "Steve" });
    expect((await deps.players!.get("self", pseudonym))!.name).toBe("Steve");
  });

  test("players from before 6.4 get their names from a list of names and UUIDs", async () => {
    const { memoryRuns } = await import("../src/infrastructure/runs/runs");
    const { dashedUuid, memoryPlayers, restorePlayers } = await import("../src/infrastructure/privacy/players");
    const { pseudonymsWith } = await import("../src/infrastructure/privacy/pseudonyms");
    const runs = memoryRuns();
    const players = memoryPlayers();
    const pseudonyms = pseudonymsWith("test");
    const uuid = dashedUuid("950475ca55a94c6aa4259c900056372b")!;
    expect(uuid).toBe("950475ca-55a9-4c6a-a425-9c900056372b");
    const run = (id: string, at: Date, server: string) => ({
      id, at, kind: "ask" as const, payer: "license" as const, server, user_id: pseudonyms.of(server, uuid), model: "m",
      input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, cost: 0.001, steps: 1, tools: [], searches: 0, duration_ms: 10, result: "ok" as const,
    });
    await runs.add(run("r1", new Date("2026-10-01T10:00:00Z"), "license:moon"));
    await runs.add(run("r2", new Date("2026-10-15T10:00:00Z"), "license:moon"));
    await players.seen({ tenant: "self", pseudonym: pseudonyms.of("self", uuid), user_id: uuid, name: "Newer" }, new Date());
    await runs.add(run("r3", new Date("2026-10-16T10:00:00Z"), "self"));

    const restored = await restorePlayers([{ name: "MairwunNx", userId: uuid }, { name: "Nobody", userId: dashedUuid("7d08d4b7a1aa44318b52565ae6af954d")! }], { pseudonyms, runs, players });
    expect(restored).toEqual([
      {
        name: "MairwunNx",
        tenants: [
          { tenant: "license:moon", pseudonym: pseudonyms.of("license:moon", uuid), added: true },
          { tenant: "self", pseudonym: pseudonyms.of("self", uuid), added: false },
        ],
      },
      { name: "Nobody", tenants: [] },
    ]);
    expect(await players.get("license:moon", pseudonyms.of("license:moon", uuid))).toMatchObject({ name: "MairwunNx", user_id: uuid, first_seen: new Date("2026-10-01T10:00:00Z"), last_seen: new Date("2026-10-15T10:00:00Z") });
    // A name from a newer question stays.
    expect((await players.get("self", pseudonyms.of("self", uuid)))!.name).toBe("Newer");
  });

  test("a pseudonym nothing on the server can name can't be reset, but its runs erase by pseudonym", async () => {
    const ctx = await withOwner();
    const runs = (await import("../src/infrastructure/runs/runs")).memoryRuns();
    Object.assign(ctx.deps, { runs });
    const pseudonym = ctx.deps.pseudonyms.of("self", "uuid-ghost");
    await runs.add({
      id: "r1", at: new Date(), kind: "ask", payer: "self", server: "self", user_id: pseudonym, model: "m",
      input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, cost: 0.001, steps: 1, tools: [], searches: 0, duration_ms: 10, result: "ok",
    });
    expect((await ctx.call("POST", `/api/admin/players/${pseudonym}/reset`, { server: "self" })).body.error.code).toBe("UNKNOWN_PLAYER");
    expect((await ctx.call("POST", `/api/admin/players/${pseudonym}/block`, { server: "self" })).status).toBe(200);
    // The card under the list takes a pseudonym too.
    expect((await ctx.call("POST", "/api/admin/players/erase", { server: "self", user_id: pseudonym })).body).toMatchObject({ erased: true, memories: 0, runs: 1 });
    expect(runs.all[0].user_id).toBe("erased");
    expect(ctx.audit.entries.find((e) => e.action === "player.erase")!.target).toBe(`self ${pseudonym}`);
  });

  test("an owner opens one run's trace, and the audit log says so; an admin can't", async () => {
    const ctx = await withOwner();
    const runs = (await import("../src/infrastructure/runs/runs")).memoryRuns();
    const { memoryTraces } = await import("../src/infrastructure/observability/traces");
    const { sealSpan } = await import("../src/infrastructure/observability/sealing");
    const run = "11111111-2222-3333-4444-555555555555";
    const stored = sealSpan({ input: [{ role: "user", content: "where is my stash?" }], output: { text: "under the oak" }, attributes: { model: "m" }, metadata: { runId: run } });
    Object.assign(ctx.deps, { runs });
    Object.assign(ctx.admin, {
      traces: memoryTraces([{ traceId: "t1", spanId: "s1", parentSpanId: null, spanType: "agent_run", runId: run, startedAt: new Date(), ...stored, error: null } as never]),
    });
    await runs.add({
      id: run, at: new Date(), kind: "ask", payer: "self", server: "self", user_id: ctx.deps.pseudonyms.of("self", "uuid-steve"), model: "m",
      input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, cost: 0.001, steps: 1, tools: [], searches: 0, duration_ms: 10, result: "ok",
    });
    // Without a reason it stays shut.
    expect((await ctx.call("POST", `/api/admin/runs/${run}/reveal`)).body.error.code).toBe("REASON_REQUIRED");
    const shown = await ctx.call("POST", `/api/admin/runs/${run}/reveal`, { reason: "Steve says the stash answer was wrong" });
    expect(ctx.audit.entries.find((e) => e.action === "run.reveal")!.changes).toEqual([{ field: "reason", old: "", new: "Steve says the stash answer was wrong" }]);
    expect(shown.body.spans[0]).toMatchObject({ input: [{ role: "user", content: "where is my stash?" }], output: { text: "under the oak" } });
    expect(ctx.audit.entries.find((e) => e.action === "run.reveal")!.target).toBe(`self ${ctx.deps.pseudonyms.of("self", "uuid-steve")} ${run}`);
    // The plain trace view still shows no word of it.
    expect(JSON.stringify((await ctx.call("GET", `/api/admin/traces/${run}`)).body)).not.toContain("stash");
    // The list of traces carries each run's numbers, and no word either.
    const listed = (await ctx.call("GET", "/api/admin/traces")).body.traces;
    expect(listed[0]).toMatchObject({ trace_id: "t1", run: { id: run, model: "m", cost: 0.001 } });
    expect(JSON.stringify(listed)).not.toContain("stash");
    await ctx.call("POST", "/api/admin/accounts", { username: "helper", password: PASSWORD, role: "admin" });
    await ctx.call("POST", "/api/admin/logout");
    await ctx.call("POST", "/api/admin/login", { username: "helper", password: PASSWORD });
    expect((await ctx.call("POST", `/api/admin/runs/${run}/reveal`, { reason: "Steve says the stash answer was wrong" })).status).toBe(403);
  });

  test("the environment's account, which scripts use, can't open a run", async () => {
    const envAdmin = envAdminOf({ ADMIN_USERNAME: "ops", ADMIN_PASSWORD: PASSWORD });
    const { call } = start({ envAdmin });
    await call("POST", "/api/admin/login", { username: "ops", password: PASSWORD });
    const refused = await call("POST", "/api/admin/runs/11111111-2222-3333-4444-555555555555/reveal", { reason: "a script wants to read a run" });
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "NOT_FOR_SCRIPTS" } } });
  });

  test("a viewer can't erase players or see who paid", async () => {
    const ctx = await withOwner({ selfHosted: false, billing: true });
    const { call, deps } = ctx;
    const now = deps.billing.now();
    await deps.billing.licenses.create({ id: "lic1", secret_hash: "x", name: "Moonlands", created_at: now, renews: false, telegram_user_id: 7 });
    expect((await call("GET", "/api/admin/licenses/lic1")).body.license.telegram_user_id).toBe(7);
    await call("POST", "/api/admin/accounts", { username: "viewer", password: PASSWORD, role: "viewer" });
    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "viewer", password: PASSWORD });
    expect((await call("GET", "/api/admin/licenses/lic1")).body.license.telegram_user_id).toBeNull();
    expect((await call("POST", "/api/admin/players/erase", { server: "self", user_id: "uuid-steve" })).status).toBe(403);
  });
});

describe("offers and promo codes in the panel (since 7.0)", () => {
  test("an admin makes a code or a batch, sees its uses, and disables it; viewers only read", async () => {
    const { call, audit, deps } = await withOwner({ selfHosted: false, billing: true });
    const one = await call("POST", "/api/admin/promos", { code: "winter-25", kind: "percent", percent: 25, plans: ["month", "advanced_month"], renewals: true, max_uses: 100 });
    expect(one.status).toBe(200);
    expect(one.body.promos[0]).toMatchObject({ code: "WINTER25", kind: "percent", percent: 25, renewals: true, max_uses: 100, per_license: 1, uses: 0, state: "active", polar: { live: false, sandbox: false } });
    expect((await call("POST", "/api/admin/promos", { code: "WINTER25", kind: "percent", percent: 10 })).body.error.code).toBe("CODE_TAKEN");
    expect((await call("POST", "/api/admin/promos", { code: "X1", kind: "percent", percent: 10 })).body.error.code).toBe("BAD_CODE");
    expect((await call("POST", "/api/admin/promos", { kind: "percent" })).body.error.code).toBe("NO_VALUE");
    expect((await call("POST", "/api/admin/promos", { kind: "percent", percent: 5, plans: ["nope"] })).body.error.code).toBe("UNKNOWN_PLAN");
    expect((await call("POST", "/api/admin/promos", { kind: "gift", gift: { days: 7, usd: 1, tier: "gold" } })).body.error.code).toBe("UNKNOWN_TIER");

    const batch = await call("POST", "/api/admin/promos", { prefix: "ny", count: 20, kind: "gift", gift: { days: 7, usd: 1, tier: "advanced" }, max_uses: 1 });
    expect(batch.body.promos).toHaveLength(20);
    expect(batch.body.batch).toEqual(expect.any(String));
    for (const p of batch.body.promos) expect(p).toMatchObject({ code: expect.stringMatching(/^NY[A-Z2-9]{8}$/), gift: { days: 7, budget: 1, tier: "advanced" } });
    const listed = await call("GET", "/api/admin/promos?search=ny");
    expect(listed.body.total).toBe(20);
    // The audit log names the batch, never its codes, handed out one by one.
    const made = audit.entries.filter((e) => e.action === "promo.create");
    expect(made).toHaveLength(2);
    const first: string = batch.body.promos[0].code;
    expect(JSON.stringify(made).includes(first)).toBe(false);

    await deps.billing.commerce.use({ code: "WINTER25", license: "lic1", at: deps.billing.now(), method: "stars", charge_id: "tg-charge-77", plan: "month" });
    const detail = await call("GET", "/api/admin/promos/winter25");
    expect(detail.body).toMatchObject({ promo: { uses: 1 }, uses: [{ license: "lic1", method: "stars", plan: "month" }] });
    expect(JSON.stringify(detail.body).includes("tg-charge-77")).toBe(false);
    const off = await call("PATCH", "/api/admin/promos/WINTER25", { disabled: true });
    expect(off.body.promo).toMatchObject({ state: "disabled", disabled_at: expect.any(String) });
    expect(audit.entries.at(-1)).toMatchObject({ action: "promo.edit", target: "WINTER25" });
  });

  test("an admin makes a personal offer for a license, withdraws it, and a deleted license takes them along", async () => {
    const { call, audit, deps } = await withOwner({ selfHosted: false, billing: true });
    const { billing } = deps;
    await billing.licenses.create({ id: "lic1", secret_hash: "x", name: "Moonlands", created_at: billing.now(), renews: false });
    expect((await call("POST", "/api/admin/licenses/lic1/offers", { days: 30, usd: 20 })).body.error.code).toBe("NO_PRICE");
    expect((await call("POST", "/api/admin/licenses/lic1/offers", { days: 45, usd: 20, stars: 100, renews: true })).body.error.code).toBe("RENEWS_PERIOD");
    expect((await call("POST", "/api/admin/licenses/lic1/offers", { days: 30, usd: 20, stars: 100, tier: "gold" })).body.error.code).toBe("UNKNOWN_TIER");
    const made = await call("POST", "/api/admin/licenses/lic1/offers", { tier: "advanced", days: 30, usd: 20, stars: 2500, eur: 40, renews: true, names: { en: "Moonlands Pro", ru: "Moonlands Про" } });
    expect(made.status).toBe(200);
    expect(made.body.offer).toMatchObject({ plan: expect.stringMatching(/^offer_[a-z0-9]{10}$/), kind: "server", tier: "advanced", open: true, names: { en: "Moonlands Pro" } });
    expect(audit.entries.at(-1)).toMatchObject({ action: "offer.create", target: "lic1" });
    const id = made.body.offer.id;
    expect((await call("GET", "/api/admin/licenses/lic1/offers")).body.offers).toHaveLength(1);
    expect((await call("POST", `/api/admin/licenses/other/offers/${id}/withdraw`)).status).toBe(404);
    expect((await call("POST", `/api/admin/licenses/lic1/offers/${id}/withdraw`)).body.offer).toMatchObject({ open: false, withdrawn_at: expect.any(String) });

    // A hand-given budget may run on a tier above Basic.
    expect((await call("POST", "/api/admin/licenses/lic1/grant", { usd: 2, days: 10, tier: "gold" })).body.error.code).toBe("UNKNOWN_TIER");
    expect((await call("POST", "/api/admin/licenses/lic1/grant", { usd: 2, days: 10, tier: "advanced" })).body.grant).toMatchObject({ tier: "advanced" });
    expect((await call("GET", "/api/admin/licenses/lic1")).body.grants.at(-1)).toMatchObject({ tier: "advanced" });

    expect((await call("DELETE", "/api/admin/licenses/lic1", {})).status).toBe(200);
    expect(await billing.commerce.offers("lic1")).toEqual([]);
  });
});

describe("a license's own limits (since 7.0, TASK-16)", () => {
  test("every role reads them next to the defaults; an admin sets and clears them, audited; a viewer can't", async () => {
    const { call, audit, deps } = await withOwner({ selfHosted: false, billing: true });
    const now = deps.billing.now();
    await deps.billing.licenses.create({ id: "lic1", secret_hash: "x", name: "Hypixel", created_at: now, renews: false });
    const read = await call("GET", "/api/admin/licenses/lic1/limits");
    expect(read.status).toBe(200);
    expect(read.body.limits.find((l: any) => l.key === "HOSTED_PER_MINUTE")).toMatchObject({ group: "questions", value: null, default: 1000, min: 1 });
    expect(read.body.limits.find((l: any) => l.key === "HOSTED_CONCURRENT")).toMatchObject({ value: null, default: 20 });
    expect(read.body.limits.map((l: any) => l.key)).not.toContain("MAX_ACTIVE_RUNS");

    const saved = await call("PUT", "/api/admin/licenses/lic1/limits", { values: { HOSTED_CONCURRENT: 200, HOSTED_PER_MINUTE: 20000 } });
    expect(saved.status).toBe(200);
    expect(saved.body.changed).toEqual(["HOSTED_CONCURRENT", "HOSTED_PER_MINUTE"]);
    expect(saved.body.limits.find((l: any) => l.key === "HOSTED_CONCURRENT")).toMatchObject({ value: 200, default: 20 });
    expect((await deps.billing.licenses.get("lic1"))!.limits).toEqual({ HOSTED_CONCURRENT: 200, HOSTED_PER_MINUTE: 20000 });
    // The next question reads it: no restart, and only this license.
    expect(tenantValues.get("license:lic1", "HOSTED_CONCURRENT")).toBe(200);
    expect(tenantValues.get("license:lic2", "HOSTED_CONCURRENT")).toBe(20);
    expect(audit.entries.find((e) => e.action === "license.limits")).toMatchObject({
      actor: "owner",
      target: "lic1",
      changes: [
        { field: "HOSTED_CONCURRENT", old: "default", new: "200" },
        { field: "HOSTED_PER_MINUTE", old: "default", new: "20000" },
      ],
    });

    const bad = await call("PUT", "/api/admin/licenses/lic1/limits", { values: { HOSTED_CONCURRENT: 0, SECRETS_KEY: 1 } });
    expect(bad.status).toBe(400);
    expect(bad.body.errors).toEqual({ HOSTED_CONCURRENT: "must be 1–1000", SECRETS_KEY: "not a server's limit" });

    const reset = await call("PUT", "/api/admin/licenses/lic1/limits", { values: { HOSTED_CONCURRENT: null, HOSTED_PER_MINUTE: null } });
    expect(reset.status).toBe(200);
    expect((await deps.billing.licenses.get("lic1"))!.limits).toBeUndefined();
    expect(tenantValues.get("license:lic1", "HOSTED_CONCURRENT")).toBe(20);

    await call("POST", "/api/admin/accounts", { username: "viewer", password: PASSWORD, role: "viewer" });
    await call("POST", "/api/admin/logout");
    await call("POST", "/api/admin/login", { username: "viewer", password: PASSWORD });
    expect((await call("GET", "/api/admin/licenses/lic1/limits")).status).toBe(200);
    expect((await call("PUT", "/api/admin/licenses/lic1/limits", { values: { HOSTED_CONCURRENT: 5 } })).status).toBe(403);
    tenantValues.clear();
  });
});
