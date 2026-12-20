import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import mongoose from "mongoose";
import { serve, type Server } from "bun";
import { routes } from "../src/application/routes";
import { createLicense } from "../src/entities/license/lib/billing";
import { handleAdmin } from "../src/features/admin/admin.controller";
import { PANEL_ROUTES, handlePanel, handlePanelLink } from "../src/features/panel/panel.controller";
import { issueLink } from "../src/features/panel/panel";
import { handleConsent, handleMemories, handleMemory, handleSession, handleUser } from "../src/features/users/users.controller";
import { handleLicense } from "../src/features/billing/license.controller";
import { handleChat, handleToolResult } from "../src/features/chat/chat.controller";
import { handleHealth } from "../src/features/health/health.controller";
import { handleAsk } from "../src/features/ask/ask.controller";
import { handleAskX } from "../src/features/askx/askx.controller";
import { handleTelegram } from "../src/features/telegram/telegram.controller";
import { RunModel, type RunStore, memoryRuns, mongoRuns, type RunRecord } from "../src/infrastructure/runs/runs";
import { type HistoryStore, SessionModel, memoryHistory, mongoHistory } from "../src/infrastructure/history/history";
import { type BanStore, memoryBans, mongoBans } from "../src/infrastructure/privacy/bans";
import { AdminSessionModel, type SessionStore, memorySessions, mongoSessions } from "../src/infrastructure/admin/sessions";
import { memoryPlayers } from "../src/infrastructure/privacy/players";
import { owner, scripted, testAdmin, testBilling, testDeps, thread } from "./helpers";

/**
 * The server panel's own pages (TASK-2.4): every route takes the tenant from the session, a payer sees no players, a
 * read-only session changes nothing, and no answer holds a word anyone wrote or Allay remembers.
 */

const handlers = {
  handleAsk, handleAskX, handleChat, handleToolResult, handleHealth, handleUser, handleSession, handleConsent, handleMemories, handleMemory,
  handleLicense, handleTelegram, handleAdmin, handlePanel, handlePanelLink,
};

let servers: Array<Server<undefined>> = [];
afterEach(() => {
  for (const server of servers) server.stop(true);
  servers = [];
});

/** Words that must never leave the backend through the panel: a question, an answer, a tool's data, a memory. */
const SECRET = "base at 120 64 -300";

