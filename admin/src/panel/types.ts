/** What the server panel's API answers (since 7.0, TASK-2.4 and TASK-10.7), as the pages read it. */

export type PanelRole = "full" | "view" | "payer";

/** Who opened a sign-in link, or who acted: a player named from the directory, the console, the bot, a pay link, or allay.chat. */
export interface Issuer {
  kind: "player" | "console" | "telegram" | "claim" | "allay";
  name: string | null;
}

export interface Me {
  server: { name: string; kind: "server" | "solo" };
  role: PanelRole;
  issuer: Issuer;
  signed_in_at: string;
  expires_at: string;
}

/** A player as the directory knows them on this server; null for a private player. */
export type Known = { name: string; op: boolean | null } | null;

/** Money: a share of the limit open now on a plan, dollars on the server's own key. */
export interface Spend {
  limit_percent: number | null;
  byok_usd: number;
}

export interface Period extends Spend {
  questions: number;
  errors: number;
  players: number;
}

export interface Overview {
  server: Me["server"];
  byok: boolean;
  plan: {
    active: boolean;
    plan: string | null;
    trial: "active" | "ended" | null;
    paid_until: string | null;
    renews: boolean;
    used_percent: number;
    resets_at: string | null;
  };
  today: Period;
  week: Period;
  month: Period;
  servers: number;
  players: number;
  blocked: number;
  last_question_at: string | null;
}

export interface UsageDay extends Spend {
  day: string;
  questions: number;
  errors: number;
  cancelled: number;
  searches: number;
  models: Array<Spend & { model: string; payer: "license" | "byok" | "self"; runs: number }>;
  tools: Array<{ name: string; calls: number; failed: number }>;
}

export interface Usage {
  days: number;
  limit_percent_of: "current_limit" | null;
  series: UsageDay[];
}

export interface ServerEntry {
  server_id: string | null;
  name: string | null;
  motd: string | null;
  address: string | null;
  port: number | null;
  software: string | null;
  version: string | null;
  plugin_version: string | null;
  loader: string | null;
  side: string | null;
  questions: number;
  players: number;
  first_seen: string | null;
  last_seen: string | null;
  last_question_at: string | null;
}

export interface PlayerRow {
  user_id: string;
  player: Known;
  questions: number;
  errors: number;
  first_seen: string;
  last_question_at: string;
  blocked: boolean;
}

export interface Ban {
  user_id: string;
  player: Known;
  blocked_at: string;
  by: Issuer;
}

export interface PanelRun {
  id: string;
  at: string;
  kind: string;
  payer: "license" | "byok" | "self";
  server_id: string | null;
  server_name: string | null;
  model: string;
  steps: number;
  tools: Array<{ name: string; ok: boolean; code?: string }>;
  searches: number;
  duration_ms: number;
  result: "ok" | "error" | "cancelled";
  error_code: string | null;
  cost_usd?: number;
}

export interface PlayerDetail {
  user_id: string;
  player: Known;
  language: string | null;
  questions: number;
  errors: number;
  first_seen: string | null;
  last_question_at: string | null;
  blocked: boolean;
  servers: Array<{ server_id: string | null; name: string | null; questions: number; last_question_at: string }>;
  runs: PanelRun[];
}

export interface SessionEntry {
  role: PanelRole;
  issuer: Issuer;
  signed_in_at: string;
  expires_at: string;
  current: boolean;
}

export interface JournalEntry {
  at: string;
  action: string;
  actor: Issuer;
  target: string | null;
  player?: Known;
  changes: Array<{ field: string; old: string; new: string }>;
}

export type PayMethod = "card" | "stars";

/** A plan as GET /api/panel/billing offers it now: a price per way to pay, null where that way doesn't sell it. */
export interface PlanOffer {
  id: string;
  tier: string;
  days: number;
  stars: number | null;
  eur: number | null;
  stars_promo?: number | null;
  eur_promo?: number | null;
  name?: Record<string, string>;
  questions?: number | null;
  offer?: true;
  stars_renews: boolean;
  card_renews: boolean;
  switch?: { bonus_percent: number; limit_percent: number | null };
}

export type TopupPreset = { method: "card"; eur: number; percent: number } | { method: "stars"; stars: number; percent: number };

/** What the backend says about ?promo=. */
export type PromoView =
  | {
      valid: true;
      code: string;
      kind: "percent" | "amount" | "gift";
      percent?: number;
      eur?: number;
      stars?: number;
      gift?: { days: number; tier: string };
      plans: string[];
      renewals: boolean;
      ends_at: string | null;
    }
  | { valid: false; code: string; problem: string };

/** GET /api/panel/billing (TASK-10.7): the license, what it may buy, and the ways to pay by the reader's country. */
export interface Billing {
  server: Me["server"];
  tiers: Array<{ id: string; rank: number; name: Record<string, string> }>;
  promo?: PromoView;
  status: {
    active: boolean;
    blocked: boolean;
    plan: string | null;
    paid_until: string | null;
    renews: boolean;
    method: "card" | "stars" | null;
    quota: { used_percent: number; resets_at: string | null };
    trial: "active" | "ended" | null;
    trial_busy: { retry_at: string | null } | null;
    tier: string | null;
    bonus_percent: number | null;
    topup_percent: number | null;
    trial_ends_at: string | null;
    last_payment_at: string | null;
    manage_url?: string;
  };
  plans: PlanOffer[];
  topups: { available: boolean; tier: string | null; presets: TopupPreset[] };
  methods: PayMethod[];
  method_default: PayMethod | null;
  in_bot: boolean;
  card: boolean;
  transfer: boolean;
  servers: Array<{ name: string | null; software: string | null; version: string | null; loader: string | null; last_seen: string }>;
  solo?: { bound: boolean; release_at: string | null };
}
