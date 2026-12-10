import mongoose from "mongoose";
import { openSpan } from "./sealing";

/**
 * A step of a trace as the panel sees it: its shape and numbers only. Mastra's spans also hold the prompt,
 * the player's question, the answer, and every tool's arguments and result; none of that leaves MongoDB.
 */
export interface SpanView {
  span_id: string;
  parent_id: string | null;
  type: string;
  /** The tool's name for tool calls, the step's number for model steps. */
  label: string;
  started_at: string;
  ended_at: string | null;
  model?: string;
  provider?: string;
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  cached_tokens?: number;
  /** Prompt tokens written to the provider's cache: Anthropic's models only, which charge more for them. */
  cache_write_tokens?: number;
  /** From the start of a model call to its first streamed token, on a run and its model calls (Mastra 1.82+). */
  first_token_ms?: number;
  finish_reason?: string;
  /** False when the span recorded an error or a tool reported failure. */
  ok: boolean;
}

export interface TraceSummary {
  trace_id: string;
  run_id: string | null;
  started_at: string;
  ended_at: string | null;
  ok: boolean;
  /** How long the player waited for the first word, when the run streamed one. */
  first_token_ms?: number;
  /** Spans that failed, in a trace read whole; the list knows only its root. */
  errors?: number;
}

/** One step of a run opened for an owner looking into a problem: what was asked, answered, and called, decrypted. */
export interface RevealedSpan {
  span_id: string;
  parent_id: string | null;
  type: string;
  label: string;
  started_at: string;
  input: unknown;
  output: unknown;
  attributes: Record<string, unknown>;
  error: unknown;
}

export interface TraceStore {
  list(options: { before?: Date; limit: number }): Promise<TraceSummary[]>;
  /** The trace of a run, by its trace id or the run's id. */
  get(id: string): Promise<{ trace: TraceSummary; spans: SpanView[] } | null>;
  /** Erasure: deletes the whole traces of these runs, prompts and answers with them. Returns how many spans went. */
  forget(runIds: string[]): Promise<number>;
  /** The run's whole trace, opened; only for an owner, and each call is audited by its caller. Null without one. */
  reveal(runId: string): Promise<RevealedSpan[] | null>;
}

interface RawSpan {
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown> | null;
  traceId: string;
  spanId: string;
  parentSpanId?: string | null;
  spanType: string;
  name?: string;
  entityName?: string;
  runId?: string | null;
  startedAt: Date;
  endedAt?: Date | null;
  /** Mastra 1.80+ keeps it as a field of the span itself; older spans may have it among the attributes. */
  timeToFirstTokenMs?: number | null;
  attributes?: Record<string, unknown> | null;
  error?: unknown;
}

const SPANS = "mastra_ai_spans";

/** Only these fields are ever read from MongoDB; input, output, previews, and the prompt are not among them. */
const PROJECTION = {
  _id: 0,
  traceId: 1,
  spanId: 1,
  parentSpanId: 1,
  spanType: 1,
  entityName: 1,
  runId: 1,
  startedAt: 1,
  endedAt: 1,
  "attributes.model": 1,
  "attributes.provider": 1,
  "attributes.usage.inputTokens": 1,
  "attributes.usage.outputTokens": 1,
  "attributes.usage.outputDetails.reasoning": 1,
  "attributes.usage.inputDetails.cacheRead": 1,
  "attributes.usage.inputDetails.cacheWrite": 1,
  "attributes.timeToFirstTokenMs": 1,
  timeToFirstTokenMs: 1,
  "attributes.finishReason": 1,
  "attributes.stepIndex": 1,
  "attributes.success": 1,
  // Whether there was an error, not what it said.
  "error.id": 1,
  "error.category": 1,
} as const;

const iso = (date?: Date | null) => (date ? new Date(date).toISOString() : null);

const number = (value: unknown) => (typeof value === "number" ? value : undefined);

export const spanView = (span: RawSpan): SpanView => {
  const a = (span.attributes ?? {}) as {
    model?: unknown;
    provider?: unknown;
    usage?: { inputTokens?: unknown; outputTokens?: unknown; outputDetails?: { reasoning?: unknown }; inputDetails?: { cacheRead?: unknown; cacheWrite?: unknown } };
    timeToFirstTokenMs?: unknown;
    finishReason?: unknown;
    stepIndex?: unknown;
    success?: unknown;
  };
  const label =
    span.spanType === "tool_call" || span.spanType === "mcp_tool_call"
      ? String(span.entityName ?? "tool")
      : span.spanType === "model_step"
        ? `step ${number(a.stepIndex) ?? 0}`
        : span.spanType.replace(/_/g, " ");
  return {
    span_id: span.spanId,
    parent_id: span.parentSpanId ?? null,
    type: span.spanType,
    label,
    started_at: iso(span.startedAt)!,
    ended_at: iso(span.endedAt),
    ...(typeof a.model === "string" ? { model: a.model } : {}),
    ...(typeof a.provider === "string" ? { provider: a.provider } : {}),
    ...(number(a.usage?.inputTokens) !== undefined ? { input_tokens: number(a.usage?.inputTokens) } : {}),
    ...(number(a.usage?.outputTokens) !== undefined ? { output_tokens: number(a.usage?.outputTokens) } : {}),
    ...(number(a.usage?.outputDetails?.reasoning) !== undefined ? { reasoning_tokens: number(a.usage?.outputDetails?.reasoning) } : {}),
    ...(number(a.usage?.inputDetails?.cacheRead) !== undefined ? { cached_tokens: number(a.usage?.inputDetails?.cacheRead) } : {}),
    ...(number(a.usage?.inputDetails?.cacheWrite) ? { cache_write_tokens: number(a.usage?.inputDetails?.cacheWrite) } : {}),
    ...((number(span.timeToFirstTokenMs) ?? number(a.timeToFirstTokenMs)) !== undefined ? { first_token_ms: (number(span.timeToFirstTokenMs) ?? number(a.timeToFirstTokenMs))! } : {}),
    ...(typeof a.finishReason === "string" ? { finish_reason: a.finishReason } : {}),
    ok: !span.error && a.success !== false,
  };
};

