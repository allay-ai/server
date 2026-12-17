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

interface Base {
  group: SettingGroup;
  description: string;
  /** The code reads it once at start. */
  restart?: boolean;
  /** Read from the environment instead of the variable of the same name, for an older form of it. */
  env?: (env: Record<string, string | undefined>) => string | undefined;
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
  OPENROUTER_API_KEY: { type: "secret", group: "model", description: "OpenRouter key for runs on this backend's own key" },
  OPENROUTER_API_URL: { type: "url", group: "model", default: "https://openrouter.ai/api/v1", description: "OpenRouter API address" },
  OPENROUTER_API_MODEL: {
    type: "string",
    group: "model",
    default: "~anthropic/claude-haiku-latest",
    max: 200,
    description: "The agent's model; ~anthropic/claude-haiku-latest is the recommended one. It must support tool calling: perplexity/sonar* won't do",
  },
  OPENROUTER_REASONING_EFFORT: {
    type: "enum",
    group: "model",
    options: ["unset", "low", "medium", "high"],
    default: "medium",
    description: "How hard a model that reasons thinks before it answers. unset sends nothing: OpenRouter then leaves it to the model, and Claude models don't reason at all",
  },
  OPENROUTER_PROMPT_CACHE: {
    type: "enum",
    group: "model",
    options: ["5m", "1h"],
    default: "1h",
    description: "How long Claude models keep the stable start of the prompt cached: 1h serves questions minutes apart from the cache, at twice the price of a write instead of 1.25×",
  },
  OPENROUTER_DATA_COLLECTION: {
    type: "enum",
    group: "model",
    options: ["deny", "allow"],
    default: "deny",
    description: "deny routes requests only to providers that don't store or train on them (OpenRouter's data_collection); allow lets OpenRouter pick any",
  },
  API_NAME: { type: "string", group: "model", default: "allay", max: 64, description: "The name OpenRouter shows for this backend's requests" },

  PERPLEXITY_API_KEY: { type: "secret", group: "search", description: "Perplexity's Search API for web search on the backend's own key; without it SEARCH_MODEL searches" },
  SEARCH_MODEL: { type: "string", group: "search", default: "perplexity/sonar", max: 200, description: "Online model for web search without a Perplexity key, and for servers with their own key" },
  SCHEMATICS_REPO: { type: "string", group: "search", default: "allay-ai/schematics", max: 100, description: "The GitHub repository whose index.json the build search reads, as owner/name. Since 6.33" },
  SCHEMATICS_REFRESH_SECONDS: { type: "int", group: "search", default: 600, min: 60, max: 86_400, description: "How often the build search looks for a newer catalog, in seconds. Since 6.33" },
  OPENROUTER_API_CTX: { type: "enum", group: "search", options: ["low", "medium", "high"], default: "medium", description: "Search context size of the online model" },

  TOOL_TIMEOUT_MS: { type: "int", group: "limits", default: 15_000, min: 1_000, max: 120_000, description: "How long to wait for the plugin's tool result, in milliseconds" },
  MAX_AGENT_STEPS: { type: "int", group: "limits", default: 26, min: 1, max: 50, description: "Model calls per question" },
  MAX_TASK_STEPS: { type: "int", group: "limits", default: 32, min: 1, max: 100, description: "Model calls per wake of an automation agent" },
  MAX_ACTIVE_RUNS: { type: "int", group: "limits", default: 200, min: 1, max: 10_000, description: "Streaming questions at once" },
  SSE_PING_MS: { type: "int", group: "limits", default: 15_000, min: 1_000, max: 120_000, description: "Ping interval that keeps proxies from closing the stream, in milliseconds" },
  RUN_DETACH_SECONDS: { type: "int", group: "limits", default: 240, min: 10, max: 900, description: "How long a run goes on after its plugin's connection dropped, waiting for it to read on, in seconds" },
  RUN_LINGER_SECONDS: { type: "int", group: "limits", default: 120, min: 10, max: 900, description: "How long a finished run's events stay for a plugin that lost the last of them, in seconds" },
  RUN_JOURNAL_BYTES: { type: "int", group: "limits", default: 4_000_000, min: 100_000, max: 64_000_000, description: "The most of a run's events kept for a plugin to read again, in bytes" },
  MEMORY_MAX: { type: "int", group: "limits", default: 200, min: 10, max: 1_000, description: "Memories a player may keep, places included" },
  DEATHS_MAX: { type: "int", group: "limits", default: 100, min: 1, max: 1_000, description: "Deaths kept per player, newest first" },
  CALC_TIMEOUT_MS: { type: "int", group: "limits", default: 1_000, min: 100, max: 10_000, description: "How long exact_calculations gives one expression, in milliseconds" },

