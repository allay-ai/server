export type Role = "owner" | "admin" | "viewer";

export interface Me {
  username: string;
  role: Role;
  env: boolean;
}

export interface State {
  version: string;
  selfhosted: boolean;
  billing: boolean;
  setup: "init" | "log" | null;
  me: Me | null;
}

export type FieldType = "string" | "url" | "secret" | "int" | "number" | "enum" | "bool";

export interface SettingField {
  key: string;
  group: string;
  type: FieldType;
  description: string;
  restart: boolean;
  /** Weakest first: the code, allay.toml (since 7.0), the panel, the environment. */
  source: "env" | "stored" | "file" | "default";
  options?: string[];
  min?: number;
  max?: number;
  pattern?: string;
  max_length?: number;
  value?: string | number | boolean | null;
  stored?: string | number | boolean | null;
  default?: string | number | boolean | null;
  secret?: { set: boolean; last4: string; broken: boolean };
}

export interface SettingsView {
  version: number;
  updated_at: string | null;
  updated_by: string | null;
  fields: SettingField[];
  environment: {
    selfhosted: boolean;
    port: number;
    mongodb_database: string | null;
    secrets_key: "env" | "file";
    /** The key's last four characters, never more. */
    secrets_key_last4: string | null;
    env_admin: boolean;
    version: string;
    /** Since 7.0: where allay.toml came from and its profile. */
    config?: { origin: string | null; profile: string | null };
  };
}

export interface Point {
  t: string;
  questions: number;
  errors: number;
  cancelled: number;
  cost: number;
  players: number;
  input_tokens: number;
  output_tokens: number;
  searches: number;
  p50_ms: number | null;
}

/** Who a pseudonym is, from the name and id of the player's last question; null when nothing names them. */
export type Who = { name: string; uuid: string } | null;

export interface Stats {
  range: string;
  step: "hour" | "day";
  series: Point[];
  totals: {
    questions: number;
    errors: number;
    cancelled: number;
    error_rate: number;
    cost: number;
    cost_per_question: number;
    players: number;
    servers: number;
    searches: number;
    input_tokens: number;
    output_tokens: number;
    p50_ms: number | null;
    p95_ms: number | null;
  };
  approximate: boolean;
  kinds: Record<string, number>;
  models: Array<{ name: string; runs: number; cost: number }>;
  tools: Array<{ name: string; calls: number; failed: number; why?: Record<string, number> }>;
  top_players: Array<{ user_id: string; player: Who; questions: number; cost: number }>;
}

export interface Run {
  id: string;
  at: string;
  kind: string;
  payer: "license" | "byok" | "self";
  server: string;
  server_id?: string;
  /** A pseudonym (`p_…`), or `erased`. */
  user_id: string;
  player: Who;
  language?: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cost: number;
  steps: number;
  tools: Array<{ name: string; ok: boolean }>;
  searches: number;
  duration_ms: number;
  result: "ok" | "cancelled" | "error";
  error_code?: string;
  /** The name its server registered, if it did. */
  server_name: string | null;
}

export interface PlayerSummary {
  /** A pseudonym (`p_…`), or `erased`. */
  user_id: string;
  player: Who;
  language?: string;
  /** Blocked on at least one server. */
  blocked?: boolean;
  questions: number;
  errors: number;
  cost: number;
  input_tokens: number;
  output_tokens: number;
  searches: number;
  avg_ms: number;
  servers: number;
  first_seen: string;
  last_seen: string;
}

export interface Profile {
  errors: number;
  cancelled: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  searches: number;
  tool_calls: number;
  tool_failures: number;
  p50_ms: number | null;
  p95_ms: number | null;
  activity: Array<{ t: string; questions: number; errors: number; cost: number }>;
  kinds: Record<string, number>;
  models: Array<{ name: string; runs: number; cost: number }>;
  tools: Array<{ name: string; calls: number; failed: number; why?: Record<string, number> }>;
  hours: number[];
}

