import type { ExpansionInfo, ExpansionTool } from "../features/tools/expansion.tools";
import type { TierModels } from "../features/billing/tiers";
import type { ByokProvider } from "../infrastructure/providers/openrouter/openrouter.client";

/** ask answers a question, askx turns a request into commands, task is one wake of an automation agent (since 5.5). */
export type Mode = "ask" | "askx" | "task";
export type Platform = "minecraft" | "telegram";
/** Who sees the answer: only the asker, or every player online (`/askall`). */
export type Visibility = "private" | "public";

export const DIMENSIONS = ["overworld", "the_nether", "the_end"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export interface PlayerInfo {
  name: string;
  uuid?: string;
  op?: boolean;
  /** Where the player stands when they ask; the model needs it to place “here” and coordinates without a dimension. */
  dimension?: Dimension;
  /** Full privacy: the admin panel knows the player by pseudonym only, without their name, UUID, or face. */
  private?: boolean;
  /** Since 6.9: where the player stands, for distances to places and deaths and for “here”. */
  position?: Position;
  /** Since 6.33: survival, creative, adventure, or spectator; a player in creative takes nothing for a build. */
  game_mode?: GameMode;
  /** Since 6.33: the time of day (0–23999, 0 is sunrise) and the weather, where the sky turns. */
  time?: number;
  weather?: Weather;
  /** Since 6.33: the world's day, the first one 1. */
  day?: number;
}

export const WEATHERS = ["clear", "rain", "thunder"] as const;
export type Weather = (typeof WEATHERS)[number];

export const GAME_MODES = ["survival", "creative", "adventure", "spectator"] as const;
export type GameMode = (typeof GAME_MODES)[number];

export interface Position {
  x: number;
  y: number;
  z: number;
  dimension: Dimension;
  world?: string;
}

export interface ServerInfo {
  /** A random id the plugin keeps for its server; it names the server's shared thread of public questions. */
  id?: string;
  software?: string;
  version?: string;
  plugin_version?: string;
  /** Since 6.6: the address players join with, when the server's owner set one in the plugin, and the game port. */
  address?: string;
  port?: number;
  /** Since 6.12: what Allay runs on, and where; see `LOADERS` and `SIDES`. */
  loader?: Loader;
  side?: Side;
  /** Since 6.20: what the server's operator wrote about it, at most `MAX_ABOUT` characters. */
  about?: string;
}

/** What Allay runs on: the plugin for Bukkit, Spigot, Paper, and their forks, or a mod for Fabric or NeoForge. */
export const LOADERS = ["spigot", "fabric", "neoforge"] as const;
export type Loader = (typeof LOADERS)[number];

/**
 * Where Allay runs: on a dedicated `server`, on the `integrated` server of a player's own game (a singleplayer world, or
 * one opened to LAN), or in the player's game as a `client` mod on a server that runs no Allay. A plugin that says
 * nothing runs on a server.
 */
export const SIDES = ["server", "integrated", "client"] as const;
export type Side = (typeof SIDES)[number];

export const TASK_KINDS = ["chests", "furnaces", "brewing", "crafting", "building"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** The automation agent a task-mode run wakes; depth 1 is started from the chat, 2 by another agent. */
export interface TaskInfo {
  id: string;
  name: string;
  depth: 1 | 2;
  kind: TaskKind;
  /** Since 6.31: the agent's state as the plugin keeps it, which outlives the thread. */
  card?: string;
  /** Since 6.31: until when (epoch ms) the agent may still need its thread. */
  keep_until?: number;
}

export const TASK_STATES = ["working", "waiting", "asking"] as const;

/** One of the asker's running automations, as the plugin sees it when they ask. */
export interface RunningTask {
  id: string;
  name: string;
  state: (typeof TASK_STATES)[number];
  /** What the task asked the player, while it waits for an answer. */
  question?: string;
}

/** Everything a run needs to know about who asks and from where. */
export interface RunContext {
  mode: Mode;
  platform: Platform;
  /** Whose server asked: `self` or `license:<id>`. Every piece of player data a run touches belongs to it. */
  tenant: string;
  userId: string;
  message: string;
  locale?: string;
  visibility?: Visibility;
  /** The asker's IANA time zone from the plugin; their real time goes in front of each question. */
  timezone?: string;
  player?: PlayerInfo;
  server?: ServerInfo;
  /** Since 6.33: what the player may build from the catalog here, and the server's game. */
  building?: { max_blocks?: number; max_size?: number; data_version?: number };
  /** Client tools the plugin offers for this run; empty for v1 requests. */
  tools: string[];
  /** The server's own key and models (BYOK); without it the run uses the backend's. */
  provider?: ByokProvider;
  /** A model for the backend's own key, from the plugin; only a backend with billing off honors it. */
  model?: string;
  /** Since 6.37: the tier a license's money buys now, whose models the run takes on the backend's key. */
  tier?: TierModels;
  /** Task mode: the automation agent this run wakes. */
  task?: TaskInfo;
  /** Ask mode: the asker's running automations, so answers to them can be passed on. */
  tasks?: RunningTask[];
  /** Since 6.14: tools other plugins and mods add, as the plugin offers them to this asker. */
  expansionTools?: ExpansionTool[];
  /** Since 6.14: the expansions on the server, with the lines each adds to the prompt. */
  expansions?: ExpansionInfo[];
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cost: number;
}

export interface CommandsResult {
  is_sequence: boolean;
  commands: string[];
}

export interface RunResult {
  answer: string;
  commands?: CommandsResult;
  usage: Usage;
  durationMs: number;
}