  CHAT_TTL_SECONDS: { type: "int", group: "sessions", default: 30 * 86_400, min: 60, max: 30 * 86_400, description: "How long a chat session lives after the last question, in seconds" },
  PUBLIC_CHAT_TTL_SECONDS: { type: "int", group: "sessions", default: 7_200, min: 60, max: 30 * 86_400, description: "How long a server's thread of public questions lives after the last one, in seconds" },
  TASK_CHAT_TTL_SECONDS: { type: "int", group: "sessions", default: 7_200, min: 60, max: 30 * 86_400, description: "How long an automation agent's thread lives after its last wake, in seconds" },
  TASK_CHAT_MAX_KEEP_SECONDS: { type: "int", group: "sessions", default: 7 * 86_400, min: 60, max: 30 * 86_400, description: "The longest an agent waiting for items may keep its thread after its last wake, in seconds" },
  CHAT_FOLD_TOKENS: { type: "int", group: "sessions", default: 32_000, min: 2_000, max: 1_000_000, description: "A session folds into its summary past this many tokens" },
  CHAT_KEEP_TOKENS: { type: "int", group: "sessions", default: 12_000, min: 1_000, max: 1_000_000, description: "About how many tokens of the newest exchanges stay verbatim after a fold" },
  CHAT_MAX_TOKENS: { type: "int", group: "sessions", default: 42_000, min: 2_000, max: 1_000_000, description: "Past this many tokens, a session folds before the answer" },

  TRACE_SAMPLE: {
    type: "number",
    group: "tracing",
    default: 1,
    min: 0,
    max: 1,
    restart: true,
    description: "The share of runs traced, 0 turns tracing off; every run by default",
  },
  TRACE_DAYS: { type: "int", group: "tracing", default: 30, min: 1, max: 365, restart: true, description: "How long traces stay, in days" },