const summaryOf = (root: RawSpan, spans?: RawSpan[]): TraceSummary => {
  const first = spanView(root).first_token_ms;
  const errors = spans?.filter((s) => !spanView(s).ok).length;
  return {
    trace_id: root.traceId,
    run_id: root.runId ?? null,
    started_at: iso(root.startedAt)!,
    ended_at: iso(root.endedAt),
    ok: spans ? spans.every((s) => !s.error) : !root.error,
    ...(first !== undefined ? { first_token_ms: first } : {}),
    ...(errors !== undefined ? { errors } : {}),
  };
};

const revealed = (span: RawSpan): RevealedSpan => {
  const opened = openSpan(span as unknown as Record<string, unknown>);
  return {
    span_id: span.spanId,
    parent_id: span.parentSpanId ?? null,
    type: span.spanType,
    label: spanView(span).label,
    started_at: iso(span.startedAt)!,
    input: opened.input,
    output: opened.output,
    attributes: opened.attributes,
    error: opened.error,
  };
};

export const mongoTraces: TraceStore = {
  async list({ before, limit }) {
    const collection = mongoose.connection.db!.collection<RawSpan>(SPANS);
    const roots = await collection
      .find({ parentSpanId: null, ...(before ? { startedAt: { $lt: before } } : {}) }, { projection: PROJECTION })
      .sort({ startedAt: -1 })
      .limit(limit)
      .toArray();
    return roots.map((root) => summaryOf(root));
  },
  async get(id) {
    const collection = mongoose.connection.db!.collection<RawSpan>(SPANS);
    const spans = await collection.find({ $or: [{ traceId: id }, { runId: id }] }, { projection: PROJECTION }).sort({ startedAt: 1 }).limit(500).toArray();
    const root = spans.find((s) => !s.parentSpanId);
    if (!root) return null;
    const own = spans.filter((s) => s.traceId === root.traceId);
    return { trace: summaryOf(root, own), spans: own.map(spanView) };
  },
  async forget(runIds) {
    if (!runIds.length) return 0;
    const collection = mongoose.connection.db!.collection<RawSpan>(SPANS);
    let deleted = 0;
    for (let i = 0; i < runIds.length; i += 500) {
      const traceIds = await collection.distinct("traceId", { runId: { $in: runIds.slice(i, i + 500) } });
      if (traceIds.length) deleted += (await collection.deleteMany({ traceId: { $in: traceIds } })).deletedCount;
    }
    return deleted;
  },
  async reveal(runId) {
    const collection = mongoose.connection.db!.collection<RawSpan>(SPANS);
    const root = await collection.findOne({ runId, parentSpanId: null }, { projection: { traceId: 1 } });
    if (!root) return null;
    const spans = await collection.find({ traceId: root.traceId }, { projection: { _id: 0 } }).sort({ startedAt: 1 }).limit(500).toArray();
    return spans.map(revealed);
  },
};

/** For tests: spans as Mastra would store them, read through the same filter. */
export const memoryTraces = (spans: RawSpan[] = []): TraceStore & { spans: RawSpan[] } => ({
  spans,
  async list({ before, limit }) {
    return spans
      .filter((s) => !s.parentSpanId && (!before || s.startedAt < before))
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, limit)
      .map((root) => summaryOf(root));
  },
  async get(id) {
    const own = spans.filter((s) => s.traceId === id || s.runId === id);
    const root = own.find((s) => !s.parentSpanId);
    if (!root) return null;
    const trace = spans.filter((s) => s.traceId === root.traceId).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    return { trace: summaryOf(root, trace), spans: trace.map(spanView) };
  },
  async forget(runIds) {
    const traceIds = new Set(spans.filter((s) => s.runId && runIds.includes(s.runId)).map((s) => s.traceId));
    const before = spans.length;
    spans.splice(0, spans.length, ...spans.filter((s) => !traceIds.has(s.traceId)));
    return before - spans.length;
  },
  async reveal(runId) {
    const root = spans.find((s) => s.runId === runId && !s.parentSpanId);
    if (!root) return null;
    return spans.filter((s) => s.traceId === root.traceId).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime()).map(revealed);
  },
});