export interface PlayerDetail {
  user_id: string;
  player: Who;
  op: boolean | null;
  language: string | null;
  questions: number;
  cost: number;
  /** Null for a player erased while blocked: only the ban names them. */
  first_seen: string | null;
  last_seen: string | null;
  /** Each server the player asked on: their name there, whether they're blocked there, and whether the backend can tell who they are. */
  servers: Array<{ server: string; name: string | null; op: boolean | null; first_seen: string | null; blocked_at: string | null; known: boolean }>;
  /** Every Minecraft server they asked on, with their own questions and cost there. */
  seen_on: ServerSummary[];
  profile: Profile;
  runs: Run[];
}

/** A player the erase form's picker offers. */
export interface FoundPlayer {
  user_id: string;
  name: string;
  uuid: string;
  server: string;
  /** The license's name for a license's player. */
  server_name: string | null;
  /** The names of the servers the player asked on, as their owners named them. */
  servers?: string[];
  last_seen: string;
}

export interface ServerSummary {
  server: string;
  server_id: string | null;
  payer: string;
  questions: number;
  players: number;
  cost: number;
  /** The first question, or null for a server that registered and never asked. */
  first_asked: string | null;
  last_seen: string;
  /** The license behind it, on a hosted backend. */
  license: { id: string; name: string | null } | null;
  /** The name its owner gave the server (`server.name`, Allay 6.5); null shows the server's random id. */
  name: string | null;
  /** The server's MOTD without formatting codes. */
  motd: string | null;
  /** Where players join, when the plugin's config says (Allay 6.4). */
  address: string | null;
  port: number | null;
  software: string | null;
  version: string | null;
  plugin_version: string | null;
  /** What Allay runs on and where (Allay 6.10): `spigot`, `fabric`, or `neoforge`; `server`, `integrated`, or `client`. */
  loader: string | null;
  side: string | null;
  /** Where the server connects from; admins only. */
  ip: string | null;
  /** The server shares a private network with the backend, so its address says little. */
  internal: boolean | null;
  first_seen: string | null;
}

export interface TraceSummary {
  trace_id: string;
  run_id: string | null;
  started_at: string;
  ended_at: string | null;
  ok: boolean;
  /** How long the player waited for the first word. */
  first_token_ms?: number;
  /** Failed spans, on a trace's own page. */
  errors?: number;
  /** The traces list adds the run's numbers. */
  run?: Run | null;
}

/** One step of a run, opened for an owner looking into a problem: what went in and came out. */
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

export interface ServerDetail {
  server: ServerSummary;
  players: Array<{ user_id: string; player: Who; questions: number; cost: number; first_seen: string; last_seen: string }>;
  runs: Run[];
}

export interface Span {
  span_id: string;
  parent_id: string | null;
  type: string;
  label: string;
  started_at: string;
  ended_at: string | null;
  model?: string;
  provider?: string;
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  cached_tokens?: number;
  cache_write_tokens?: number;
  first_token_ms?: number;
  finish_reason?: string;
  ok: boolean;
}

export interface License {
  id: string;
  /** Its server's own name, else the name the license was given, else the id. */
  name: string;
  /** The name stored on the license, which an owner edits; null when it has none. */
  own_name: string | null;
  /** The license's server as the panel heads it: its own name and where players join. */
  server: { name: string | null; address: string | null } | null;
  created_at: string | null;
  /** Who it serves (Allay Server 6.12): a server, or one player in their own game. */
  kind: "server" | "solo";
  /** Since when a Solo license's player has it; null before anyone asked, and for a server's. */
  bound_at: string | null;
  /** When the payer last handed a Solo license to another player in the bot. */
  released_at: string | null;
  plan: string | null;
  /** `trial` since Allay Server 7.0: running on a trial budget alone. */
  status: "active" | "trial" | "expired" | "unpaid" | "blocked" | "revoked";
  /** The trial it runs or ran on (7.0), and whether that's a recognised server's; null before its first question. */
  trial: { shared: boolean } | null;
  paid_until: string | null;
  renews: boolean;
  budget: number;
  spent: number;
  used_percent: number;
  /** What may be spent now (7.0): a year's pool also stops at its 30 days' cap. */
  remaining: number;
  /** Dollars the open budget windows spent a day on average; null before anything was spent. */
  daily_spend: number | null;
  resets_at: string | null;
  telegram_user_id: number | null;
  /** Who pays by card (Allay Server 7.0); admins only. */
  payer_email: string | null;
  language: string | null;
  last_payment_at: string | null;
  /** The newest budget an admin gave, which stands in for a payment on a license nobody paid for. */
  granted_at: string | null;
  stopped_at: string | null;
  blocked_at: string | null;
  revoked_at: string | null;
  /** Allay Server 7.0: the license its subscription moved to when license.key was lost, and when. */
  moved_to: string | null;
  moved_at: string | null;
  /** Allay Server 7.0: the first payment of a subscription a switch replaced that its provider didn't end. */
  unended_subscription: string | null;
  /** Allay Server 7.0, on a license's own page: the licenses whose subscription moved here. */
  moved_from?: string[];
}