  PLAN_WEEK_STARS: { type: "int", group: "billing", default: 150, min: 1, max: 10_000, env: planStars("week"), description: "Price of a week in Stars" },
  PLAN_WEEK_BUDGET: { type: "number", group: "billing", default: 0.75, min: 0, max: 1_000, description: "What a week's runs may cost, in US dollars" },
  PLAN_MONTH_STARS: { type: "int", group: "billing", default: 500, min: 1, max: 10_000, env: planStars("month"), description: "Price of a month in Stars, a subscription that renews every 30 days" },
  PLAN_MONTH_BUDGET: { type: "number", group: "billing", default: 3, min: 0, max: 1_000, description: "What a month's runs may cost, in US dollars" },
  PLAN_YEAR_STARS: { type: "int", group: "billing", default: 5_000, min: 1, max: 10_000, env: planStars("year"), description: "Price of a year in Stars, about ten months; 10 000 is Telegram's cap" },
  PLAN_YEAR_TOTAL: { type: "number", group: "billing", default: 36, min: 0, max: 10_000, description: "What a year's runs may cost in all, in US dollars, open from the first day (since 6.37)" },
  PLAN_YEAR_BUDGET: { type: "number", group: "billing", default: 6, min: 0, max: 1_000, description: "What a year's runs may cost per 30 days from the purchase, in US dollars" },
  SOLO_PLANS: {
    type: "bool",
    group: "billing",
    default: false,
    description: "Sell Solo plans, for one player in their own game, and make new licenses from a player's game Solo",
  },
  PLAN_MONTH_EUR: {
    type: "number",
    group: "billing",
    default: 7,
    min: 0,
    max: 1_000,
    description: "Price of a month by card in euros, VAT included, renewing every month; 0 doesn't sell it by card",
  },
  PLAN_YEAR_EUR: { type: "number", group: "billing", default: 70, min: 0, max: 10_000, description: "Price of a year by card in euros, VAT included; 0 doesn't sell it by card" },
  PLAN_SOLO_MONTH_EUR: {
    type: "number",
    group: "billing",
    default: 3,
    min: 0,
    max: 1_000,
    description: "Price of a Solo month by card in euros, VAT included, renewing every month; 0 doesn't sell it by card",
  },
  PLAN_SOLO_YEAR_EUR: { type: "number", group: "billing", default: 25, min: 0, max: 10_000, description: "Price of a Solo year by card in euros, VAT included; 0 doesn't sell it by card" },
  PLAN_SOLO_WEEK_STARS: { type: "int", group: "billing", default: 50, min: 1, max: 10_000, description: "Price of a Solo week in Stars" },
  PLAN_SOLO_WEEK_BUDGET: { type: "number", group: "billing", default: 0.25, min: 0, max: 1_000, description: "What a Solo week's runs may cost, in US dollars" },
  PLAN_SOLO_MONTH_STARS: { type: "int", group: "billing", default: 150, min: 1, max: 10_000, description: "Price of a Solo month in Stars, a subscription that renews every 30 days" },
  PLAN_SOLO_MONTH_BUDGET: { type: "number", group: "billing", default: 1, min: 0, max: 1_000, description: "What a Solo month's runs may cost, in US dollars" },
  PLAN_SOLO_YEAR_STARS: { type: "int", group: "billing", default: 1_500, min: 1, max: 10_000, description: "Price of a Solo year in Stars, about ten months" },
  PLAN_SOLO_YEAR_TOTAL: { type: "number", group: "billing", default: 12, min: 0, max: 10_000, description: "What a Solo year's runs may cost in all, in US dollars, open from the first day (since 6.37)" },
  PLAN_SOLO_YEAR_BUDGET: { type: "number", group: "billing", default: 2, min: 0, max: 1_000, description: "What a Solo year's runs may cost per 30 days from the purchase, in US dollars" },
  SOLO_RELEASE_DAYS: {
    type: "int",
    group: "billing",
    default: 30,
    min: 0,
    max: 365,
    description: "How often a Solo license's payer may hand it to another player in the bot or on the pay page, in days; 0 any time. The panel may always",
  },
  PLAN_INFINITY_BUDGET: {
    type: "number",
    group: "billing",
    default: 1_000,
    min: 0,
    max: 100_000,
    description: "What Infinity's 366 days may cost in all, in US dollars. Never sold: an owner grants it in the panel",
  },
  BYOK_PER_MINUTE: { type: "int", group: "billing", default: 20, min: 1, max: 10_000, description: "Questions a minute from a server with its own key" },
  BYOK_PER_DAY: { type: "int", group: "billing", default: 2_000, min: 1, max: 1_000_000, description: "Questions a day from a server with its own key" },
  BYOK_CONCURRENT: { type: "int", group: "billing", default: 4, min: 1, max: 100, description: "Questions at once from a server with its own key" },
  BYOK_ACTIVE_RUNS: {
    type: "int",
    group: "billing",
    default: 100,
    min: 1,
    max: 10_000,
    description: "Questions at once from all servers with their own key together, so free servers can't take every slot from paying ones",
  },
  PLAYER_WRITES_PER_MINUTE: {
    type: "int",
    group: "billing",
    default: 600,
    min: 10,
    max: 100_000,
    description: "Writes a minute from one license to its players' data, its servers, and export links; erasures don't count",
  },
  HOSTED_CONCURRENT: {
    type: "int",
    group: "billing",
    default: 4,
    min: 1,
    max: 100,
    description: "Questions at once from one server on a license's money; a network's servers each get this many (since 6.37)",
  },
  HOSTED_CONCURRENT_LICENSE: {
    type: "int",
    group: "billing",
    default: 12,
    min: 1,
    max: 1_000,
    description: "Questions at once from all the servers of one license together, a network's included (since 6.37)",
  },
  PAY_URL: {
    type: "string",
    group: "billing",
    default: "https://allay.chat/pay/",
    pattern: "^https://[^\\s?#]+/$",
    max: 200,
    description: "The site's pay page that /allay link opens, with the claim code after it (since 6.37)",
  },
  PAY_ON_SITE: {
    type: "bool",
    group: "billing",
    default: true,
    description: "/allay link opens the site's pay page at PAY_URL; off, it opens the bot, as before 6.37",
  },
  MAX_PLAYERS_PER_LICENSE: { type: "int", group: "billing", default: 5_000, min: 1, max: 1_000_000, description: "Players with an agreement in force on one license; a new one past it is refused" },
  MAX_SERVERS_PER_LICENSE: { type: "int", group: "billing", default: 10, min: 1, max: 10_000, description: "Servers one license may have seen in 30 days; a new one past it is refused" },
  LICENSES_PER_ADDRESS_DAY: {
    type: "int",
    group: "billing",
    default: 5,
    min: 1,
    max: 10_000,
    description: "New licenses one address may make in 24 hours (an IPv6 /64 counts as one); 500 an hour from everyone stays the ceiling (since 6.37)",
  },
  STAR_USD: { type: "number", group: "billing", default: 0.013, min: 0, max: 1, description: "What a Star brings in US dollars, for the revenue estimates" },

