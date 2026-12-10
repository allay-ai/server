import { describe, expect, test } from "bun:test";

describe("trace numbers", () => {
  test("show the wait for the first token, cache writes, and failed spans, and nothing sealed", async () => {
    const { memoryTraces } = await import("../src/infrastructure/observability/traces");
    const { sealSpan } = await import("../src/infrastructure/observability/sealing");
    const at = new Date("2026-12-11T10:00:00Z");
    const span = (spanId: string, parentSpanId: string | null, spanType: string, attributes: Record<string, unknown>, error: unknown = null) =>
      ({ traceId: "t1", spanId, parentSpanId, spanType, runId: "r1", startedAt: at, endedAt: new Date(at.getTime() + 2000), ...sealSpan({ input: "where is my stash?", attributes }), error }) as never;
    const traces = memoryTraces([
      { ...(span("root", null, "agent_run", {}) as object), timeToFirstTokenMs: 840 } as never,
      span("gen", "root", "model_generation", { model: "m", timeToFirstTokenMs: 840, usage: { inputTokens: 13095, inputDetails: { cacheRead: 13056, cacheWrite: 35 } } }),
      span("tool", "gen", "tool_call", { success: false }),
    ]);
    const found = (await traces.get("r1"))!;
    expect(found.trace).toMatchObject({ first_token_ms: 840, errors: 1 });
    expect(found.spans.find((s) => s.span_id === "gen")).toMatchObject({ first_token_ms: 840, cached_tokens: 13056, cache_write_tokens: 35 });
    expect((await traces.list({ limit: 10 }))[0]).toMatchObject({ first_token_ms: 840 });
    expect(JSON.stringify(found)).not.toContain("stash");
  });
});
