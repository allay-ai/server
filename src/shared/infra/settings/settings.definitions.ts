/**
 * Every setting the backend reads besides where MongoDB lives. Each one keeps the name of the
 * environment variable it came from: a variable that is set wins and locks the field in the admin panel.
 * Descriptions match the wiki's “Admin panel and settings” table; the panel shows them next to each field.
 */

export type SettingGroup = "model" | "search" | "limits" | "sessions" | "tracing" | "billing" | "card" | "telegram" | "address" | "access";

export const GROUPS: SettingGroup[] = ["model", "search", "limits", "sessions", "tracing", "billing", "card", "telegram", "address", "access"];

/** Groups that only mean something with billing on; a self-hosted backend hides them. */
export const HOSTED_GROUPS: SettingGroup[] = ["billing", "card", "telegram"];

/** A Polar id, or nothing. */
const UUID = "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})?$";

/** Reads another setting, for a default that follows it. */
export type Getter = (key: string) => unknown;

/** A page of this backend under PUBLIC_URL, with the slash after it: how a copy of allay.chat on its own domain gets its own links. */
const under = (get: Getter, page: string) => `${String(get("PUBLIC_URL")).replace(/\/+$/, "")}/${page}/`;

interface Base {
  /** Where it sits in allay.toml, as dotted keys (since 7.0); `ALLAY__` with the same path upper-cased and `__` for the dots overrides it. */
  path: string;
  group: SettingGroup;
  description: string;
  /** The code reads it once at start. */
  restart?: boolean;
  /** Read from the environment instead of the variable of the same name, for an older form of it. */
  env?: (env: Record<string, string | undefined>) => string | undefined;
  /** Read from the panel's stored values when it has none of its own, for a setting stored under an older name. */
  stored?: (values: Record<string, unknown>) => Value | undefined;
  /** Allowed as a TOML array, kept as its items joined by commas; an empty array is this text. */
  list?: { empty: string };
}

export interface StringSetting extends Base {
  type: "string" | "url";
  default?: string | ((get: Getter) => string | undefined);
  /** Checked by the panel and the backend alike. */
  pattern?: string;
  max?: number;
}

export interface SecretSetting extends Base {
  type: "secret";
}

export interface NumberSetting extends Base {
  type: "int" | "number";
  default: number | ((get: Getter) => number);
  min: number;
  max: number;
}

export interface EnumSetting extends Base {
  type: "enum";
  options: string[];
  default?: string;
}

export interface BoolSetting extends Base {
  type: "bool";
  default: boolean;
}

export type SettingDefinition = StringSetting | SecretSetting | NumberSetting | EnumSetting | BoolSetting;

/** PLAN_STARS=week=1,month=1,year=1 from before 5.7 sets the three prices at once. */
const planStars = (plan: string) => (env: Record<string, string | undefined>) => {
  if (env[`PLAN_${plan.toUpperCase()}_STARS`]) return env[`PLAN_${plan.toUpperCase()}_STARS`];
  const pair = (env.PLAN_STARS || "")
    .split(",")
    .map((p) => p.split("=").map((s) => s.trim()))
    .find(([id]) => id === plan);
  return pair?.[1] || undefined;
};