  TRIAL_BUDGET: {
    type: "number",
    group: "billing",
    default: 0.1,
    min: 0,
    max: 10,
    description: "A new license's trial budget for its first questions on our models, in US dollars; 0 turns trials off",
  },
  TRIAL_DAYS: { type: "int", group: "billing", default: 7, min: 1, max: 90, description: "How long a trial budget lasts, in days" },
  TRIAL_WINDOW_DAY: {
    type: "number",
    group: "billing",
    default: 3,
    min: 0,
    max: 10_000,
    description: "All trials together in the last 24 hours: what they spent plus what active ones still hold, in US dollars",
  },
  TRIAL_WINDOW_WEEK: { type: "number", group: "billing", default: 12, min: 0, max: 10_000, description: "All trials together in the last 7 days, in US dollars" },
  TRIAL_WINDOW_MONTH: { type: "number", group: "billing", default: 30, min: 0, max: 100_000, description: "All trials together in the last 30 days, in US dollars" },
  TRIAL_CONCURRENT: { type: "int", group: "billing", default: 5, min: 1, max: 1_000, description: "Trial answers at once from every license together" },
  TRIAL_MATCH_SCORE: {
    type: "int",
    group: "billing",
    default: 50,
    min: 1,
    max: 1_000,
    description: "A new license that scores this much against a kept fingerprint is the same server and shares its trial",
  },
  TRIAL_SIMILAR_HIGH: { type: "number", group: "billing", default: 0.8, min: 0, max: 1, description: "Trigram similarity of a name or MOTD that earns full points" },
  TRIAL_SIMILAR_LOW: { type: "number", group: "billing", default: 0.65, min: 0, max: 1, description: "Trigram similarity of a name or MOTD that earns partial points" },
  TRIAL_NAME_POINTS: { type: "int", group: "billing", default: 60, min: 0, max: 1_000, description: "Points for a name at TRIAL_SIMILAR_HIGH or above" },
  TRIAL_NAME_PARTIAL_POINTS: { type: "int", group: "billing", default: 35, min: 0, max: 1_000, description: "Points for a name between TRIAL_SIMILAR_LOW and TRIAL_SIMILAR_HIGH" },
  TRIAL_MOTD_POINTS: { type: "int", group: "billing", default: 45, min: 0, max: 1_000, description: "Points for a MOTD at TRIAL_SIMILAR_HIGH or above" },
  TRIAL_MOTD_PARTIAL_POINTS: { type: "int", group: "billing", default: 25, min: 0, max: 1_000, description: "Points for a MOTD between TRIAL_SIMILAR_LOW and TRIAL_SIMILAR_HIGH" },
  TRIAL_PLAYERS_POINTS: {
    type: "int",
    group: "billing",
    default: 15,
    min: 0,
    max: 1_000,
    description: "Points for the same unusual max-players, only when the name or the MOTD already scored",
  },
  TRIAL_MIN_LENGTH: { type: "int", group: "billing", default: 4, min: 1, max: 64, description: "A normalised name or MOTD shorter than this isn't compared" },
  TRIAL_COMMON_WORDS: {
    type: "string",
    group: "billing",
    default: "server, smp, survival, minecraft, mc, craft, network, сервер, выживание",
    max: 2_000,
    description: "Comma-separated words left out of names and MOTDs before they're compared",
  },
  TRIAL_DEFAULT_MOTDS: {
    type: "string",
    group: "billing",
    default: "A Minecraft Server, * - New World",
    max: 2_000,
    description: "Comma-separated MOTDs that score nothing, * for any text; add hosting providers' stock MOTDs here",
  },
  TRIAL_DEFAULT_MAX_PLAYERS: { type: "int", group: "billing", default: 20, min: 0, max: 100_000, description: "A dedicated server's stock max-players, which scores nothing" },
  TRIAL_LAN_MAX_PLAYERS: { type: "int", group: "billing", default: 8, min: 0, max: 100_000, description: "A LAN world's stock max-players, which scores nothing" },

