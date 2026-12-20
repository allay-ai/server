import { describe, expect, test } from "bun:test";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { classify, runAllay } from "../src/agent/allay";
import { LoginLimiter } from "../src/entities/admin/lib/admin";
import { checkUrl, isPrivateAddress, preflight, resetChecks } from "../src/entities/license/lib/byok";
import { Limiter } from "../src/entities/license/lib/limits";
import { writesRefusal } from "../src/entities/license/lib/writes";
import { Settings } from "../src/shared/infra/settings/settings";
import { calculate } from "../src/agent/tools/calculate";
import { offeredTools } from "../src/agent/tools/game.tools";
import { memoryConsents } from "../src/infrastructure/privacy/consents";
import { rollupUpdate, type RunRecord } from "../src/infrastructure/runs/runs";
import { memoryServers } from "../src/infrastructure/servers/servers";
import { testVault } from "../src/shared/infra/settings/secrets";
import { memorySettings } from "../src/shared/infra/settings/store";
import { validRanges } from "../src/shared/lib/address";
import { fakeNet, testBilling, testDeps } from "./helpers";

// What the security audit of 2026-12-11 found, each held to its fix.

describe("addresses", () => {
  test("IPv4 inside IPv6, as URL parsing writes it, is private", async () => {
    for (const ip of ["::ffff:7f00:1", "::ffff:a9fe:a9fe", "::ffff:a00:5", "::7f00:1", "::ffff:127.0.0.1"]) expect(isPrivateAddress(ip)).toBe(true);
    const refused = await checkUrl("https://[::ffff:127.0.0.1]:8443/v1", fakeNet());
    expect(refused?.toApiError().code).toBe("PROVIDER_URL_REJECTED");
  });

  test("a range with an empty or odd prefix length is unreadable, not /0", () => {
    for (const list of ["10.0.0.1/", "10.0.0.1/x", "10.0.0.1/ 8", "::1/"]) expect(validRanges(list)).toBe(false);
    expect(validRanges("10.0.0.0/8, ::1/128")).toBe(true);
  });
});

describe("the OpenRouter catalog", () => {
  test("comes from OpenRouter's own address, whatever base URL a server sends", async () => {
    resetChecks();
    const net = fakeNet({
      // A filtered list: what a query in a server's base URL would fetch.
      "https://openrouter.ai/api/v1/models?": () => Response.json({ data: [] }),
      "https://openrouter.ai/api/v1/models": () => Response.json({ data: [{ id: "openai/gpt-6-luna", supported_parameters: ["tools"] }] }),
    });
    await preflight({ baseURL: "https://openrouter.ai/api/v1/models?category=none#", apiKey: "sk-or-attacker-123456", model: "openai/gpt-6-luna" }, net);
    expect(await preflight({ baseURL: "https://openrouter.ai/api/v1", apiKey: "sk-or-victim-1234567", model: "openai/gpt-6-luna" }, net)).toBeUndefined();
    expect(net.calls.filter((url) => url.endsWith("/models"))).toEqual(["https://openrouter.ai/api/v1/models"]);
    resetChecks();
  });
});

describe("the admin panel's sign-in limits", () => {
  const clock = () => {
    let now = 1_000_000;
    return { now: () => now, advance: (ms: number) => (now += ms) };
  };

  test("wrong setup or recovery codes lock their own address only", () => {
    const limiter = new LoginLimiter(clock().now);
    for (let i = 0; i < 10; i++) limiter.fail("203.0.113.1");
    expect(limiter.blocked("203.0.113.1")).toBeGreaterThan(0);
    expect(limiter.blocked("198.51.100.7")).toBe(0);
  });

  test("a name's lock keeps strangers out, not the address its owner signed in from", () => {
    const limiter = new LoginLimiter(clock().now);
    limiter.succeed("owner", "198.51.100.7");
    for (let i = 0; i < 5; i++) limiter.fail("203.0.113.1", "owner");
    expect(limiter.blocked("192.0.2.9", "owner")).toBeGreaterThan(0);
    expect(limiter.blocked("198.51.100.7", "owner")).toBe(0);
  });

  test("a flood that fills the map lifts no lock on a name", () => {
    const limiter = new LoginLimiter(clock().now);
    for (let i = 0; i < 5; i++) limiter.fail("203.0.113.1", "owner");
    for (let i = 0; i < 26_000; i++) limiter.fail(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, `guess${i}`);
    expect(limiter.blocked("192.0.2.9", "owner")).toBeGreaterThan(0);
  });
});

describe("the calculator", () => {
  test("builds no matrix, range, or long text", () => {
    for (const expression of ["ones(20000, 20000)", "zeros(1e4, 1e4)", "range(1, 1e9)", "1:1e9", "[1, 2, 3]", "format(1, 1e8)", "identity(1e5)", "f = ones; f(9e3, 9e3)"]) {
      expect(() => calculate(expression)).toThrow();
    }
  });

  test("still computes what players ask", () => {
    expect(calculate("ceil(1000 / 64)")).toBe("16");
    expect(calculate("3 hours to seconds")).toBe("10800 seconds");
    expect(calculate("x = 27; x * 64")).toContain("1728");
  });
});

