/**
 * How a new license is recognised as a server that already had a trial: its name and MOTD against every fingerprint
 * kept, by trigram similarity, plus the same unusual max-players. The numbers, the common words, and the stock values
 * are settings; see the wiki's “Billing” page and doc-1 for why they are what they are.
 */

/** What scoring compares: a server's name and MOTD normalised, and its max-players unless that's the stock number. */
export interface Print {
  name?: string;
  motd?: string;
  max_players?: number;
}

/** What a server says about itself, as the plugin sent it. */
export interface Described {
  name?: string;
  motd?: string;
  max_players?: number;
  /** `server` for a dedicated server, `integrated` or `client` for a LAN world or a player's own game. */
  side?: string;
}

export interface ScoreConfig {
  /** Words that say nothing about which server it is: server, smp, survival… */
  commonWords: string[];
  /** MOTDs every new server has; `*` stands for any text, like a LAN world's “Steve - New World”. */
  defaultMotds: string[];
  /** max-players of a fresh dedicated server and of a LAN world. */
  defaultMaxPlayers: number;
  lanMaxPlayers: number;
  /** A normalised name or MOTD shorter than this tells nothing. */
  minLength: number;
  high: number;
  low: number;
  nameHigh: number;
  nameLow: number;
  motdHigh: number;
  motdLow: number;
  players: number;
  /** This many points or more: the same server. */
  match: number;
}

/** Colour and format codes, both the game's (§6) and the ones config files use (&6). */
const CODES = /[§&][0-9a-fk-orx]/gi;
/** Version numbers like 1.21 or 26.3.1, with or without a v; a bare number stays, since “MoonCraft 2” is a name. */
const VERSIONS = /\bv?\d+(?:\.\d+)+\b/gi;
const SEPARATORS = /[^\p{L}\p{N}]+/u;

/** The words of a comma-separated setting, lower-cased. */
export const wordsOf = (list: string) =>
  list
    .split(",")
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);

/**
 * A name or MOTD with what every server shares taken out: codes, case, versions, common words, spaces, and
 * punctuation. Undefined when too little is left to tell servers apart.
 */
export const normalize = (text: string | undefined, config: Pick<ScoreConfig, "commonWords" | "minLength">): string | undefined => {
  if (!text) return undefined;
  const common = new Set(config.commonWords);
  const words = text
    .replace(CODES, " ")
    .toLowerCase()
    .replace(VERSIONS, " ")
    .split(SEPARATORS)
    .filter((word) => word && !common.has(word));
  const joined = words.join("");
  return joined.length >= config.minLength ? joined : undefined;
};

const patternOf = (pattern: string) =>
  new RegExp(`^${pattern
    .toLowerCase()
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*")}$`);

/** Whether a MOTD is one a server has before its owner writes their own. */
export const isDefaultMotd = (motd: string, patterns: string[]) => {
  const plain = motd.replace(CODES, "").replace(/\s+/g, " ").trim().toLowerCase();
  return patterns.some((pattern) => patternOf(pattern.trim()).test(plain));
};

/** What a server's description leaves for scoring, stock values left out. */
export const printOf = (server: Described, config: ScoreConfig): Print => {
  const lan = server.side === "integrated" || server.side === "client";
  const stock = lan ? config.lanMaxPlayers : config.defaultMaxPlayers;
  const motd = server.motd && !isDefaultMotd(server.motd, config.defaultMotds) ? normalize(server.motd, config) : undefined;
  const name = normalize(server.name, config);
  return {
    ...(name ? { name } : {}),
    ...(motd ? { motd } : {}),
    ...(server.max_players && server.max_players > 0 && server.max_players !== stock ? { max_players: server.max_players } : {}),
  };
};

/** Trigrams of a word padded like PostgreSQL's pg_trgm: two spaces before, one after. */
const trigrams = (text: string) => {
  const padded = `  ${text} `;
  const chars = [...padded];
  const set = new Set<string>();
  for (let i = 0; i + 3 <= chars.length; i++) set.add(chars.slice(i, i + 3).join(""));
  return set;
};

/** The Dice coefficient of two strings' trigrams, from 0 to 1: it forgives typos and added words. */
export const similarity = (a: string, b: string) => {
  if (a === b) return 1;
  const left = trigrams(a);
  const right = trigrams(b);
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared++;
  return (2 * shared) / (left.size + right.size);
};

const points = (a: string | undefined, b: string | undefined, high: number, low: number, config: ScoreConfig) => {
  if (!a || !b) return 0;
  const alike = similarity(a, b);
  return alike >= config.high ? high : alike >= config.low ? low : 0;
};

/** How much two servers look alike; the same unusual max-players counts only next to a name or a MOTD that does. */
export const score = (a: Print, b: Print, config: ScoreConfig) => {
  const words = points(a.name, b.name, config.nameHigh, config.nameLow, config) + points(a.motd, b.motd, config.motdHigh, config.motdLow, config);
  const players = words > 0 && a.max_players !== undefined && a.max_players === b.max_players ? config.players : 0;
  return words + players;
};