  POLAR_ACCESS_TOKEN: {
    type: "secret",
    group: "card",
    description: "Polar's organization access token (checkouts:write, subscriptions:write, refunds:write, orders:read); without it nothing is sold by card. Since 6.37",
  },
  POLAR_WEBHOOK_SECRET: { type: "secret", group: "card", description: "The secret (whsec_…) of Polar's webhook endpoint at API_URL/api/polar/webhook; without it the webhook answers 404" },
  POLAR_SANDBOX: { type: "bool", group: "card", default: false, description: "Talk to Polar's sandbox (sandbox-api.polar.sh) instead of taking real money" },
  POLAR_ORGANIZATION: {
    type: "string",
    group: "card",
    pattern: "^[a-z0-9-]*$",
    max: 100,
    description: "The Polar organization's slug, for the customer portal at polar.sh/<slug>/portal where a payer cancels",
  },
  POLAR_PRODUCT_MONTH: { type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a month, a subscription every month at PLAN_MONTH_EUR" },
  POLAR_PRODUCT_YEAR: { type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a year, a subscription every year at PLAN_YEAR_EUR" },
  POLAR_PRODUCT_SOLO_MONTH: { type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a Solo month at PLAN_SOLO_MONTH_EUR" },
  POLAR_PRODUCT_SOLO_YEAR: { type: "string", group: "card", pattern: UUID, max: 36, description: "Polar's product for a Solo year at PLAN_SOLO_YEAR_EUR" },

  TELEGRAM_BOT_TOKEN: { type: "secret", group: "telegram", description: "The payment bot's token; without it there are no payment links" },
  TELEGRAM_ADMIN_IDS: {
    type: "string",
    group: "telegram",
    pattern: "^\\s*(\\d+\\s*(,\\s*\\d+\\s*)*)?$",
    max: 500,
    description: "Telegram user ids, comma-separated, that may /refund <charge id> in the bot",
  },
  TELEGRAM_WEBHOOK_SECRET: { type: "secret", group: "telegram", description: "The webhook's secret token; derived from the bot token when empty" },
  SUPPORT_CONTACT: { type: "string", group: "telegram", max: 200, description: "Who to contact for more than the plans give, like @name or an email; the bot shows it under the plans" },
  TELEGRAM_POLLING: { type: "bool", group: "telegram", default: false, description: "Take updates by long polling instead of the webhook, for local runs" },
  TELEGRAM_API_URL: { type: "url", group: "telegram", default: "https://api.telegram.org", description: "A Bot API server of your own" },
  TELEGRAM_TEST_ENV: { type: "bool", group: "telegram", default: false, description: "Talk to Telegram's test environment" },

  API_URL: { type: "url", group: "address", default: "https://allay.chat", description: "The backend's public address; the Telegram webhook goes to API_URL/api/telegram/webhook" },
  PUBLIC_URL: {
    type: "url",
    group: "address",
    default: (get: Getter) => String(get("API_URL")),
    description: "Where people reach this backend in a browser, with any path prefix; the setup link starts with it. API_URL when empty",
  },

  PLUGIN_TOKEN: {
    type: "secret",
    group: "access",
    description: "Self-hosted: the token every plugin sends as Authorization: Bearer (server.token in its config.yml), at least 24 characters. Without it the backend answers no plugin",
  },
  TRUSTED_PROXIES: {
    type: "string",
    group: "access",
    pattern: "^[0-9A-Fa-f:.,/\\s]*$",
    max: 1000,
    description: "Addresses and CIDR ranges of the reverse proxies in front of the backend, comma-separated; only their forwarding headers count. Empty trusts nobody",
  },
  CLIENT_IP_HEADER: {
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