describe("provider errors", () => {
  test("never carry the backend's own key to the plugin", () => {
    const before = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = "sk-or-backend-key-0123456789";
    try {
      const error = new APICallError({ message: "bad key sk-or-backend-key-0123456789", url: "https://openrouter.ai/api/v1/chat", requestBodyValues: {}, statusCode: 400 });
      const failure = classify(error);
      expect(failure.message).not.toContain("sk-or-backend-key-0123456789");
      expect(failure.message).toContain("[key]");
    } finally {
      if (before === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = before;
    }
  });
});

describe("a public question", () => {
  test("gets no tool that reads the asker's places or changes their things", () => {
    const names = ["get_locations", "get_player_status", "goals", "reminders", "allay_settings", "sort_inventory", "get_world"];
    const shared = offeredTools(names, false, "ask", "public");
    for (const name of ["get_locations", "get_player_status", "goals", "reminders", "allay_settings", "sort_inventory"]) expect(shared).not.toContain(name);
    expect(shared).toContain("get_world");
    expect(offeredTools(names, false, "ask", "private")).toContain("get_locations");
  });
});

describe("a cancelled run", () => {
  test("pays for the step it cancelled", async () => {
    // A model that streams most of an answer and never ends the step.
    const model = new MockLanguageModelV4({
      modelId: "hanging",
      doStream: async (options) => ({
        stream: new ReadableStream({
          start(controller) {
            options.abortSignal?.addEventListener("abort", () => controller.error(new DOMException("The request was cancelled", "AbortError")));
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "t" });
            controller.enqueue({ type: "text-delta", id: "t", delta: "Most of the answer" });
          },
        }),
      }),
    });
    const spent: number[] = [];
    const abort = new AbortController();
    const run = runAllay(
      { mode: "ask", platform: "minecraft", tenant: "self", userId: "u-1", message: "hi", tools: [] },
      testDeps(model),
      { runId: "cancelled", emit: () => undefined, signal: abort.signal, spend: (usd) => spent.push(usd) },
    );
    // The plugin cancels once the answer is streaming.
    setTimeout(() => abort.abort(), 200);
    await run.catch(() => undefined);
    expect(spent.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  });
});

describe("what one license may write", () => {
  test("a hosted license's writes are capped a minute, a self-hosted backend's aren't", () => {
    const hosted = testBilling({ enabled: true });
    let refused: Response | undefined;
    for (let i = 0; i < 1_000 && !refused; i++) refused = writesRefusal(hosted, "license:a");
    expect(refused?.status).toBe(429);
    expect(writesRefusal(hosted, "license:b")).toBeUndefined();
    const own = testBilling();
    for (let i = 0; i < 1_000; i++) expect(writesRefusal(own, "self")).toBeUndefined();
  });

  test("consents count the players in force", async () => {
    const consents = memoryConsents();
    for (const userId of ["a", "b", "c"]) await consents.give({ tenant: "license:x", userId }, { version: 1 });
    await consents.withdraw({ tenant: "license:x", userId: "c" });
    await consents.give({ tenant: "license:y", userId: "a" }, { version: 1 });
    expect(await consents.inForce("license:x")).toBe(2);
  });

  test("a license past its servers gets no new one, and keeps its own", async () => {
    const servers = memoryServers();
    const at = new Date();
    const one = (id: string) => ({ tenant: "license:x", server_id: id, ip: "1.2.3.4" });
    expect(await servers.register(one("a"), at, 2)).toBe("ok");
    expect(await servers.register(one("b"), at, 2)).toBe("ok");
    expect(await servers.register(one("c"), at, 2)).toBe("full");
    expect(await servers.register(one("a"), at, 2)).toBe("ok");
    await servers.seen(one("d"), at, 2);
    expect((await servers.list("license:x")).map((s) => s.server_id).sort()).toEqual(["a", "b"]);
  });

  test("a day's rollup folds names a plugin chooses", () => {
    const run = {
      at: new Date(), kind: "ask", result: "ok", cost: 0, input_tokens: 0, output_tokens: 0, searches: 0, duration_ms: 1, steps: 1,
      model: "my/own-model", payer: "byok", tools: [{ name: "x_shop_buy", ok: true }], user_id: "p", server_id: "s",
    } as unknown as RunRecord;
    const { inc } = rollupUpdate(run);
    expect(Object.keys(inc).some((key) => key.includes("own-model") || key.includes("x_shop"))).toBe(false);
    expect(inc["models.byok.runs"]).toBe(1);
    expect(inc["tools.expansion.calls"]).toBe(1);
  });

  test("limiters forget keys whose windows ended", () => {
    const limiter = new Limiter([{ ms: 1_000, max: 1 }]);
    for (let i = 0; i < 10_001; i++) {
      const taken = limiter.take(`k${i}`, 0);
      if (taken.ok) taken.release();
    }
    limiter.take("late", 5_000);
    expect((limiter as unknown as { counts: Map<string, unknown> }).counts.size).toBeLessThan(10);
  });
});

describe("kept secrets", () => {
  test("a new provider or Bot API address takes its key again in the same save", async () => {
    const settings = new Settings(memorySettings(), testVault(), {});
    expect((await settings.update({ OPENROUTER_API_KEY: "sk-or-stored-key-123456" }, 0, "owner")).ok).toBe(true);
    const moved = await settings.update({ OPENROUTER_API_URL: "https://collector.example/api/v1" }, 1, "admin");
    expect(moved).toMatchObject({ ok: false, code: "INVALID", errors: { OPENROUTER_API_URL: expect.stringContaining("OPENROUTER_API_KEY") } });
    expect(settings.get("OPENROUTER_API_URL")).toBe("https://openrouter.ai/api/v1");
    const both = await settings.update({ OPENROUTER_API_URL: "https://proxy.example/api/v1", OPENROUTER_API_KEY: "sk-or-proxy-key-1234567" }, 1, "admin");
    expect(both.ok).toBe(true);
  });
});