/** Moonlands (A) and Sunlands (B), one player each with runs, a name, memories, a conversation, and a public thread. */
const hosted = async () => {
  const { admin, audit, advance } = testAdmin({ selfHosted: false });
  const billing = testBilling({ enabled: true, now: admin.now });
  const players = memoryPlayers();
  const runs = memoryRuns();
  const deps = { ...testDeps(scripted([]).model, { billing }), admin, players, runs };
  const a = await createLicense(billing, "Moonlands");
  const b = await createLicense(billing, "Sunlands");
  const A = `license:${a.license_id}`;
  const B = `license:${b.license_id}`;
  const now = admin.now();
  await billing.licenses.grant(a.license_id, { budget: 3, starts: new Date(now.getTime() - 86_400_000), ends: new Date(now.getTime() + 29 * 86_400_000) });
  // One account plays on both: a pseudonym of its own on each.
  const steve = { A: deps.pseudonyms.of(A, "uuid-steve"), B: deps.pseudonyms.of(B, "uuid-steve") };
  const alex = deps.pseudonyms.of(A, "uuid-alex");
  const run = (server: string, user: string, over: Partial<RunRecord> = {}): RunRecord => ({
    id: crypto.randomUUID(), at: now, kind: "ask", payer: "license", server, server_id: server === A ? "moon-1" : "sun-1", user_id: user, model: "test/model",
    input_tokens: 10, output_tokens: 5, reasoning_tokens: 0, cost: 0.03, steps: 2, tools: [{ name: "get_inventory", ok: true }, { name: "search_web", ok: false, code: "timeout" }],
    searches: 1, duration_ms: 1200, result: "ok", ...over,
  });
  await runs.add(run(A, steve.A));
  await runs.add(run(A, alex, { result: "error", error_code: "MODEL_ERROR" }));
  await runs.add(run(B, steve.B, { server_id: "sun-1", payer: "byok", model: "my/own-model", cost: 0.25 }));
  await players.seen({ tenant: A, pseudonym: steve.A, user_id: "uuid-steve", name: "SteveMoon", op: true }, now);
  await players.seen({ tenant: B, pseudonym: steve.B, user_id: "uuid-steve", name: "SteveSun", op: false }, now);
  // Alex keeps full privacy: no name in the directory.
  await deps.servers!.register({ tenant: A, server_id: "moon-1", ip: "203.0.113.5", name: "Moonlands Survival" }, now);
  await deps.servers!.register({ tenant: B, server_id: "sun-1", ip: "198.51.100.7", name: "Sunlands Creative" }, now);
  for (const [tenant, user] of [[A, "uuid-steve"], [A, "uuid-alex"], [B, "uuid-steve"]] as const) {
    await deps.memories.add(owner(user, tenant), { text: `${SECRET} memory` });
    await deps.history.append(thread(user, { tenant }), { role: "user", content: `${SECRET} question` }, { role: "assistant", content: `${SECRET} answer` });
    await deps.history.append(thread(user, { tenant, task: "farm-1" }), { role: "user", content: `${SECRET} task` });
  }
  await deps.history.append(thread("uuid-steve", { tenant: A, visibility: "public", server: "moon-1" }), { role: "user", content: `[SteveMoon] ${SECRET} public` });
  await deps.history.append(thread("uuid-steve", { tenant: B, visibility: "public", server: "sun-1" }), { role: "user", content: `[SteveSun] ${SECRET} public` });
  await deps.bans.block(B, steve.B, "admin");

  const server = serve({ port: 0, routes: routes(deps, handlers) });
  servers.push(server);
  const base = `http://localhost:${server.port}`;
  /** A session of [tenant] with [role], as its cookie. */
  const signIn = async (tenant: string, role: "full" | "view" | "payer") => {
    const made = await issueLink(billing, { tenant, role, issuer: role === "payer" ? "telegram" : "console" });
    const entered = await fetch(`${base}/api/panel/enter`, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ token: made.url.split("#")[1] }) });
    return entered.headers.get("Set-Cookie")!.split(";")[0]!;
  };
  const call = async (cookie: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}/api/panel${path}`, {
      method,
      headers: { Cookie: cookie, Origin: base, "Content-Type": "application/json" },
      ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    const text = await response.text();
    return { status: response.status, text, body: text.startsWith("{") ? JSON.parse(text) : null };
  };
  // The clock moves a second after every request, so the journal and the sessions have an order.
  const tick = async <T>(made: Promise<T>) => {
    const value = await made;
    advance(1000);
    return value;
  };
  return { deps, billing, admin, audit, runs, A, B, steve, alex, signIn: (tenant: string, role: "full" | "view" | "payer") => tick(signIn(tenant, role)), call: (cookie: string, method: string, path: string, body?: unknown) => tick(call(cookie, method, path, body)) };
};

type Hosted = Awaited<ReturnType<typeof hosted>>;

/** The routes TASK-2.4 adds: everything but enter, me, logout, and billing; a face is fetched from the network, so it's checked alone. */
const OWN = PANEL_ROUTES.filter((r) => r.access !== "public" && !["/me", "/logout", "/logout-all"].includes(r.path) && !r.path.startsWith("/billing") && !r.path.endsWith("/head"));

/** Every route with its parameters filled with [id], and the body a change sends. */
const walk = async (h: Hosted, cookie: string, id: string, serverId: string) => {
  const answers: Array<{ route: string; status: number; text: string }> = [];
  for (const route of OWN) {
    const path = route.path.replace(":id", id);
    const query = route.path === "/usage" ? "?days=90" : route.path === "/players" ? `?search=${id}` : "";
    const answer = await h.call(cookie, route.method, `${path}${query}`, route.method === "GET" ? undefined : { server_id: serverId });
    answers.push({ route: `${route.method} ${route.path}`, status: answer.status, text: answer.text });
  }
  return answers;
};

describe("the server panel's own pages", () => {
  test("a session of another server reaches nothing of this one, through any route", async () => {
    const h = await hosted();
    const sunlands = await h.signIn(h.B, "full");
    for (const answer of await walk(h, sunlands, h.steve.A, "moon-1")) {
      // Nothing that names Moonlands' player, server, or words; a change on its player or server is refused.
      for (const word of [h.steve.A, h.alex, "SteveMoon", "Moonlands", "moon-1", SECRET]) expect(`${answer.route} ${answer.text}`).not.toContain(word);
      if (answer.route.startsWith("POST")) expect([404]).toContain(answer.status);
    }
    // Another server's player has no face here: the directory is asked for this tenant only, and nothing is fetched.
    expect((await h.call(sunlands, "GET", `/players/${h.steve.A}/head`)).status).toBe(404);
    expect((await h.call(await h.signIn(h.A, "payer"), "GET", `/players/${h.steve.A}/head`)).status).toBe(403);
    // Moonlands' things are as they were: no ban, its conversation and public thread intact.
    expect(await h.deps.bans.has(h.A, h.steve.A)).toBe(false);
    expect((await h.deps.history.load(thread("uuid-steve", { tenant: h.A }))).messages.length).toBe(2);
    expect((await h.deps.history.load(thread("uuid-steve", { tenant: h.A, visibility: "public", server: "moon-1" }))).messages.length).toBe(1);
    expect(await h.audit.list({ limit: 10, tenant: h.A, area: "panel" })).toEqual(expect.not.arrayContaining([expect.objectContaining({ action: "panel.player.block" })]));
  });

  test("no answer holds a question, an answer, a tool's data, or a memory, even after every change", async () => {
    const h = await hosted();
    const moon = await h.signIn(h.A, "full");
    for (const id of [h.steve.A, h.alex]) {
      for (const answer of await walk(h, moon, id, "moon-1")) {
        expect(answer.text).not.toContain(SECRET);
        expect(answer.status).toBeLessThan(500);
      }
    }
  });

  test("a payer sees no players, bans, usage, sessions, or journal; a read-only session reads but changes nothing", async () => {
    const h = await hosted();
    const payer = await h.signIn(h.A, "payer");
    for (const answer of await walk(h, payer, h.steve.A, "moon-1")) expect(`${answer.route} ${answer.status}`).toBe(`${answer.route} 403`);
    const viewer = await h.signIn(h.A, "view");
    for (const answer of await walk(h, viewer, h.steve.A, "moon-1")) {
      const route = OWN.find((r) => `${r.method} ${r.path}` === answer.route)!;
      expect(`${answer.route} ${answer.status}`).toBe(`${answer.route} ${route.access === "full" ? 403 : 200}`);
    }
    expect(await h.deps.bans.has(h.A, h.steve.A)).toBe(false);
    expect((await h.deps.history.load(thread("uuid-steve", { tenant: h.A }))).messages.length).toBe(2);
  });

  test("players: names from this server's directory, a private one by pseudonym, last question and counts, no money", async () => {
    const h = await hosted();
    const moon = await h.signIn(h.A, "view");
    const list = (await h.call(moon, "GET", "/players")).body;
    expect(list.total).toBe(2);
    const steve = list.players.find((p: any) => p.user_id === h.steve.A);
    expect(steve).toMatchObject({ player: { name: "SteveMoon", op: true }, questions: 1, errors: 0, blocked: false });
    expect(steve.last_question_at).toBe("2026-10-18T12:00:00.000Z");
    expect(list.players.find((p: any) => p.user_id === h.alex)).toMatchObject({ player: null, errors: 1 });
    expect(JSON.stringify(list)).not.toContain("cost");
    // By the start of a name this server knows; Sunlands' name of the same account finds nobody here.
    expect((await h.call(moon, "GET", "/players?search=Steve")).body.players.map((p: any) => p.user_id)).toEqual([h.steve.A]);
    expect((await h.call(moon, "GET", "/players?search=SteveSun")).body.total).toBe(0);
    const one = (await h.call(moon, "GET", `/players/${h.steve.A}`)).body;
    expect(one).toMatchObject({ user_id: h.steve.A, player: { name: "SteveMoon" }, questions: 1, blocked: false, servers: [{ server_id: "moon-1", name: "Moonlands Survival", questions: 1 }] });
    expect(one.runs[0]).toMatchObject({ model: "test/model", tools: [{ name: "get_inventory", ok: true }, { name: "search_web", ok: false, code: "timeout" }] });
    expect(one.runs[0].cost_usd).toBeUndefined();
  });

  test("a block and an unblock hold on this server only and go to its journal", async () => {
    const h = await hosted();
    const moon = await h.signIn(h.A, "full");
    expect((await h.call(moon, "POST", `/players/${h.steve.A}/block`)).body).toEqual({ blocked: true });
    expect(await h.deps.bans.has(h.A, h.steve.A)).toBe(true);
    // The same account on Sunlands is another pseudonym, and Sunlands' own ban stays Sunlands'.
    expect(await h.deps.bans.has(h.B, h.steve.A)).toBe(false);
    expect((await h.call(moon, "GET", "/players/blocked")).body.bans).toEqual([
      { user_id: h.steve.A, player: { name: "SteveMoon", op: true }, blocked_at: expect.any(String), by: { kind: "console", name: null } },
    ]);
    expect((await h.call(moon, "POST", `/players/${h.steve.A}/unblock`)).body).toEqual({ blocked: false });
    expect(await h.deps.bans.has(h.A, h.steve.A)).toBe(false);
    expect(await h.deps.bans.has(h.B, h.steve.B)).toBe(true);
    const journal = (await h.call(moon, "GET", "/audit")).body.entries;
    expect(journal.slice(0, 2).map((e: any) => e.action)).toEqual(["panel.player.unblock", "panel.player.block"]);
    expect(journal[0]).toMatchObject({ actor: { kind: "console", name: null }, target: h.steve.A, player: { name: "SteveMoon" } });
    expect(JSON.stringify(journal)).not.toContain("ip");
    // Sunlands' journal has none of it.
    const sun = await h.signIn(h.B, "full");
    expect((await h.call(sun, "GET", "/audit")).body.entries.map((e: any) => e.action)).toEqual(["panel.enter"]);
  });

  test("clearing a player's context is /allay new on this server: memories, agents, and other servers stay", async () => {
    const h = await hosted();
    const moon = await h.signIn(h.A, "full");
    expect((await h.call(moon, "POST", `/players/${h.steve.A}/reset`)).body).toEqual({ cleared: true });
    expect((await h.deps.history.load(thread("uuid-steve", { tenant: h.A }))).messages).toEqual([]);
    expect((await h.deps.history.load(thread("uuid-steve", { tenant: h.A, task: "farm-1" }))).messages.length).toBe(1);
    expect((await h.deps.history.load(thread("uuid-steve", { tenant: h.B }))).messages.length).toBe(2);
    expect((await h.deps.history.load(thread("uuid-alex", { tenant: h.A }))).messages.length).toBe(2);
    expect(await h.deps.memories.list(owner("uuid-steve", h.A))).toHaveLength(1);
    // A private player the backend can't tell has nothing it can find: no consent, memory, or name.
    const nobody = h.deps.pseudonyms.of(h.A, "uuid-nobody");
    await h.runs.add({ ...(await h.runs.list({ server: h.A, limit: 1 }))[0]!, id: crypto.randomUUID(), user_id: nobody });
    expect((await h.call(moon, "POST", `/players/${nobody}/reset`)).body.error.code).toBe("UNKNOWN_PLAYER");
    expect((await h.audit.list({ limit: 10, tenant: h.A })).some((e) => e.action === "panel.player.reset" && e.target === h.steve.A)).toBe(true);
  });

  test("clearing the server's context ends its public thread only, on one server or all of the license's", async () => {
    const h = await hosted();
    const moon = await h.signIn(h.A, "full");
    await h.deps.history.append(thread("uuid-alex", { tenant: h.A, visibility: "public", server: "moon-2" }), { role: "user", content: "[Alex] hi" });
    expect((await h.call(moon, "POST", "/context/reset", { server_id: "sun-1" })).status).toBe(404);
    expect((await h.call(moon, "POST", "/context/reset", { server_id: "moon-1" })).body).toEqual({ cleared: 1 });
    expect((await h.deps.history.load(thread("x", { tenant: h.A, visibility: "public", server: "moon-1" }))).messages).toEqual([]);
    expect((await h.deps.history.load(thread("x", { tenant: h.A, visibility: "public", server: "moon-2" }))).messages.length).toBe(1);
    expect((await h.call(moon, "POST", "/context/reset")).body).toEqual({ cleared: 1 });
    expect((await h.deps.history.load(thread("x", { tenant: h.A, visibility: "public", server: "moon-2" }))).messages).toEqual([]);
    // Sunlands' public thread and Moonlands' players' own conversations stay.
    expect((await h.deps.history.load(thread("x", { tenant: h.B, visibility: "public", server: "sun-1" }))).messages.length).toBe(1);
    expect((await h.deps.history.load(thread("uuid-steve", { tenant: h.A }))).messages.length).toBe(2);
    expect(await h.deps.memories.list(owner("uuid-steve", h.A))).toHaveLength(1);
    const journal = (await h.call(moon, "GET", "/audit")).body.entries;
    expect(journal.slice(0, 2).map((e: any) => [e.action, e.target])).toEqual([["panel.server.reset", "*"], ["panel.server.reset", "moon-1"]]);
  });

  test("usage and the overview: a license's money as a share of its limit, a server's own key in dollars", async () => {
    const h = await hosted();
    const moon = await h.signIn(h.A, "view");
    const usage = (await h.call(moon, "GET", "/usage?days=7")).body;
    expect(usage.series).toHaveLength(7);
    const today = usage.series.at(-1);
    // $0.06 of a $3 limit.
    expect(today).toMatchObject({ questions: 2, errors: 1, searches: 2, limit_percent: 2, byok_usd: 0 });
    expect(today.tools).toEqual(expect.arrayContaining([{ name: "search_web", calls: 2, failed: 2 }]));
    expect(today.models).toEqual([{ model: "test/model", payer: "license", runs: 2, limit_percent: 2, byok_usd: 0 }]);
    expect(JSON.stringify(usage)).not.toContain("0.06");
    expect((await h.call(moon, "GET", "/usage?days=12")).status).toBe(400);
    const overview = (await h.call(moon, "GET", "/overview")).body;
    expect(overview).toMatchObject({ server: { name: "Moonlands Survival" }, byok: false, servers: 1, players: 2, blocked: 0, today: { questions: 2, errors: 1, players: 2 } });
    expect(overview.plan).toMatchObject({ active: true, used_percent: expect.any(Number) });
    const sun = await h.signIn(h.B, "view");
    const own = (await h.call(sun, "GET", "/usage?days=7")).body.series.at(-1);
    expect(own).toMatchObject({ byok_usd: 0.25, limit_percent: 0, models: [{ model: "my/own-model", payer: "byok", byok_usd: 0.25 }] });
    expect((await h.call(sun, "GET", "/overview")).body).toMatchObject({ byok: true, week: { byok_usd: 0.25 }, blocked: 1 });
  });

  test("servers and sessions show this license's alone, without addresses it connects from or ids", async () => {
    const h = await hosted();
    const moon = await h.signIn(h.A, "full");
    await h.signIn(h.A, "view");
    await h.signIn(h.B, "full");
    const list = (await h.call(moon, "GET", "/servers")).body.servers;
    expect(list).toEqual([expect.objectContaining({ server_id: "moon-1", name: "Moonlands Survival", questions: 2, players: 2 })]);
    expect(JSON.stringify(list)).not.toContain("203.0.113.5");
    const sessions = (await h.call(moon, "GET", "/sessions")).body.sessions;
    expect(sessions.map((s: any) => [s.role, s.current])).toEqual([["view", false], ["full", true]]);
    expect(Object.keys(sessions[0]).sort()).toEqual(["current", "expires_at", "issuer", "role", "signed_in_at"]);
  });

  test("the panel has no way to erase a player's data", () => {
    expect(PANEL_ROUTES.filter((r) => r.method === "DELETE" || /erase|forget|memor|death|place/.test(r.path))).toEqual([]);
  });
});

const MONGODB = process.env.ALLAY_TEST_MONGODB;
const clock = { time: Date.UTC(2026, 11, 18, 12) };
const now = () => clock.time;

if (MONGODB) {
  beforeAll(async () => {
    await mongoose.connect(MONGODB);
    await Promise.all([RunModel.syncIndexes(), SessionModel.syncIndexes(), AdminSessionModel.syncIndexes()]);
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
}

type Stores = { runs: () => RunStore; history: () => HistoryStore; bans: () => BanStore; sessions: () => SessionStore };
/** Both kinds of store answer the panel alike; MongoDB's run too when ALLAY_TEST_MONGODB points at a throwaway database. */
const stores: Array<[string, Stores]> = [
  ["memory", { runs: memoryRuns, history: () => memoryHistory(now), bans: memoryBans, sessions: () => memorySessions(now) }],
  ...(MONGODB ? [["mongodb", { runs: () => mongoRuns, history: () => mongoHistory(now), bans: () => mongoBans, sessions: () => mongoSessions(now) }] as [string, Stores]] : []),
];

describe.each(stores)("the %s stores behind the server panel", (_, make) => {
  const tenant = () => `license:t${crypto.randomUUID().slice(0, 8)}`;

  test("usage sums one tenant's runs by day: questions, errors, money by payer, models, and tools", async () => {
    const runs = make.runs();
    const [mine, theirs] = [tenant(), tenant()];
    const at = (iso: string) => new Date(iso);
    const base = { kind: "ask" as const, payer: "license" as const, user_id: "p_00000000000000000001", model: "m/one", input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, steps: 1, searches: 0, duration_ms: 10, result: "ok" as const };
    await runs.add({ ...base, id: crypto.randomUUID(), at: at("2026-12-17T10:00:00Z"), server: mine, cost: 0.01, tools: [{ name: "a", ok: true }] });
    await runs.add({ ...base, id: crypto.randomUUID(), at: at("2026-12-18T09:00:00Z"), server: mine, cost: 0.02, tools: [{ name: "a", ok: false }, { name: "b", ok: true }], searches: 2, result: "error" });
    await runs.add({ ...base, id: crypto.randomUUID(), at: at("2026-12-18T10:00:00Z"), server: mine, cost: 0.5, payer: "byok", model: "own/x", kind: "summary", tools: [] });
    await runs.add({ ...base, id: crypto.randomUUID(), at: at("2026-12-18T10:00:00Z"), server: theirs, cost: 9, tools: [{ name: "c", ok: true }] });
    await runs.add({ ...base, id: crypto.randomUUID(), at: at("2026-12-10T10:00:00Z"), server: mine, cost: 7, tools: [] });
    const days = await runs.usage(mine, at("2026-12-17T00:00:00Z"));
    expect(days.map((d) => d.day)).toEqual(["2026-12-17", "2026-12-18"]);
    const today = days[1]!;
    expect(today).toMatchObject({ questions: 1, errors: 1, cancelled: 0, searches: 2 });
    expect(today.cost).toEqual({ license: 0.02, byok: 0.5, self: 0 });
    expect([...today.models].sort((a, b) => a.model.localeCompare(b.model))).toEqual([
      { model: "m/one", payer: "license", runs: 1, cost: 0.02 },
      { model: "own/x", payer: "byok", runs: 1, cost: 0.5 },
    ]);
    expect([...today.tools].sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "a", calls: 1, failed: 1 }, { name: "b", calls: 1, failed: 0 }]);
    expect(await runs.usage(tenant(), at("2026-12-01T00:00:00Z"))).toEqual([]);
  });

  test("clearing a server's context ends its public threads only, one server's or all of the tenant's", async () => {
    const history = make.history();
    const [mine, theirs] = [tenant(), tenant()];
    const say = (t: string, visibility?: string, server?: string, user = "u1") => history.append(thread(user, { tenant: t, visibility, server }), { role: "user", content: "hi" });
    await say(mine, "public", "s1");
    await say(mine, "public", "s2");
    await say(mine);
    await say(theirs, "public", "s1");
    expect(await history.clearPublic(mine, "s1")).toBe(1);
    expect((await history.load(thread("u1", { tenant: mine, visibility: "public", server: "s1" }))).messages).toEqual([]);
    expect((await history.load(thread("u1", { tenant: mine, visibility: "public", server: "s2" }))).messages).toHaveLength(1);
    expect(await history.clearPublic(mine)).toBe(1);
    expect((await history.load(thread("u1", { tenant: mine, visibility: "public", server: "s2" }))).messages).toEqual([]);
    expect((await history.load(thread("u1", { tenant: mine }))).messages).toHaveLength(1);
    expect((await history.load(thread("u1", { tenant: theirs, visibility: "public", server: "s1" }))).messages).toHaveLength(1);
  });

  test("bans and sessions list one tenant's alone", async () => {
    const bans = make.bans();
    const sessions = make.sessions();
    const [mine, theirs] = [tenant(), tenant()];
    await bans.block(mine, "p_00000000000000000001", "panel:console");
    await bans.block(theirs, "p_00000000000000000002", "admin");
    expect((await bans.list(10, mine)).map((b) => [b.pseudonym, b.tenant])).toEqual([["p_00000000000000000001", mine]]);
    const until = new Date(now() + 86_400_000);
    const first = await sessions.create("panel:console", 3600, { tenant: mine, role: "full", until });
    clock.time += 1000;
    await sessions.create("panel:telegram", 3600, { tenant: mine, role: "payer", until });
    await sessions.create("panel:console", 3600, { tenant: theirs, role: "full", until });
    const listed = await sessions.ofTenant(mine, first);
    expect(listed.map((s) => [s.username, s.role, s.current])).toEqual([["panel:telegram", "payer", false], ["panel:console", "full", true]]);
    clock.time += 3601 * 1000;
    expect(await sessions.ofTenant(mine)).toEqual([]);
  });
});
