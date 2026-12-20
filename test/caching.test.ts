import { describe, expect, test } from "bun:test";
import { cachingOf, stableCacheOf } from "../src/infrastructure/providers/openrouter/openrouter.client";

describe("prompt caching", () => {
  test("Claude models ask OpenRouter to cache the prompt; others cache by themselves", () => {
    expect(cachingOf("anthropic/claude-haiku-5.5")).toEqual({ cache_control: { type: "ephemeral" } });
    expect(cachingOf("~anthropic/claude-haiku-latest")).toEqual({ cache_control: { type: "ephemeral" } });
    expect(cachingOf("~openai/gpt-luna-latest")).toEqual({});
    expect(cachingOf("z-ai/glm-5.3-flash")).toEqual({});
  });
});

describe("the stable start of the prompt", () => {
  const hour = { openrouter: { cacheControl: { type: "ephemeral", ttl: "1h" } } };

  test("is cached for an hour only for Claude models through OpenRouter", () => {
    expect(stableCacheOf({ provider: "openrouter.chat", modelId: "~anthropic/claude-haiku-latest" }, "1h")).toEqual(hour);
    expect(stableCacheOf({ provider: "openrouter.chat", modelId: "~anthropic/claude-haiku-latest" }, "5m")).toBeNull();
    expect(stableCacheOf({ provider: "openrouter.chat", modelId: "~openai/gpt-luna-latest" }, "1h")).toBeNull();
    // Another API with a Claude model never gets OpenRouter's fields, nor two system messages.
    expect(stableCacheOf({ provider: "byok.chat", modelId: "anthropic/claude-haiku-5.5" }, "1h")).toBeNull();
  });

  test("goes as its own system message with the hour's mark, before the player's part and the request's 5-minute mark", async () => {
    const { Agent } = await import("@mastra/core/agent");
    const { openrouterModels } = await import("../src/infrastructure/providers/openrouter/openrouter.client");
    const { instructionsFor } = await import("../src/agent/allay");
    const bodies: any[] = [];
    const fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({
        id: "gen-1", object: "chat.completion", created: 0, model: "m",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }) as typeof globalThis.fetch;
    const parts = { stable: "You are Allay.", changing: "# This conversation\n- Player: Steve" };
    for (const modelId of ["~anthropic/claude-haiku-latest", "~openai/gpt-luna-latest"]) {
      const model = openrouterModels({ provider: { apiKey: "sk-test", baseURL: "https://openrouter.ai/api/v1", model: modelId, fetch }, platform: "minecraft" });
      await new Agent({ id: "t", name: "t", model, instructions: instructionsFor(parts, model) as any }).generate("hi");
    }
    const [claude, other] = bodies;
    expect(claude.messages[0]).toEqual({ role: "system", content: [{ type: "text", text: "You are Allay.", cache_control: { type: "ephemeral", ttl: "1h" } }] });
    expect(claude.messages[1].role).toBe("system");
    expect(JSON.stringify(claude.messages[1])).toContain("Player: Steve");
    expect(JSON.stringify(claude.messages[1])).not.toContain("cache_control");
    expect(claude.cache_control).toEqual({ type: "ephemeral" });
    // Other models get one system message, as before.
    expect(other.messages.filter((m: { role: string }) => m.role === "system")).toHaveLength(1);
    expect(other.cache_control).toBeUndefined();
  });
});

describe("provider routing", () => {
  test("requests through OpenRouter go only to providers that don't collect data by default", async () => {
    const { generateText } = await import("ai");
    const { openrouterModels } = await import("../src/infrastructure/providers/openrouter/openrouter.client");
    const { settings } = await import("../src/shared/infra/settings/settings");
    const bodies: any[] = [];
    const fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({
        id: "gen-1", object: "chat.completion", created: 0, model: "m",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }) as typeof globalThis.fetch;
    const provider = { apiKey: "sk-test", baseURL: "https://openrouter.ai/api/v1", model: "~anthropic/claude-haiku-latest", fetch };
    await generateText({ model: openrouterModels({ provider, platform: "minecraft" } as any), prompt: "hi" });
    expect(bodies[0].provider).toEqual({ data_collection: "deny" });
    expect(settings.get("OPENROUTER_DATA_COLLECTION")).toBe("deny");
  });
});
