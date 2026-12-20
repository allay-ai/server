import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import type { AllayDeps } from "../src/agent/allay";
import { ToolBridge } from "../src/agent/chat.bridge";
import { LiveRuns } from "../src/agent/chat.live";
import { memoryHistory, threadOf } from "../src/infrastructure/history/history";
import { pseudonymsWith } from "../src/infrastructure/privacy/pseudonyms";
import type { Owner } from "../src/shared/types/owner";
import { memoryMemories } from "../src/infrastructure/memory/memory";
import { memoryDeaths } from "../src/infrastructure/playerdata/deaths";
import { memoryStates } from "../src/infrastructure/playerdata/state";
import { memoryWorkStates } from "../src/infrastructure/playerdata/workstate";
import { memoryChatHistory } from "../src/infrastructure/chathistory/chathistory";
import { memoryExports } from "../src/infrastructure/playerdata/exports";
import { type ConsentStore, memoryConsents } from "../src/infrastructure/privacy/consents";
import { memoryBans } from "../src/infrastructure/privacy/bans";
import { memoryPlayers } from "../src/infrastructure/privacy/players";
import { memoryServers } from "../src/infrastructure/servers/servers";
import type { ModelFactory } from "../src/infrastructure/providers/openrouter/openrouter.client";
import { type Billing, newLimits } from "../src/entities/license/lib/billing";
import type { Net } from "../src/entities/license/lib/byok";
import { memoryLicenses } from "../src/infrastructure/billing/licenses";
import { memoryPrints } from "../src/infrastructure/billing/prints";
import { memoryWebhooks } from "../src/infrastructure/billing/webhooks";
import { memoryCommerce } from "../src/infrastructure/billing/commerce";
import { memoryPanelLinks } from "../src/infrastructure/admin/panel-links";
import { trialsWith } from "../src/entities/license/lib/trial/trial";
import { type AdminDeps, type EnvAdmin, LoginLimiter, SetupCodes } from "../src/entities/admin/lib/admin";
import { Settings } from "../src/shared/infra/settings/settings";
import { memoryAccounts } from "../src/infrastructure/admin/accounts";
import { memoryAudit } from "../src/infrastructure/admin/audit";
import { memorySessions } from "../src/infrastructure/admin/sessions";
import { testVault } from "../src/shared/infra/settings/secrets";
import { memorySettings } from "../src/shared/infra/settings/store";

/** The self-hosted backend's PLUGIN_TOKEN in tests; the global settings read it from the environment. */
export const TOKEN = "test-plugin-token-0123456789abcdef";
process.env.PLUGIN_TOKEN = TOKEN;

/** What a self-hosted plugin sends with every request. */
export const AUTH = { Authorization: `Bearer ${TOKEN}` };

/** A player of a tenant, `self` unless a test says otherwise. */
export const owner = (userId: string, tenant = "self"): Owner => ({ tenant, userId });

/** A thread as runs address it, for tests that look inside the store. */
export const thread = (userId: string, options: { tenant?: string; visibility?: string; server?: string; task?: string } = {}) =>
  threadOf(owner(userId, options.tenant), options.visibility, options.server, options.task);

const usage = {
  inputTokens: { total: 12, noCache: 12, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 7, text: 5, reasoning: 2 },
};

export const finish = (reason: "stop" | "tool-calls" = "stop"): LanguageModelV4StreamPart => ({
  type: "finish",
  usage,
  finishReason: { unified: reason, raw: reason },
  providerMetadata: { openrouter: { usage: { cost: 0.0005 } } },
});

export const text = (...deltas: string[]): LanguageModelV4StreamPart[] => [
  { type: "text-start", id: "t" },
  ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t", delta })),
  { type: "text-end", id: "t" },
];

export const reasoning = (delta: string): LanguageModelV4StreamPart[] => [
  { type: "reasoning-start", id: "r" },
  { type: "reasoning-delta", id: "r", delta },
  { type: "reasoning-end", id: "r" },
];

export const toolCall = (toolName: string, input: object, id = `call-${toolName}`): LanguageModelV4StreamPart => ({
  type: "tool-call",
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});

/** A model that plays back one scripted stream per call, and records what it was sent and which tools it was offered. */
export const scripted = (steps: LanguageModelV4StreamPart[][]) => {
  const prompts: unknown[] = [];
  const offered: string[][] = [];
  let index = 0;
  const model = new MockLanguageModelV4({
    modelId: "mock-model",
    doStream: async (options) => {
      prompts.push(options.prompt);
      offered.push((options.tools ?? []).map((tool) => tool.name));
      const parts = steps[Math.min(index++, steps.length - 1)];
      return { stream: convertArrayToReadableStream(parts) };
    },
    // generateText (web search) asks for the whole answer at once.
    doGenerate: async (options) => {
      prompts.push(options.prompt);
      const parts = steps[Math.min(index++, steps.length - 1)];
      const text = parts.flatMap((p) => (p.type === "text-delta" ? [p.delta] : [])).join("");
      return {
        content: [
          { type: "text", text },
          { type: "source", sourceType: "url", id: "s1", url: "https://minecraft.wiki/w/Java_Edition_26.3" },
        ],
        finishReason: { unified: "stop", raw: "stop" },
        usage,
        // What OpenRouter charges for a web search or a summary.
        providerMetadata: { openrouter: { usage: { cost: 0.002 } } },
        warnings: [],
      };
    },
  });
  return { model, prompts, offered };
};