export const DEFINITIONS = {
  OPENROUTER_API_KEY: { path: "model.api_key", type: "secret", group: "model", description: "OpenRouter key for runs on this backend's own key" },
  OPENROUTER_API_URL: { path: "model.url", type: "url", group: "model", default: "https://openrouter.ai/api/v1", description: "OpenRouter API address" },
  OPENROUTER_API_MODEL: {
    path: "model.name",
    type: "string",
    group: "model",
    default: "~anthropic/claude-haiku-latest",
    max: 200,
    description: "The agent's model; ~anthropic/claude-haiku-latest is the recommended one. It must support tool calling: perplexity/sonar* won't do",
  },
  OPENROUTER_REASONING_EFFORT: {
    path: "model.reasoning",
    type: "enum",
    group: "model",
    options: ["unset", "low", "medium", "high"],
    default: "medium",
    description: "How hard a model that reasons thinks before it answers. unset sends nothing: OpenRouter then leaves it to the model, and Claude models don't reason at all",
  },
  TIER_ADVANCED_MODEL: {
    path: "tiers.advanced.model",
    type: "string",
    group: "model",
    default: "~anthropic/claude-sonnet-latest",
    max: 200,
    description: "The Advanced tier's model, for plans that buy it (since 7.0); Basic is OPENROUTER_API_MODEL. It must support tool calling",
  },
  TIER_ADVANCED_SEARCH_MODEL: {
    path: "tiers.advanced.search_model",
    type: "string",
    group: "model",
    max: 200,
    description: "The Advanced tier's search model without a Perplexity key; empty takes SEARCH_MODEL",
  },
  TIER_ADVANCED_REASONING: {
    path: "tiers.advanced.reasoning",
    type: "enum",
    group: "model",
    options: ["inherit", "unset", "low", "medium", "high"],
    default: "inherit",
    description: "How hard the Advanced tier's model thinks; inherit takes OPENROUTER_REASONING_EFFORT",
  },
  OPENROUTER_PROMPT_CACHE: {
    path: "model.prompt_cache",
    type: "enum",
    group: "model",
    options: ["5m", "1h"],
    default: "1h",
    description: "How long Claude models keep the stable start of the prompt cached: 1h serves questions minutes apart from the cache, at twice the price of a write instead of 1.25×",
  },
  OPENROUTER_DATA_COLLECTION: {
    path: "model.data_collection",
    type: "enum",
    group: "model",
    options: ["deny", "allow"],
    default: "deny",
    description: "deny routes requests only to providers that don't store or train on them (OpenRouter's data_collection); allow lets OpenRouter pick any",
  },
  API_NAME: { path: "model.app_name", type: "string", group: "model", default: "allay", max: 64, description: "The name OpenRouter shows for this backend's requests" },

  PERPLEXITY_API_KEY: { path: "search.perplexity_key", type: "secret", group: "search", description: "Perplexity's Search API for web search on the backend's own key; without it SEARCH_MODEL searches" },
  SEARCH_MODEL: { path: "search.model", type: "string", group: "search", default: "perplexity/sonar", max: 200, description: "Online model for web search without a Perplexity key, and for servers with their own key" },
  SCHEMATICS_REPO: { path: "search.schematics_repo", type: "string", group: "search", default: "allay-ai/schematics", max: 100, description: "The GitHub repository whose index.json the build search reads, as owner/name. Since 6.33" },
  SCHEMATICS_REFRESH_SECONDS: { path: "search.schematics_refresh_seconds", type: "int", group: "search", default: 600, min: 60, max: 86_400, description: "How often the build search looks for a newer catalog, in seconds. Since 6.33" },
  OPENROUTER_API_CTX: { path: "search.context", type: "enum", group: "search", options: ["low", "medium", "high"], default: "medium", description: "Search context size of the online model" },

  TOOL_TIMEOUT_MS: { path: "limits.tool_timeout_ms", type: "int", group: "limits", default: 15_000, min: 1_000, max: 120_000, description: "How long to wait for the plugin's tool result, in milliseconds" },
  MAX_AGENT_STEPS: { path: "limits.agent_steps", type: "int", group: "limits", default: 26, min: 1, max: 50, description: "Model calls per question" },
  MAX_TASK_STEPS: { path: "limits.task_steps", type: "int", group: "limits", default: 32, min: 1, max: 100, description: "Model calls per wake of an automation agent" },
  MAX_ACTIVE_RUNS: { path: "limits.active_runs", type: "int", group: "limits", default: 200, min: 1, max: 10_000, description: "Streaming questions at once" },
  SSE_PING_MS: { path: "limits.sse_ping_ms", type: "int", group: "limits", default: 15_000, min: 1_000, max: 120_000, description: "Ping interval that keeps proxies from closing the stream, in milliseconds" },
  RUN_DETACH_SECONDS: { path: "limits.run_detach_seconds", type: "int", group: "limits", default: 240, min: 10, max: 900, description: "How long a run goes on after its plugin's connection dropped, waiting for it to read on, in seconds" },
  RUN_LINGER_SECONDS: { path: "limits.run_linger_seconds", type: "int", group: "limits", default: 120, min: 10, max: 900, description: "How long a finished run's events stay for a plugin that lost the last of them, in seconds" },
  RUN_JOURNAL_BYTES: { path: "limits.run_journal_bytes", type: "int", group: "limits", default: 4_000_000, min: 100_000, max: 64_000_000, description: "The most of a run's events kept for a plugin to read again, in bytes" },
  MEMORY_MAX: { path: "limits.memories", type: "int", group: "limits", default: 200, min: 10, max: 1_000, description: "Memories a player may keep, places included" },
  DEATHS_MAX: { path: "limits.deaths", type: "int", group: "limits", default: 100, min: 1, max: 1_000, description: "Deaths kept per player, newest first" },
  CHAT_LINES_PER_MINUTE: { path: "limits.chat_lines_per_minute", type: "int", group: "limits", default: 1_200, min: 10, max: 100_000, description: "Chat lines a minute one server may hand over for chat_history; past it a batch waits (since 7.0)" },
  CALC_TIMEOUT_MS: { path: "limits.calc_timeout_ms", type: "int", group: "limits", default: 1_000, min: 100, max: 10_000, description: "How long exact_calculations gives one expression, in milliseconds" },

  CHAT_TTL_SECONDS: { path: "sessions.ttl_seconds", type: "int", group: "sessions", default: 30 * 86_400, min: 60, max: 30 * 86_400, description: "How long a chat session lives after the last question, in seconds" },
  PUBLIC_CHAT_TTL_SECONDS: { path: "sessions.public_ttl_seconds", type: "int", group: "sessions", default: 7_200, min: 60, max: 30 * 86_400, description: "How long a server's thread of public questions lives after the last one, in seconds" },
  TASK_CHAT_TTL_SECONDS: { path: "sessions.task_ttl_seconds", type: "int", group: "sessions", default: 7_200, min: 60, max: 30 * 86_400, description: "How long an automation agent's thread lives after its last wake, in seconds" },
  TASK_CHAT_MAX_KEEP_SECONDS: { path: "sessions.task_max_keep_seconds", type: "int", group: "sessions", default: 7 * 86_400, min: 60, max: 30 * 86_400, description: "The longest an agent waiting for items may keep its thread after its last wake, in seconds" },
  CHAT_FOLD_TOKENS: { path: "sessions.fold_tokens", type: "int", group: "sessions", default: 32_000, min: 2_000, max: 1_000_000, description: "A session folds into its summary past this many tokens" },
  CHAT_KEEP_TOKENS: { path: "sessions.keep_tokens", type: "int", group: "sessions", default: 12_000, min: 1_000, max: 1_000_000, description: "About how many tokens of the newest exchanges stay verbatim after a fold" },
  CHAT_MAX_TOKENS: { path: "sessions.max_tokens", type: "int", group: "sessions", default: 42_000, min: 2_000, max: 1_000_000, description: "Past this many tokens, a session folds before the answer" },

  TRACE_SAMPLE: {
    path: "tracing.sample",
    type: "number",
    group: "tracing",
    default: 1,
    min: 0,
    max: 1,
    restart: true,
    description: "The share of runs traced, 0 turns tracing off; every run by default",
  },
  TRACE_DAYS: { path: "tracing.days", type: "int", group: "tracing", default: 30, min: 1, max: 365, restart: true, description: "How long traces stay, in days" },

  PLAN_WEEK_STARS: { path: "plans.week.stars.price", type: "int", group: "billing", default: 150, min: 1, max: 10_000, env: planStars("week"), description: "Price of a week in Stars" },
  PLAN_WEEK_BUDGET: { path: "plans.week.budget", type: "number", group: "billing", default: 0.75, min: 0, max: 1_000, description: "What a week's runs may cost, in US dollars" },
  PLAN_MONTH_STARS: { path: "plans.month.stars.price", type: "int", group: "billing", default: 500, min: 1, max: 10_000, env: planStars("month"), description: "Price of a month in Stars, a subscription that renews every 30 days" },
  PLAN_MONTH_BUDGET: { path: "plans.month.budget", type: "number", group: "billing", default: 3, min: 0, max: 1_000, description: "What a month's runs may cost, in US dollars" },
  PLAN_YEAR_STARS: { path: "plans.year.stars.price", type: "int", group: "billing", default: 5_000, min: 1, max: 10_000, env: planStars("year"), description: "Price of a year in Stars, about ten months; 10 000 is Telegram's cap" },
  PLAN_YEAR_TOTAL: { path: "plans.year.budget", type: "number", group: "billing", default: 36, min: 0, max: 10_000, description: "What a year's runs may cost in all, in US dollars, open from the first day (since 7.0)" },
  PLAN_YEAR_BUDGET: { path: "plans.year.cap", type: "number", group: "billing", default: 6, min: 0, max: 1_000, description: "What a year's runs may cost per 30 days from the purchase, in US dollars" },
  SOLO_PLANS: {
    path: "billing.solo",
    type: "bool",
    group: "billing",
    default: false,
    description: "Sell Solo plans, for one player in their own game, and make new licenses from a player's game Solo",
  },
  PLAN_MONTH_EUR: {
    path: "plans.month.polar.price",
    type: "number",
    group: "billing",
    default: 7,
    min: 0,
    max: 1_000,
    description: "Price of a month by card in euros, VAT included, renewing every month; 0 doesn't sell it by card",
  },
  PLAN_YEAR_EUR: { path: "plans.year.polar.price", type: "number", group: "billing", default: 70, min: 0, max: 10_000, description: "Price of a year by card in euros, VAT included; 0 doesn't sell it by card" },
  PLAN_SOLO_MONTH_EUR: {
    path: "plans.solo_month.polar.price",
    type: "number",
    group: "billing",
    default: 3,
    min: 0,
    max: 1_000,
    description: "Price of a Solo month by card in euros, VAT included, renewing every month; 0 doesn't sell it by card",
  },
  PLAN_SOLO_YEAR_EUR: { path: "plans.solo_year.polar.price", type: "number", group: "billing", default: 25, min: 0, max: 10_000, description: "Price of a Solo year by card in euros, VAT included; 0 doesn't sell it by card" },
  PLAN_SOLO_WEEK_STARS: { path: "plans.solo_week.stars.price", type: "int", group: "billing", default: 50, min: 1, max: 10_000, description: "Price of a Solo week in Stars" },
  PLAN_SOLO_WEEK_BUDGET: { path: "plans.solo_week.budget", type: "number", group: "billing", default: 0.25, min: 0, max: 1_000, description: "What a Solo week's runs may cost, in US dollars" },
  PLAN_SOLO_MONTH_STARS: { path: "plans.solo_month.stars.price", type: "int", group: "billing", default: 150, min: 1, max: 10_000, description: "Price of a Solo month in Stars, a subscription that renews every 30 days" },
  PLAN_SOLO_MONTH_BUDGET: { path: "plans.solo_month.budget", type: "number", group: "billing", default: 1, min: 0, max: 1_000, description: "What a Solo month's runs may cost, in US dollars" },
  PLAN_SOLO_YEAR_STARS: { path: "plans.solo_year.stars.price", type: "int", group: "billing", default: 1_500, min: 1, max: 10_000, description: "Price of a Solo year in Stars, about ten months" },
  PLAN_SOLO_YEAR_TOTAL: { path: "plans.solo_year.budget", type: "number", group: "billing", default: 12, min: 0, max: 10_000, description: "What a Solo year's runs may cost in all, in US dollars, open from the first day (since 7.0)" },
  PLAN_SOLO_YEAR_BUDGET: { path: "plans.solo_year.cap", type: "number", group: "billing", default: 2, min: 0, max: 1_000, description: "What a Solo year's runs may cost per 30 days from the purchase, in US dollars" },
  // The Advanced tier's plans (since 7.0, decision-9): the same periods on a stronger model, about as many questions.
  PLAN_ADVANCED_MONTH_STARS: { path: "plans.advanced_month.stars.price", type: "int", group: "billing", default: 1_200, min: 1, max: 10_000, description: "Price of an Advanced month in Stars, a subscription that renews every 30 days" },
  PLAN_ADVANCED_MONTH_BUDGET: { path: "plans.advanced_month.budget", type: "number", group: "billing", default: 8, min: 0, max: 1_000, description: "What an Advanced month's runs may cost, in US dollars" },
  PLAN_ADVANCED_MONTH_EUR: { path: "plans.advanced_month.polar.price", type: "number", group: "billing", default: 19, min: 0, max: 1_000, description: "Price of an Advanced month by card in euros, VAT included, renewing every month; 0 doesn't sell it by card" },
  PLAN_ADVANCED_YEAR_STARS: { path: "plans.advanced_year.stars.price", type: "int", group: "billing", default: 10_000, min: 1, max: 10_000, description: "Price of an Advanced year in Stars; 10 000 is Telegram's cap" },
  PLAN_ADVANCED_YEAR_TOTAL: { path: "plans.advanced_year.budget", type: "number", group: "billing", default: 96, min: 0, max: 10_000, description: "What an Advanced year's runs may cost in all, in US dollars, open from the first day" },
  PLAN_ADVANCED_YEAR_BUDGET: { path: "plans.advanced_year.cap", type: "number", group: "billing", default: 16, min: 0, max: 1_000, description: "What an Advanced year's runs may cost per 30 days from the purchase, in US dollars" },
  PLAN_ADVANCED_YEAR_EUR: { path: "plans.advanced_year.polar.price", type: "number", group: "billing", default: 190, min: 0, max: 10_000, description: "Price of an Advanced year by card in euros, VAT included; 0 doesn't sell it by card" },
  PLAN_SOLO_ADVANCED_MONTH_STARS: { path: "plans.solo_advanced_month.stars.price", type: "int", group: "billing", default: 400, min: 1, max: 10_000, description: "Price of a Solo Advanced month in Stars, a subscription that renews every 30 days" },
  PLAN_SOLO_ADVANCED_MONTH_BUDGET: { path: "plans.solo_advanced_month.budget", type: "number", group: "billing", default: 2.7, min: 0, max: 1_000, description: "What a Solo Advanced month's runs may cost, in US dollars" },
  PLAN_SOLO_ADVANCED_MONTH_EUR: { path: "plans.solo_advanced_month.polar.price", type: "number", group: "billing", default: 7, min: 0, max: 1_000, description: "Price of a Solo Advanced month by card in euros, VAT included, renewing every month; 0 doesn't sell it by card" },
  PLAN_SOLO_ADVANCED_YEAR_STARS: { path: "plans.solo_advanced_year.stars.price", type: "int", group: "billing", default: 4_000, min: 1, max: 10_000, description: "Price of a Solo Advanced year in Stars" },
  PLAN_SOLO_ADVANCED_YEAR_TOTAL: { path: "plans.solo_advanced_year.budget", type: "number", group: "billing", default: 32, min: 0, max: 10_000, description: "What a Solo Advanced year's runs may cost in all, in US dollars, open from the first day" },
  PLAN_SOLO_ADVANCED_YEAR_BUDGET: { path: "plans.solo_advanced_year.cap", type: "number", group: "billing", default: 5.4, min: 0, max: 1_000, description: "What a Solo Advanced year's runs may cost per 30 days from the purchase, in US dollars" },
  PLAN_SOLO_ADVANCED_YEAR_EUR: { path: "plans.solo_advanced_year.polar.price", type: "number", group: "billing", default: 65, min: 0, max: 10_000, description: "Price of a Solo Advanced year by card in euros, VAT included; 0 doesn't sell it by card" },
  SOLO_RELEASE_DAYS: {
    path: "billing.solo_release_days",
    type: "int",
    group: "billing",
    default: 30,
    min: 0,
    max: 365,
    description: "How often a Solo license's payer may hand it to another player in the bot or on the pay page, in days; 0 any time. The panel may always",
  },
  PLAN_INFINITY_BUDGET: {
    path: "billing.infinity_budget",
    type: "number",
    group: "billing",
    default: 1_000,
    min: 0,
    max: 100_000,
    description: "What Infinity's 366 days may cost in all, in US dollars. Never sold: an owner grants it in the panel",
  },
  BYOK_PER_MINUTE: { path: "billing.byok_per_minute", type: "int", group: "billing", default: 20, min: 1, max: 10_000, description: "Questions a minute from a server with its own key" },
  BYOK_PER_DAY: { path: "billing.byok_per_day", type: "int", group: "billing", default: 2_000, min: 1, max: 1_000_000, description: "Questions a day from a server with its own key" },
  BYOK_CONCURRENT: { path: "billing.byok_concurrent", type: "int", group: "billing", default: 4, min: 1, max: 100, description: "Questions at once from a server with its own key" },
  BYOK_ACTIVE_RUNS: {
    path: "billing.byok_active_runs",
    type: "int",
    group: "billing",
    default: 100,
    min: 1,
    max: 10_000,
    description: "Questions at once from all servers with their own key together, so free servers can't take every slot from paying ones",
  },
  PLAYER_WRITES_PER_MINUTE: {
    path: "billing.player_writes_per_minute",
    type: "int",
    group: "billing",
    default: 600,
    min: 10,
    max: 100_000,
    description: "Writes a minute from one license to its players' data, its servers, and export links; erasures don't count",
  },
  // Questions from a server on a license's money (TASK-16): a rate past which it's refused, places in work, and a line.
  HOSTED_PER_MINUTE: {
    path: "billing.per_minute",
    type: "int",
    group: "billing",
    default: 1_000,
    min: 1,
    max: 1_000_000,
    description: "Questions a minute from one server on a license's money; past it a question is refused with a time to ask again (since 7.0)",
  },
  HOSTED_CONCURRENT: {
    path: "billing.concurrent",
    type: "int",
    group: "billing",
    default: 20,
    min: 1,
    max: 1_000,
    description: "Questions in work at once from one server on a license's money; the rest wait in line. A network's servers each get this many (since 7.0)",
  },
  HOSTED_CONCURRENT_LICENSE: {
    path: "billing.concurrent_license",
    type: "int",
    group: "billing",
    default: 60,
    min: 1,
    max: 10_000,
    description: "Questions in work at once from all the servers of one license together, a network's included; the rest wait in line (since 7.0)",
  },
  HOSTED_QUEUE: {
    path: "billing.queue",
    type: "int",
    group: "billing",
    default: 200,
    min: 0,
    max: 10_000,
    description: "Questions that may wait in line for a place on one server; one more is refused. 0 waits for nothing (since 7.0)",
  },
  HOSTED_QUEUE_SECONDS: {
    path: "billing.queue_seconds",
    type: "int",
    group: "billing",
    default: 120,
    min: 5,
    max: 900,
    description: "How long a question waits in line for a place before it's refused, in seconds (since 7.0)",
  },
  // Limits a license's page may set for it alone (TASK-16); before 7.0 they were fixed in the code.
  TRANSFERS_PER_HOUR: { path: "billing.transfers_per_hour", type: "int", group: "billing", default: 5, min: 1, max: 1_000, description: "Tries an hour to move a card subscription onto a license, per license and per address (since 7.0)" },
  CHECKOUTS_PER_HOUR: { path: "billing.checkouts_per_hour", type: "int", group: "billing", default: 20, min: 1, max: 1_000, description: "Card checkouts and Stars invoice links an hour per license, together (since 7.0)" },
  PROMOS_PER_HOUR: { path: "billing.promos_per_hour", type: "int", group: "billing", default: 20, min: 1, max: 1_000, description: "Promo codes tried an hour, per license, address, and Telegram account (since 7.0)" },
  PANEL_LINKS_PER_HOUR: { path: "billing.panel_links_per_hour", type: "int", group: "billing", default: 30, min: 1, max: 1_000, description: "Links into the server panel an hour per license, from /allay panel and the bot (since 7.0)" },
  HANDOVERS_PER_DAY: { path: "billing.handovers_per_day", type: "int", group: "billing", default: 3, min: 1, max: 100, description: "Requests a day per license to hand a server over in the bot (since 7.0)" },
  PAYMENT_PROVIDERS: {
    path: "payments.providers",
    type: "string",
    group: "billing",
    pattern: "^\\s*(none|[a-z0-9_-]+(\\s*,\\s*[a-z0-9_-]+)*)?\\s*$",
    max: 200,
    list: { empty: "none" },
    restart: true,
    description: "Which ways of paying sell plans, comma-separated: stars, polar; none sells nothing. Empty: each one whose keys are set, as before 7.0",
  },
  PAY_URL: {
    path: "payments.pay_url",
    type: "string",
    group: "billing",
    default: (get: Getter) => under(get, "pay"),
    pattern: "^https://[^\\s?#]+/$",
    max: 200,
    description: "The pay link that /allay link of a plugin before 7.0 and the bot open, with the claim code after it. It leads into the server panel (since 7.0). PUBLIC_URL/pay/ when empty, which the backend answers itself",
  },
  PAY_ON_SITE: {
    path: "payments.on_site",
    type: "bool",
    group: "billing",
    default: true,
    description: "/allay link opens the site's pay page at PAY_URL; off, it opens the bot, as before 7.0",
  },
  MAX_PLAYERS_PER_LICENSE: { path: "billing.players_per_license", type: "int", group: "billing", default: 5_000, min: 1, max: 1_000_000, description: "Players with an agreement in force on one license; a new one past it is refused" },
  MAX_SERVERS_PER_LICENSE: { path: "billing.servers_per_license", type: "int", group: "billing", default: 10, min: 1, max: 10_000, description: "Servers one license may have seen in 30 days; a new one past it is refused" },
  LICENSES_PER_ADDRESS_DAY: {
    path: "billing.licenses_per_address_day",
    type: "int",
    group: "billing",
    default: 5,
    min: 1,
    max: 10_000,
    description: "New licenses one address may make in 24 hours (an IPv6 /64 counts as one); 500 an hour from everyone stays the ceiling (since 7.0)",
  },
  STAR_USD: { path: "payments.stars.usd", type: "number", group: "billing", default: 0.013, min: 0, max: 1, description: "What a Star brings in US dollars, for the revenue estimates and what a top-up in Stars buys" },
  // Top-ups (since 7.0, TASK-10.6, decision-10): a one-off budget on top of a paid plan, sold near cost.
  TOPUP_MARKUP: {
    path: "topups.markup",
    type: "number",
    group: "billing",
    default: 1.15,
    min: 1,
    max: 5,
    description: "What stays with us of a top-up, as a multiple of the budget it buys: 1.15 keeps 15 % over its cost (since 7.0)",
  },
  TOPUP_CARD_PRESETS: {
    path: "topups.card_presets",
    type: "string",
    group: "billing",
    default: "7.5, 14, 27, 66.5",
    pattern: "^\\s*(none|\\d+(\\.\\d{1,2})?\\s*(,\\s*\\d+(\\.\\d{1,2})?\\s*)*)?$",
    max: 200,
    list: { empty: "none" },
    description: "Top-ups offered by card, in euros with VAT, comma-separated; none offers none, and amounts outside TOPUP_MIN_EUR–TOPUP_MAX_EUR are left out (since 7.0)",
  },
  TOPUP_STARS_PRESETS: {
    path: "topups.stars_presets",
    type: "string",
    group: "billing",
    default: "250, 500, 1000, 2500",
    pattern: "^\\s*(none|\\d+\\s*(,\\s*\\d+\\s*)*)?$",
    max: 200,
    list: { empty: "none" },
    description: "Top-ups offered in Stars, comma-separated; none offers none, and amounts outside TOPUP_MIN_STARS–TOPUP_MAX_STARS are left out (since 7.0)",
  },
  TOPUP_MIN_EUR: { path: "topups.min_eur", type: "number", group: "billing", default: 5, min: 1, max: 10_000, description: "The smallest top-up by card, in euros with VAT (since 7.0)" },
  TOPUP_MAX_EUR: { path: "topups.max_eur", type: "number", group: "billing", default: 100, min: 1, max: 10_000, description: "The largest top-up by card, in euros with VAT (since 7.0)" },
  TOPUP_MIN_STARS: { path: "topups.min_stars", type: "int", group: "billing", default: 250, min: 1, max: 10_000, description: "The smallest top-up in Stars (since 7.0)" },
  TOPUP_MAX_STARS: { path: "topups.max_stars", type: "int", group: "billing", default: 10_000, min: 1, max: 10_000, description: "The largest top-up in Stars; 10 000 is Telegram's cap for one invoice (since 7.0)" },
  TOPUP_LIMIT_30_DAYS: {
    path: "topups.limit_30_days",
    type: "number",
    group: "billing",
    default: 200,
    min: 0,
    max: 100_000,
    description: "The most budget top-ups may add to one license in 30 days, in US dollars, by card and Stars together; 0 sells none (since 7.0)",
  },

  TRIAL_BUDGET: {
    path: "trial.budget",
    type: "number",
    group: "billing",
    default: 0.1,
    min: 0,
    max: 10,
    description: "A new license's trial budget for its first questions on our models, in US dollars; 0 turns trials off",
  },
  TRIAL_DAYS: { path: "trial.days", type: "int", group: "billing", default: 7, min: 1, max: 90, description: "How long a trial budget lasts, in days" },
  TRIAL_WINDOW_DAY: {
    path: "trial.window_day",
    type: "number",
    group: "billing",
    default: 3,
    min: 0,
    max: 10_000,
    description: "All trials together in the last 24 hours: what they spent plus what active ones still hold, in US dollars",
  },
  TRIAL_WINDOW_WEEK: { path: "trial.window_week", type: "number", group: "billing", default: 12, min: 0, max: 10_000, description: "All trials together in the last 7 days, in US dollars" },
  TRIAL_WINDOW_MONTH: { path: "trial.window_month", type: "number", group: "billing", default: 30, min: 0, max: 100_000, description: "All trials together in the last 30 days, in US dollars" },
  TRIAL_CONCURRENT: { path: "trial.concurrent", type: "int", group: "billing", default: 5, min: 1, max: 1_000, description: "Trial answers at once from every license together" },
  TRIAL_MATCH_SCORE: {
    path: "trial.match_score",
    type: "int",
    group: "billing",
    default: 50,
    min: 1,
    max: 1_000,
    description: "A new license that scores this much against a kept fingerprint is the same server and shares its trial",
  },
  TRIAL_SIMILAR_HIGH: { path: "trial.similar_high", type: "number", group: "billing", default: 0.8, min: 0, max: 1, description: "Trigram similarity of a name or MOTD that earns full points" },
  TRIAL_SIMILAR_LOW: { path: "trial.similar_low", type: "number", group: "billing", default: 0.65, min: 0, max: 1, description: "Trigram similarity of a name or MOTD that earns partial points" },
  TRIAL_NAME_POINTS: { path: "trial.name_points", type: "int", group: "billing", default: 60, min: 0, max: 1_000, description: "Points for a name at TRIAL_SIMILAR_HIGH or above" },
  TRIAL_NAME_PARTIAL_POINTS: { path: "trial.name_partial_points", type: "int", group: "billing", default: 35, min: 0, max: 1_000, description: "Points for a name between TRIAL_SIMILAR_LOW and TRIAL_SIMILAR_HIGH" },
  TRIAL_MOTD_POINTS: { path: "trial.motd_points", type: "int", group: "billing", default: 45, min: 0, max: 1_000, description: "Points for a MOTD at TRIAL_SIMILAR_HIGH or above" },
  TRIAL_MOTD_PARTIAL_POINTS: { path: "trial.motd_partial_points", type: "int", group: "billing", default: 25, min: 0, max: 1_000, description: "Points for a MOTD between TRIAL_SIMILAR_LOW and TRIAL_SIMILAR_HIGH" },
  TRIAL_PLAYERS_POINTS: {
    path: "trial.players_points",
    type: "int",
    group: "billing",
    default: 15,
    min: 0,
    max: 1_000,
    description: "Points for the same unusual max-players, only when the name or the MOTD already scored",
  },
  TRIAL_MIN_LENGTH: { path: "trial.min_length", type: "int", group: "billing", default: 4, min: 1, max: 64, description: "A normalised name or MOTD shorter than this isn't compared" },
  TRIAL_COMMON_WORDS: {
    path: "trial.common_words",
    list: { empty: "" },
    type: "string",
    group: "billing",
    default: "server, smp, survival, minecraft, mc, craft, network, сервер, выживание",
    max: 2_000,
    description: "Comma-separated words left out of names and MOTDs before they're compared",
  },
  TRIAL_DEFAULT_MOTDS: {
    path: "trial.default_motds",
    list: { empty: "" },
    type: "string",
    group: "billing",
    default: "A Minecraft Server, * - New World",
    max: 2_000,
    description: "Comma-separated MOTDs that score nothing, * for any text; add hosting providers' stock MOTDs here",
  },
  TRIAL_DEFAULT_MAX_PLAYERS: { path: "trial.default_max_players", type: "int", group: "billing", default: 20, min: 0, max: 100_000, description: "A dedicated server's stock max-players, which scores nothing" },
  TRIAL_LAN_MAX_PLAYERS: { path: "trial.lan_max_players", type: "int", group: "billing", default: 8, min: 0, max: 100_000, description: "A LAN world's stock max-players, which scores nothing" },

  POLAR_ACCESS_TOKEN: {
    path: "payments.polar.access_token",
    type: "secret",
    group: "card",
    description: "Polar's organization access token (checkouts:write, subscriptions:write, refunds:write, orders:read); without it nothing is sold by card. Since 7.0",
  },
  POLAR_WEBHOOK_SECRET: { path: "payments.polar.webhook_secret", type: "secret", group: "card", description: "The secret (whsec_…) of Polar's webhook endpoint at API_URL/api/polar/webhook; without it the webhook answers 404" },
  POLAR_MODE: {
    path: "payments.polar.mode",
    type: "enum",
    group: "card",
    options: ["live", "sandbox"],
    default: "live",
    env: (env) => env.POLAR_MODE || (env.POLAR_SANDBOX ? (["1", "true", "yes", "on"].includes(env.POLAR_SANDBOX.trim().toLowerCase()) ? "sandbox" : "live") : undefined),
    stored: (values) => (typeof values.POLAR_SANDBOX === "boolean" ? (values.POLAR_SANDBOX ? "sandbox" : "live") : undefined),
    description: "live takes real money; sandbox talks to Polar's sandbox (sandbox-api.polar.sh). Replaces POLAR_SANDBOX (since 7.0)",
  },
  POLAR_ORGANIZATION: {
    path: "payments.polar.organization",
    type: "string",
    group: "card",
    pattern: "^[a-z0-9-]*$",
    max: 100,
    description: "The Polar organization's slug, for the customer portal at polar.sh/<slug>/portal where a payer cancels",
  },
  POLAR_PRODUCT_MONTH: { path: "plans.month.polar.product", type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a month, a subscription every month at PLAN_MONTH_EUR" },
  POLAR_PRODUCT_YEAR: { path: "plans.year.polar.product", type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a year, a subscription every year at PLAN_YEAR_EUR" },
  POLAR_PRODUCT_SOLO_MONTH: { path: "plans.solo_month.polar.product", type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a Solo month at PLAN_SOLO_MONTH_EUR" },
  POLAR_PRODUCT_SOLO_YEAR: { path: "plans.solo_year.polar.product", type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a Solo year at PLAN_SOLO_YEAR_EUR" },
  POLAR_PRODUCT_ADVANCED_MONTH: { path: "plans.advanced_month.polar.product", type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for an Advanced month; empty: the backend makes one at PLAN_ADVANCED_MONTH_EUR" },
  POLAR_PRODUCT_ADVANCED_YEAR: { path: "plans.advanced_year.polar.product", type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for an Advanced year; empty: the backend makes one at PLAN_ADVANCED_YEAR_EUR" },
  POLAR_PRODUCT_SOLO_ADVANCED_MONTH: { path: "plans.solo_advanced_month.polar.product", type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a Solo Advanced month; empty: the backend makes one" },
  POLAR_PRODUCT_SOLO_ADVANCED_YEAR: { path: "plans.solo_advanced_year.polar.product", type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a Solo Advanced year; empty: the backend makes one" },

  TELEGRAM_BOT_TOKEN: { path: "payments.stars.bot_token", type: "secret", group: "telegram", description: "The payment bot's token; without it there are no payment links" },
  TELEGRAM_ADMIN_IDS: {
    path: "payments.stars.admin_ids",
    list: { empty: "" },
    type: "string",
    group: "telegram",
    pattern: "^\\s*(\\d+\\s*(,\\s*\\d+\\s*)*)?$",
    max: 500,
    description: "Telegram user ids, comma-separated, that may /refund <charge id> in the bot",
  },
  TELEGRAM_WEBHOOK_SECRET: { path: "payments.stars.webhook_secret", type: "secret", group: "telegram", description: "The webhook's secret token; derived from the bot token when empty" },
  SUPPORT_CONTACT: { path: "payments.stars.support", type: "string", group: "telegram", max: 200, description: "Who to contact when the bot can't move a server's Stars by itself, like @name or an email; the bot shows it then" },
  HANDOVER_DAYS: {
    path: "payments.stars.handover_days",
    type: "int",
    group: "telegram",
    default: 3,
    min: 1,
    max: 60,
    description: "Days a server's payer in Stars has to answer another account's request to hand it over in the bot; without an answer it moves (since 7.0)",
  },
  TELEGRAM_POLLING: { path: "payments.stars.polling", type: "bool", group: "telegram", default: false, description: "Take updates by long polling instead of the webhook, for local runs" },
  TELEGRAM_API_URL: { path: "payments.stars.api_url", type: "url", group: "telegram", default: "https://api.telegram.org", description: "A Bot API server of your own" },
  TELEGRAM_TEST_ENV: { path: "payments.stars.test_env", type: "bool", group: "telegram", default: false, description: "Talk to Telegram's test environment" },

  API_URL: { path: "server.api_url", type: "url", group: "address", default: "https://allay.chat", description: "The backend's public address; the Telegram webhook goes to API_URL/api/telegram/webhook" },
  PUBLIC_URL: {
    path: "server.public_url",
    type: "url",
    group: "address",
    default: (get: Getter) => String(get("API_URL")),
    description: "Where people reach this backend in a browser, with any path prefix; the setup link starts with it. API_URL when empty",
  },
  PANEL_URL: {
    path: "server.panel_url",
    type: "string",
    group: "address",
    default: (get: Getter) => under(get, "panel"),
    pattern: "^https://[^\\s?#]+/$",
    max: 200,
    description: "The server panel, PUBLIC_URL/panel/ when empty; /allay panel and the bot's /panel open its enter page with a one-time token after #, and the cabinet's card checkouts return to its license page (since 7.0)",
  },

  PLUGIN_TOKEN: {
    path: "access.plugin_token",
    type: "secret",
    group: "access",
    description: "Self-hosted: the token every plugin sends as Authorization: Bearer (server.token in its config.yml), at least 24 characters. Without it the backend answers no plugin",
  },
  TRUSTED_PROXIES: {
    path: "access.trusted_proxies",
    list: { empty: "" },
    type: "string",
    group: "access",
    pattern: "^[0-9A-Fa-f:.,/\\s]*$",
    max: 1000,
    description: "Addresses and CIDR ranges of the reverse proxies in front of the backend, comma-separated; only their forwarding headers count. Empty trusts nobody",
  },
  CLIENT_IP_HEADER: {
    path: "access.client_ip_header",
    type: "enum",
    group: "access",
    options: ["x-forwarded-for", "x-real-ip", "cf-connecting-ip"],
    default: "x-forwarded-for",
    description: "The header a trusted proxy puts the client's address in",
  },
} satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof DEFINITIONS;

export const KEYS = Object.keys(DEFINITIONS) as SettingKey[];

export const definitionOf = (key: SettingKey): SettingDefinition => DEFINITIONS[key];

/** What `get` returns for a setting of each kind. */
export type ValueOf<K extends SettingKey> = (typeof DEFINITIONS)[K] extends { type: "int" | "number" }
  ? number
  : (typeof DEFINITIONS)[K] extends { type: "bool" }
    ? boolean
    : (typeof DEFINITIONS)[K] extends { default: string | ((get: Getter) => string) }
      ? string
      : (typeof DEFINITIONS)[K] extends { type: "enum"; default: string }
        ? string
        : string | undefined;

export type Value = string | number | boolean;

/**
 * What the backend reads once to start, before MongoDB and the panel exist: the environment's variable of the same name,
 * an `ALLAY__` variable for its path, then allay.toml, then the default. The panel shows none of them.
 */
export interface StartupDefinition {
  path: string;
  type: "string" | "int" | "bool" | "enum" | "secret";
  description: string;
  default?: string | number | boolean;
  options?: string[];
  min?: number;
  max?: number;
}

export const STARTUP = {
  PORT: { path: "server.port", type: "int", default: 3000, min: 1, max: 65_535, description: "The port to listen on" },
  HOST: { path: "server.host", type: "string", default: "0.0.0.0", description: "The address to listen on inside the container" },
  SELFHOSTED: { path: "server.selfhosted", type: "bool", default: false, description: "Billing off: every plugin with PLUGIN_TOKEN runs on this backend's key" },
  MONGODB_URI: { path: "database.uri", type: "string", description: "Where MongoDB lives, like mongodb://allay@mongo:27017/?authSource=admin" },
  MONGODB_DATABASE: { path: "database.name", type: "string", description: "The database's name, like allay" },
  MONGODB_PASSWORD: { path: "database.password", type: "secret", description: "The password for MONGODB_URI's user, when the address holds none (since 7.0)" },
  SECRETS_KEY: { path: "secrets.key", type: "secret", description: "Any string; it seals stored secrets and players' data. Never change it" },
  SECRETS_KEY_FILE: { path: "secrets.key_file", type: "string", default: "/data/secrets.key", description: "Where the key file lives when SECRETS_KEY is unset" },
  ADMIN_USERNAME: { path: "admin.username", type: "string", description: "An owner account defined here; it turns setup off" },
  ADMIN_PASSWORD: { path: "admin.password", type: "secret", description: "That account's password" },
  ADMIN_PASSWORD_HASH: { path: "admin.password_hash", type: "secret", description: "That account's password as an argon2id hash, instead of ADMIN_PASSWORD" },
  LOG_LEVEL: { path: "log.level", type: "enum", options: ["debug", "info", "warn", "error"], default: "info", description: "The least important lines the log keeps (since 7.0)" },
  LOG_FORMAT: { path: "log.format", type: "enum", options: ["text", "json"], default: "text", description: "text, or json with one object a line for Loki and the like (since 7.0)" },
} satisfies Record<string, StartupDefinition>;

export type StartupKey = keyof typeof STARTUP;

/** Variables an older backend read: still honored where they mean something, always with a warning. */
export const DEPRECATED: Array<{ name: string; use?: string }> = [
  { name: "POLAR_SANDBOX", use: "POLAR_MODE=sandbox (payments.polar.mode)" },
  { name: "PLAN_STARS", use: "PLAN_WEEK_STARS, PLAN_MONTH_STARS, PLAN_YEAR_STARS (plans.<plan>.stars.price)" },
  { name: "MAX_MESSAGES" },
  { name: "SYSTEM_MESSAGE" },
];

/** A plan's keys in allay.toml besides the ones a setting holds: a built-in plan takes the first four, a plan of your own all. */
export const PLAN_KEYS = {
  sale: "bool",
  name: "names",
  questions: "int",
  description: "string",
  kind: "kind",
  days: "int",
  budget: "number",
  cap: "number",
  renews: "bool",
  tier: "tier",
} as const;

/** A tier's keys in allay.toml, `[tiers.<id>]` (since 7.0): its models, and its place among the others. */
export const TIER_KEYS = {
  model: "string",
  search_model: "string",
  reasoning: "reasoning",
  name: "names",
  rank: "int",
} as const;

/** Each way of paying's part of a plan, `[plans.<plan>.<provider>]`: a plan is sold by the providers whose part it has. */
export const PLAN_PARTS: Record<string, Record<string, { type: "int" | "number" | "uuid"; min?: number; max?: number; required?: boolean }>> = {
  stars: { price: { type: "int", min: 1, max: 10_000, required: true } },
  polar: { price: { type: "number", min: 0.5, max: 10_000, required: true }, product: { type: "uuid", required: true } },
};
