import { afterEach, describe, expect, test } from "bun:test";
import { serve, type Server } from "bun";
import { routes } from "../src/application/routes";
import { type Billing, createLicense } from "../src/entities/license/lib/billing";
import { Line, type Places } from "../src/entities/license/lib/limits";
import { applyLimits, limitOf, mergeLimits } from "../src/entities/license/lib/server-limits";
import { admit } from "../src/features/billing/gate";
import { handleAsk } from "../src/features/ask/ask.controller";
import { handleAskX } from "../src/features/askx/askx.controller";
import { handleChat, handleRun, handleRunEvents, handleToolResult } from "../src/features/chat/chat.controller";
import { handleHealth } from "../src/features/health/health.controller";
import { handleLicense } from "../src/features/billing/license.controller";
import { handleServer } from "../src/features/servers/server.controller";
import { handleTelegram } from "../src/features/telegram/telegram.controller";
import { handleConsent, handleMemories, handleMemory, handleSession, handleUser } from "../src/features/users/users.controller";
import { tenantValues } from "../src/shared/infra/settings/overrides";
import { finish, readSse, scripted, testBilling, testDeps, text } from "./helpers";

const DAY = 86_400_000;

let server: Server<undefined> | undefined;
afterEach(() => {
  server?.stop(true);
  tenantValues.clear();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Runs [work] with some settings changed through the environment, as an operator would. */
const withSettings = async (values: Record<string, string>, work: () => Promise<void>) => {
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  try {
    await work();
  } finally {
    for (const key of Object.keys(values)) delete process.env[key];
  }
};

/** Whether a promise settled within a few ticks, and with what. */
const settled = async <T>(promise: Promise<T>) => {
  let result: { value: T } | undefined;
  void promise.then((value) => (result = { value }));
  await tick();
  return result;
};

describe("a license's line", () => {
  const places = (over: Partial<Places> = {}) => () => ({ server: 2, license: 3, queue: 2, seconds: 60, ...over });

  test("a server takes its places at once; the next question waits its turn and goes in when one frees", async () => {
    const line = new Line(places());
    const first = await line.enter("license:a", "lobby");
    const second = await line.enter("license:a", "lobby");
    expect(first.ok && second.ok).toBe(true);
    const heard: number[] = [];
    const third = line.enter("license:a", "lobby", undefined, (position) => heard.push(position));
    expect(await settled(third)).toBeUndefined();
    expect(heard).toEqual([1]);
    expect(line.load("license:a")).toEqual({ running: 2, waiting: 1 });
    if (first.ok) first.release();
    const entered = await third;
    expect(entered.ok).toBe(true);
    expect(line.load("license:a")).toEqual({ running: 2, waiting: 0 });
  });

  test("another server goes past a server that waits; the license's places hold for all its servers", async () => {
    const line = new Line(places());
    await line.enter("license:a", "lobby");
    await line.enter("license:a", "lobby");
    const waiting = line.enter("license:a", "lobby");
    // Survival has places of its own: it doesn't wait behind the lobby.
    expect((await line.enter("license:a", "survival")).ok).toBe(true);
    // Now the license's three are taken: survival's next waits too.
    const late = line.enter("license:a", "survival");
    expect(await settled(late)).toBeUndefined();
    expect(await settled(waiting)).toBeUndefined();
    // Another license never waits on this one.
    expect((await line.enter("license:b", "lobby")).ok).toBe(true);
  });

  test("a full line refuses at once, a wait ends on time, and a cancel leaves the line", async () => {
    const line = new Line(places({ server: 1, queue: 1, seconds: 0.05 }));
    const held = await line.enter("license:a", "lobby");
    const waiting = line.enter("license:a", "lobby");
    expect(await line.enter("license:a", "lobby")).toEqual({ ok: false, reason: "full" });
    expect(await waiting).toEqual({ ok: false, reason: "timeout" });
    const stop = new AbortController();
    const cancelled = line.enter("license:a", "lobby", stop.signal);
    stop.abort();
    expect(await cancelled).toEqual({ ok: false, reason: "cancelled" });
    expect(line.load("license:a")).toEqual({ running: 1, waiting: 0 });
    if (held.ok) held.release();
    expect(line.load("license:a")).toEqual({ running: 0, waiting: 0 });
  });

  test("a line of 0 waits for nothing", async () => {
    const line = new Line(places({ server: 1, queue: 0 }));
    await line.enter("license:a", "lobby");
    expect(await line.enter("license:a", "lobby")).toEqual({ ok: false, reason: "full" });
  });
});

/** A license with money on [billing], as `admit` sees its caller. */
const paying = async (billing: Billing) => {
  const made = await createLicense(billing);
  await billing.licenses.grant(made.license_id, { budget: 10, starts: new Date(Date.now() - 1000), ends: new Date(Date.now() + DAY) });
  const license = (await billing.licenses.get(made.license_id))!;
  return { made, license, caller: { tenant: `license:${license.id}`, license } };
};

describe("questions on a license's money", () => {
  test("each server asks HOSTED_PER_MINUTE a minute; past it RATE_LIMITED says when to ask again", async () => {
    await withSettings({ HOSTED_PER_MINUTE: "3" }, async () => {
      const billing = testBilling({ enabled: true });
      const { caller } = await paying(billing);
      for (let i = 0; i < 3; i++) {
        const admitted = await admit(billing, new Headers(), undefined, caller, undefined, "lobby");
        expect(admitted.ok).toBe(true);
        if (admitted.ok) admitted.admission.release();
      }
      const fourth = await admit(billing, new Headers(), undefined, caller, undefined, "lobby");
      expect(fourth.ok).toBe(false);
      if (!fourth.ok) {
        expect(fourth.error.code).toBe("RATE_LIMITED");
        expect(fourth.error.extra.retry_after).toBeGreaterThan(0);
      }
      // A network's other server has its own minute.
      expect((await admit(billing, new Headers(), undefined, caller, undefined, "survival")).ok).toBe(true);
    });
  });

  test("past its places a question waits in line; overflow and a wait too long answer RATE_LIMITED", async () => {
    await withSettings({ HOSTED_CONCURRENT: "2", HOSTED_QUEUE: "1" }, async () => {
      const billing = testBilling({ enabled: true });
      const { caller } = await paying(billing);
      const ask = async () => {
        const admitted = await admit(billing, new Headers(), undefined, caller, undefined, "lobby");
        if (!admitted.ok) throw admitted.error;
        return admitted.admission;
      };
      const [one, two, three, four] = [await ask(), await ask(), await ask(), await ask()];
      expect(await one.enter!()).toBeUndefined();
      expect(await two.enter!()).toBeUndefined();
      const heard: number[] = [];
      const waiting = three.enter!(undefined, (position) => heard.push(position));
      expect(await settled(waiting)).toBeUndefined();
      expect(heard).toEqual([1]);
      // The line holds one: the next is refused at once, with the rate's code, so every plugin understands it.
      const refused = await four.enter!();
      expect(refused?.code).toBe("RATE_LIMITED");
      expect(refused?.extra.retry_after).toBe(10);
      one.release();
      expect(await waiting).toBeUndefined();
      // A release before the place came takes the question out of the line.
      const five = await ask();
      const leaving = five.enter!();
      five.release();
      expect((await leaving)?.code).toBe("CANCELLED");
      two.release();
      three.release();
      expect(billing.limits.line.load(caller.tenant)).toEqual({ running: 0, waiting: 0 });
    });
  });

  test("a license's own limit beats the common one, and another license doesn't get it", async () => {
    await withSettings({ HOSTED_CONCURRENT: "1" }, async () => {
      const billing = testBilling({ enabled: true });
      const big = await paying(billing);
      const small = await paying(billing);
      const merged = mergeLimits(big.license, { HOSTED_CONCURRENT: 3, HOSTED_PER_MINUTE: 5000 });
      expect(merged.ok).toBe(true);
      if (!merged.ok) return;
      applyLimits({ id: big.license.id, limits: merged.limits });
      expect(limitOf(big.license, "HOSTED_CONCURRENT")).toBe(3);
      expect(limitOf(small.license, "HOSTED_CONCURRENT")).toBe(1);
      const enter = async (who: typeof big) => {
        const admitted = await admit(billing, new Headers(), undefined, who.caller, undefined, "lobby");
        if (!admitted.ok) throw admitted.error;
        return settled(admitted.admission.enter!());
      };
      for (let i = 0; i < 3; i++) expect(await enter(big)).toEqual({ value: undefined });
      expect(await enter(big)).toBeUndefined();
      expect(await enter(small)).toEqual({ value: undefined });
      expect(await enter(small)).toBeUndefined();
      // Back to the common one: null clears it.
      const cleared = mergeLimits({ limits: merged.limits }, { HOSTED_CONCURRENT: null });
      expect(cleared.ok && cleared.limits).toEqual({ HOSTED_PER_MINUTE: 5000 });
    });
  });

  test("a license's own limit is held to its setting's bounds, and only a server's limits may be set", () => {
    const merged = mergeLimits({}, { HOSTED_CONCURRENT: 0, MAX_ACTIVE_RUNS: 5, MEMORY_MAX: 2.5 });
    expect(merged.ok).toBe(false);
    if (merged.ok) return;
    expect(merged.errors).toEqual({ HOSTED_CONCURRENT: "must be 1–1000", MAX_ACTIVE_RUNS: "not a server's limit", MEMORY_MAX: "not a whole number" });
  });

  test("a license's own numbers reach what only knows its tenant: memories, steps, and BYOK", () => {
    applyLimits({ id: "big", limits: { MEMORY_MAX: 500, MAX_AGENT_STEPS: 40, BYOK_PER_MINUTE: 100 } });
    expect(tenantValues.get("license:big", "MEMORY_MAX")).toBe(500);
    expect(tenantValues.get("license:other", "MEMORY_MAX")).toBe(200);
    const billing = testBilling({ enabled: true });
    for (let i = 0; i < 100; i++) {
      const take = billing.limits.byok.take("license:big");
      expect(take.ok).toBe(true);
      if (take.ok) take.release();
    }
    expect(billing.limits.byok.take("license:big").ok).toBe(false);
    applyLimits({ id: "big" });
    expect(tenantValues.get("license:big", "MEMORY_MAX")).toBe(200);
  });
});

describe("the stream while a question waits", () => {
  const backend = async () => {
    const billing = testBilling({ enabled: true });
    const deps = testDeps(scripted([[...text("Hi."), finish()]]).model, { billing });
    server = serve({ port: 0, routes: routes(deps, {
      handleAsk, handleAskX, handleChat, handleToolResult, handleRun, handleRunEvents, handleHealth, handleUser, handleSession, handleConsent, handleMemories, handleMemory, handleLicense, handleTelegram, handleServer,
    } as Parameters<typeof routes>[1]) });
    const base = `http://localhost:${server.port}`;
    const { made, caller } = await paying(billing);
    const ask = (body: Record<string, unknown> = {}) =>
      fetch(`${base}/api/v2/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", Authorization: `Bearer ${made.license}` },
        body: JSON.stringify({ user_id: "player-1", player: { name: "Steve" }, message: "hi", server: { id: "srv-1" }, ...body }),
      });
    return { billing, base, made, caller, ask };
  };

  test("the plugin hears `queued` with its place, then the run starts once a place frees", async () => {
    await withSettings({ HOSTED_CONCURRENT: "1" }, async () => {
      const b = await backend();
      const held = await b.billing.limits.line.enter(b.caller.tenant, "srv-1");
      const events = await readSse(await b.ask({ request_id: "question-0001" }), (event) => {
        if (event.event === "queued" && held.ok) held.release();
      });
      expect(events.map((e) => e.event).slice(0, 2)).toEqual(["queued", "start"]);
      expect(events[0].data).toMatchObject({ position: 1, run_id: (events[1].data as { run_id: string }).run_id });
      expect(events.at(-1)!.event).toBe("done");
    });
  });

  test("a plugin without request_id waits the same way, and a wait too long ends in an error event", async () => {
    await withSettings({ HOSTED_CONCURRENT: "1", HOSTED_QUEUE_SECONDS: "5" }, async () => {
      const b = await backend();
      applyLimits({ id: b.made.license_id, limits: { HOSTED_QUEUE_SECONDS: 5 } });
      const held = await b.billing.limits.line.enter(b.caller.tenant, "srv-1");
      const started = Date.now();
      const events = await readSse(await b.ask());
      expect(events.map((e) => e.event)).toEqual(["queued", "error"]);
      expect(events[1].data).toMatchObject({ code: "RATE_LIMITED", retry_after: 10 });
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_900);
      if (held.ok) held.release();
    });
  }, 10_000);

  test("DELETE takes a waiting question out of the line", async () => {
    await withSettings({ HOSTED_CONCURRENT: "1" }, async () => {
      const b = await backend();
      const held = await b.billing.limits.line.enter(b.caller.tenant, "srv-1");
      let runId = "";
      const reading = readSse(await b.ask({ request_id: "question-0002" }), async (event) => {
        if (event.event !== "queued") return;
        runId = (event.data as { run_id: string }).run_id;
        const cancelled = await fetch(`${b.base}/api/v2/chat/${runId}`, { method: "DELETE", headers: { Authorization: `Bearer ${b.made.license}` } });
        expect(cancelled.status).toBe(200);
      });
      const events = await reading;
      expect(events.map((e) => e.event)).toEqual(["queued"]);
      expect(b.billing.limits.line.load(b.caller.tenant)).toEqual({ running: 1, waiting: 0 });
      if (held.ok) held.release();
    });
  });
});