/** A network where every provider accepts every key and every host is public, unless a test says otherwise. */
export const fakeNet = (routes: Record<string, (init?: RequestInit) => Response> = {}): Net & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push(url);
      const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
      return route ? route[1](init) : Response.json({ data: [] });
    },
    resolve: async (host) => (host.endsWith(".internal") ? ["10.0.0.5"] : ["93.184.216.34"]),
  };
};

/** Billing as a self-hosted backend has it, or on with an in-memory store and a bot named allay_test_bot. */
export const testBilling = (options: { enabled?: boolean; net?: Net; now?: () => Date } = {}): Billing => ({
  enabled: options.enabled ?? false,
  licenses: memoryLicenses(),
  net: options.net ?? fakeNet(),
  bot: { username: "allay_test_bot", admins: [42] },
  limits: newLimits(),
  trials: trialsWith("test-trial-key", memoryPrints()),
  webhooks: memoryWebhooks(),
  commerce: memoryCommerce(),
  panel: memoryPanelLinks(),
  now: options.now ?? (() => new Date()),
});

/**
 * Consents where every player agreed unless the test says otherwise: a hosted backend refuses anyone else, and most
 * tests are about something other than the notice. A withdrawal or an erasure still counts.
 */
export const agreedConsents = (): ConsentStore => {
  const real = memoryConsents();
  const gone = new Set<string>();
  const at = (owner: { tenant: string; userId: string }) => `${owner.tenant}\n${owner.userId}`;
  return {
    ...real,
    async get(owner) {
      return (await real.get(owner)) ?? ((await real.record(owner)) || gone.has(at(owner)) ? null : { version: 1, age_confirmed: true, accepted_at: new Date(0).toISOString() });
    },
    async erase(owner) {
      gone.add(at(owner));
      await real.erase(owner);
    },
  };
};

export const testDeps = (
  chat: LanguageModelV4,
  options: { search?: LanguageModelV4; toolTimeoutMs?: number; billing?: Billing; consents?: ConsentStore } = {},
): AllayDeps & { searchCalls: number; lastProvider?: unknown; lastModel?: string } => {
  const deps = {
    searchCalls: 0,
    lastProvider: undefined as unknown,
    lastModel: undefined as string | undefined,
    history: memoryHistory(),
    memories: memoryMemories(),
    deaths: memoryDeaths(),
    states: memoryStates(),
    workstates: memoryWorkStates(),
    chats: memoryChatHistory(),
    exports: memoryExports(),
    consents: options.consents ?? (options.billing?.enabled ? agreedConsents() : memoryConsents()),
    bans: memoryBans(),
    bridge: new ToolBridge(options.toolTimeoutMs ?? 2_000),
    live: new LiveRuns(),
    billing: options.billing ?? testBilling(),
    pseudonyms: pseudonymsWith("test"),
    players: memoryPlayers(),
    servers: memoryServers(),
    models: (({ search, provider, model }) => {
      deps.lastProvider = provider;
      if (search) {
        deps.searchCalls++;
        return options.search ?? chat;
      }
      deps.lastModel = model;
      return chat;
    }) as ModelFactory,
  };
  return deps;
};

export interface SseEvent {
  event: string;
  data: any;
}

/** Reads an SSE response; `onEvent` may answer tool calls while the stream is open. */
export const readSse = async (response: Response, onEvent?: (event: SseEvent) => Promise<void> | void): Promise<SseEvent[]> => {
  const events: SseEvent[] = [];
  const reader = (response.body as ReadableStream<Uint8Array>).pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (block.startsWith(":")) continue;
      const name = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      if (!name || data === undefined) continue;
      const event = { event: name, data: JSON.parse(data) };
      events.push(event);
      await onEvent?.(event);
    }
  }
  return events;
};

/** The admin panel's services in memory, with a clock tests can move. */
export const testAdmin = (options: { selfHosted?: boolean; envAdmin?: EnvAdmin; env?: Record<string, string> } = {}) => {
  let now = Date.parse("2026-10-18T12:00:00Z");
  const clock = () => now;
  const audit = memoryAudit();
  const admin: AdminDeps = {
    accounts: memoryAccounts(),
    sessions: memorySessions(clock),
    audit,
    settings: new Settings(memorySettings(), testVault(), options.env ?? {}),
    setup: new SetupCodes(clock),
    recovery: new SetupCodes(clock),
    envAdmin: options.envAdmin,
    selfHosted: options.selfHosted ?? true,
    limiter: new LoginLimiter(clock),
    panelLimiter: new LoginLimiter(clock),
    now: () => new Date(now),
  };
  return { admin, audit, advance: (ms: number) => (now += ms) };
};

const WORDS = ["iron", "gold", "chest", "stone", "farm", "portal", "villager", "diamond", "beacon", "redstone"];
/** Text of about [tokens] o200k tokens: words and numbers that vary, so the tokenizer can't fold them as it folds "xxxx". */
export const filler = (tokens: number) => Array.from({ length: Math.ceil(tokens / 2) }, (_, k) => `${WORDS[k % WORDS.length]}${k}`).join(" ");