/** A tier a budget runs on (Allay Server 7.0): Basic, Advanced, or one from allay.toml. */
export interface TierOption {
  id: string;
  name: string;
}

/** A promo code (Allay Server 7.0). */
export interface Promo {
  code: string;
  batch: string | null;
  kind: "percent" | "amount" | "gift";
  percent: number | null;
  eur: number | null;
  stars: number | null;
  gift: { days: number; budget: number; tier: string } | null;
  plans: string[];
  renewals: boolean;
  max_uses: number | null;
  per_license: number;
  uses: number;
  starts_at: string | null;
  ends_at: string | null;
  disabled_at: string | null;
  state: "active" | "scheduled" | "expired" | "used_up" | "disabled";
  polar: { live: boolean; sandbox: boolean };
  note: string | null;
  created_at: string;
  created_by: string;
}

export interface PromoList {
  promos: Promo[];
  total: number;
  page: number;
  limit: number;
  tiers: TierOption[];
  plans: Array<{ id: string; kind: "server" | "solo"; tier: string }>;
}

export interface PromoUse {
  license: string;
  at: string;
  method: "stars" | "card" | "gift";
  plan: string | null;
}

/** A license's personal offer (Allay Server 7.0). */
export interface Offer {
  id: string;
  plan: string;
  kind: "server" | "solo";
  tier: string;
  days: number;
  budget: number;
  cap: number | null;
  renews: boolean;
  stars: number | null;
  eur: number | null;
  names: Record<string, string> | null;
  note: string | null;
  open: boolean;
  created_at: string;
  created_by: string;
  expires_at: string | null;
  withdrawn_at: string | null;
}

/** The trials' shared windows (Allay Server 7.0). */
export interface TrialPressure {
  on: boolean;
  budget: number;
  days: number;
  windows: Array<{ days: number; cap: number; used: number }>;
  active: number;
  started: number;
  fits_at: string | null;
}

export interface Payment {
  charge_id: string;
  license: string;
  plan: string;
  stars: number;
  /** Allay Server 7.0: a card payment's amount in cents and currency. */
  method?: "stars" | "card";
  amount?: number | null;
  currency?: string | null;
  telegram_user_id: number;
  at: string;
  recurring: boolean;
  /** Allay Server 7.0: a card subscription moved to another product; its difference opened no window. */
  change?: boolean;
  refunded_at: string | null;
}

/** Card payments in one currency, in minor units (Allay Server 7.0). */
export interface CardSum {
  currency: string;
  paid: number;
  refunded: number;
  net: number;
}

/** Card money owed back in one currency, in minor units (Allay Server 7.0). */
export interface CardOwed {
  currency: string;
  amount: number;
}

export interface Revenue {
  range: string;
  by: "week" | "month";
  star_usd: number;
  /** Allay Server 7.0: a euro in dollars for the estimates. */
  eur_usd?: number;
  /** `usd` counts Stars and, since 7.0, cards; `stars_usd` and `card_usd` split it. */
  series: Array<{ period: string; stars: number; refunded: number; payments: number; renewals: number; refunds: number; usd: number; stars_usd?: number; card_usd?: number; card?: CardSum[] }>;
  totals: {
    payments: number;
    stars: number;
    refunded: number;
    net_stars: number;
    usd: number;
    stars_usd?: number;
    card_usd?: number;
    card?: CardSum[];
    renewals: number;
    refunds: number;
    cancellations: number;
    license_cost: number;
  };
}

export interface Account {
  username: string;
  role: Role;
  env: boolean;
  created_at: string | null;
  created_by: string | null;
  last_login_at: string | null;
}

export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  target?: string;
  changes?: Array<{ field: string; old: string; new: string }>;
  ip?: string;
}
