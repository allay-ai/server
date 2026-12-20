import { existsSync, readFileSync } from "node:fs";
import { DEFINITIONS, PLAN_KEYS, PLAN_PARTS, STARTUP, TIER_KEYS, type SettingDefinition, type StartupDefinition } from "./settings.definitions";

/**
 * allay.toml (since 7.0): one file for every setting, with profiles under any name its owner picks. The file sits
 * between the code's defaults and the panel; the environment still wins over both. Read once at start.
 */

export type Tree = { [key: string]: unknown };

export interface Config {
  /** The common part of the file with the chosen profile laid over it, ${…} expanded. */
  tree: Tree;
  /** What `ALLAY__<PATH>` variables set, as a tree of the same shape. */
  envTree: Tree;
  /** Where the file came from: its path, ALLAY_CONFIG_TOML, or nothing without a file. */
  origin?: string;
  profile?: string;
  /** Things worth a line in the log at start; never a value. */
  warnings: string[];
}

export class ConfigError extends Error {}

/** Where the backend looks for the file when ALLAY_CONFIG doesn't say: next to the code, then where the image expects it. */
export const DEFAULT_PATHS = ["allay.toml", "/etc/allay/allay.toml"];

export const EMPTY_CONFIG: Config = { tree: {}, envTree: {}, warnings: [] };

const isTable = (value: unknown): value is Tree => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** Tables merge key by key; anything else, arrays included, replaces. */
export const merge = (base: Tree, over: Tree): Tree => {
  const out: Tree = { ...base };
  for (const [key, value] of Object.entries(over)) out[key] = isTable(value) && isTable(out[key]) ? merge(out[key] as Tree, value) : value;
  return out;
};

export const valueAt = (tree: Tree, path: string): unknown => {
  let node: unknown = tree;
  for (const part of path.split(".")) {
    if (!isTable(node)) return undefined;
    node = node[part];
  }
  return node;
};

const NAME = "[A-Za-z_][A-Za-z0-9_]*";
const REFERENCE = new RegExp(`\\$\\$\\{|\\$\\{(${NAME})(?:(:?[-?])([^}]*))?\\}`, "g");

/**
 * Expands ${NAME}, ${NAME:-default} (unset or empty), ${NAME-default} (unset), ${NAME:?message} and ${NAME?message}
 * (stop the start), as docker compose does; $${ is a literal ${. An unset ${NAME} without a default is empty, with a warning.
 */
export const expand = (text: string, env: Record<string, string | undefined>, where: string, warnings: string[]): string =>
  text.replace(REFERENCE, (match, name?: string, op?: string, arg?: string) => {
    if (match === "$${") return "${";
    const value = env[name!];
    const empty = value === undefined || (op?.startsWith(":") && value === "");
    if (op === ":-" || op === "-") return empty ? (arg ?? "") : value!;
    if (op === ":?" || op === "?") {
      if (empty) throw new ConfigError(`${where}: ${name} is not set${arg ? `: ${arg}` : ""}`);
      return value!;
    }
    if (value === undefined) warnings.push(`${where}: ${name} is not set, so it's empty`);
    return value ?? "";
  });

const expandAll = (node: unknown, env: Record<string, string | undefined>, where: string, warnings: string[]): unknown => {
  if (typeof node === "string") return expand(node, env, where, warnings);
  if (Array.isArray(node)) return node.map((item, i) => expandAll(item, env, `${where}[${i}]`, warnings));
  if (isTable(node)) return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, expandAll(value, env, where ? `${where}.${key}` : key, warnings)]));
  return node;
};

/** Every path a setting or a startup value holds, and the plans', which are checked on their own. */
const SETTING_PATHS = new Map<string, SettingDefinition | StartupDefinition>([
  ...Object.values(DEFINITIONS as Record<string, SettingDefinition>).map((d) => [d.path, d] as const),
  ...Object.values(STARTUP as Record<string, StartupDefinition>).map((d) => [d.path, d] as const),
]);

const PLAN_ID = /^[a-z][a-z0-9_]{1,31}$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const LANGUAGE = /^[a-z]{2}$/;

const typeError = (where: string, wanted: string) => new ConfigError(`${where}: must be ${wanted}`);

/** A scalar as the settings' parser reads it: arrays of a list setting become comma-separated text. */
const scalarOf = (definition: SettingDefinition | StartupDefinition, value: unknown, where: string): unknown => {
  if (Array.isArray(value)) {
    const list = "list" in definition ? definition.list : undefined;
    if (!list) throw typeError(where, "a single value, not a list");
    if (value.some((item) => typeof item !== "string" && typeof item !== "number")) throw typeError(where, "a list of words or numbers");
    return value.length ? value.join(", ") : list.empty;
  }
  if (isTable(value)) throw typeError(where, "a value, not a table");
  if (value instanceof Date) return value.toISOString();
  return value;
};

/** The plans the code sells by itself: every id a setting's path names. */
export const BUILT_IN_PLANS = [...new Set([...SETTING_PATHS.keys()].filter((path) => path.startsWith("plans.")).map((path) => path.split(".")[1]!))];

/** What a built-in plan's code fixes, which the file can't change. */
const FIXED = ["kind", "days", "renews", "budget", "cap", "tier"];

/** The tiers the code knows (since 7.0): Basic takes its models from [model] and [search], Advanced from its settings. */
export const BUILT_IN_TIERS = ["basic", "advanced"];
const REASONING = ["unset", "low", "medium", "high"];

const names = (value: unknown, at: string) => {
  if (!isTable(value) || Object.entries(value).some(([lang, text]) => !LANGUAGE.test(lang) || typeof text !== "string" || !text.trim() || text.length > 64)) {
    throw typeError(at, "a table of languages, like { en = \"Pro month\", ru = \"Pro на месяц\" }, each up to 64 characters");
  }
};

const checkTier = (id: string, tier: unknown, where: string) => {
  if (!PLAN_ID.test(id)) throw new ConfigError(`${where}: a tier's id is 2–32 lower-case letters, digits, and _, starting with a letter`);
  if (!isTable(tier)) throw typeError(where, "a table");
  const builtIn = BUILT_IN_TIERS.includes(id);
  if (!builtIn && (typeof tier.model !== "string" || !tier.model.trim())) throw new ConfigError(`${where}.model: a tier of your own needs its model`);
  if (!builtIn && (typeof tier.rank !== "number" || !Number.isInteger(tier.rank) || tier.rank < -1000 || tier.rank > 1000)) {
    throw new ConfigError(`${where}.rank: a tier of your own needs a whole number from -1000 to 1000; Basic is 0 and Advanced 10, higher is better`);
  }
  for (const [key, value] of Object.entries(tier)) {
    const at = `${where}.${key}`;
    if (builtIn && SETTING_PATHS.has(at)) {
      scalarOf(SETTING_PATHS.get(at)!, value, at);
      continue;
    }
    const kind = TIER_KEYS[key as keyof typeof TIER_KEYS];
    if (!kind) throw new ConfigError(`${at}: unknown key`);
    if (builtIn && key !== "name") {
      throw new ConfigError(id === "basic" ? `${at}: Basic's models are [model] and [search]; its rank is fixed` : `${at}: a built-in tier's ${key} is fixed`);
    }
    if (kind === "names") names(value, at);
    if (kind === "string" && (typeof value !== "string" || value.length > 200)) throw typeError(at, "a model's id up to 200 characters");
    if (kind === "reasoning" && (typeof value !== "string" || !REASONING.includes(value))) throw typeError(at, REASONING.join(", "));
  }
};

const RANGES: Record<string, [number, number, boolean]> = { days: [1, 3_650, true], budget: [0.01, 100_000, false], cap: [0.01, 100_000, false], questions: [0, 10_000_000, true] };

const checkPlan = (id: string, plan: unknown, where: string, tiers: string[]) => {
  // infinity is granted by hand, and topup names a top-up's payments (since 7.0).
  if (!PLAN_ID.test(id) || id === "infinity" || id === "topup") throw new ConfigError(`${where}: a plan's id is 2–32 lower-case letters, digits, and _, starting with a letter, and neither infinity nor topup`);
  if (!isTable(plan)) throw typeError(where, "a table");
  const builtIn = BUILT_IN_PLANS.includes(id);
  if (!builtIn) for (const key of ["days", "budget"]) if (plan[key] === undefined) throw new ConfigError(`${where}.${key}: a plan of your own needs it`);
  for (const [key, [min, max, whole]] of Object.entries(RANGES)) {
    const value = plan[key];
    if (value === undefined || (builtIn && SETTING_PATHS.has(`${where}.${key}`))) continue;
    if (typeof value !== "number" || value < min || value > max || (whole && !Number.isInteger(value))) throw typeError(`${where}.${key}`, `a ${whole ? "whole " : ""}number from ${min} to ${max}`);
  }
  for (const key of ["sale", "renews"]) if (plan[key] !== undefined && typeof plan[key] !== "boolean") throw typeError(`${where}.${key}`, "true or false");
  if (plan.kind !== undefined && plan.kind !== "server" && plan.kind !== "solo") throw typeError(`${where}.kind`, "server or solo");
  if (plan.description !== undefined && (typeof plan.description !== "string" || plan.description.length > 200)) throw typeError(`${where}.description`, "text up to 200 characters");
  for (const [key, value] of Object.entries(plan)) {
    const at = `${where}.${key}`;
    if (key in PLAN_PARTS) {
      if (!isTable(value)) throw typeError(at, "a table");
      for (const [field, given] of Object.entries(value)) {
        const spec = PLAN_PARTS[key]![field];
        if (!spec && !SETTING_PATHS.has(`${at}.${field}`)) throw new ConfigError(`${at}.${field}: unknown key`);
        if (spec?.type === "uuid" && (typeof given !== "string" || !UUID.test(given))) throw typeError(`${at}.${field}`, "a UUID");
        if ((spec?.type === "int" || spec?.type === "number") && typeof given !== "number" && !(typeof given === "string" && given.trim() !== "" && Number.isFinite(Number(given)))) throw typeError(`${at}.${field}`, "a number");
      }
      continue;
    }
    if (SETTING_PATHS.has(at)) continue;
    const kind = PLAN_KEYS[key as keyof typeof PLAN_KEYS];
    if (!kind) throw new ConfigError(`${at}: unknown key`);
    if (builtIn && FIXED.includes(key)) throw new ConfigError(`${at}: a built-in plan's ${key} is fixed; declare a plan of your own instead`);
    if (kind === "names") names(value, at);
    if (kind === "tier" && (typeof value !== "string" || !tiers.includes(value))) throw typeError(at, `a tier: ${tiers.join(", ")}`);
  }
};

/** Stops at the first key the schema doesn't know, so a typo never quietly leaves a default in place. */
const check = (tree: Tree, where = "") => {
  for (const [key, value] of Object.entries(tree)) {
    const path = where ? `${where}.${key}` : key;
    if (path === "plans") {
      if (!isTable(value)) throw typeError(path, "a table of plans");
      const tiers = [...BUILT_IN_TIERS, ...(isTable(tree.tiers) ? Object.keys(tree.tiers) : [])];
      for (const [id, plan] of Object.entries(value)) checkPlan(id, plan, `plans.${id}`, [...new Set(tiers)]);
      continue;
    }
    if (path === "tiers") {
      if (!isTable(value)) throw typeError(path, "a table of tiers");
      for (const [id, tier] of Object.entries(value)) checkTier(id, tier, `tiers.${id}`);
      continue;
    }
    if (SETTING_PATHS.has(path)) {
      scalarOf(SETTING_PATHS.get(path)!, value, path);
      continue;
    }
    if (isTable(value) && [...SETTING_PATHS.keys()].some((known) => known.startsWith(`${path}.`))) {
      check(value, path);
      continue;
    }
    throw new ConfigError(`${path}: unknown key`);
  }
};

/** The setting's value as the file gives it, in a form the settings' parser takes. */
export const fileValue = (tree: Tree, definition: SettingDefinition | StartupDefinition): unknown => {
  const value = valueAt(tree, definition.path);
  return value === undefined ? undefined : scalarOf(definition, value, definition.path);
};

/** A variable is text: a plan's switches and numbers from ALLAY__PLANS__… become what the file would hold. */
const plansTyped = (tree: Tree): Tree => {
  if (!isTable(tree.plans)) return tree;
  const plans: Tree = {};
  for (const [id, plan] of Object.entries(tree.plans)) {
    if (!isTable(plan)) {
      plans[id] = plan;
      continue;
    }
    const typed: Tree = { ...plan };
    for (const [key, value] of Object.entries(plan)) {
      const kind = PLAN_KEYS[key as keyof typeof PLAN_KEYS];
      if (typeof value !== "string") continue;
      if (kind === "bool" && /^(true|false|1|0)$/i.test(value.trim())) typed[key] = /^(true|1)$/i.test(value.trim());
      if ((kind === "int" || kind === "number") && value.trim() !== "" && Number.isFinite(Number(value))) typed[key] = Number(value);
    }
    plans[id] = typed;
  }
  return { ...tree, plans };
};

/** `ALLAY__MODEL__NAME=…` as { model: { name: … } }; the text stays text, as any variable's does. */
/** A tier's rank from ALLAY__TIERS__… is text too. */
const tiersTyped = (tree: Tree): Tree => {
  if (!isTable(tree.tiers)) return tree;
  const tiers: Tree = {};
  for (const [id, tier] of Object.entries(tree.tiers)) {
    tiers[id] = isTable(tier) && typeof tier.rank === "string" && /^-?\d+$/.test(tier.rank.trim()) ? { ...tier, rank: Number(tier.rank) } : tier;
  }
  return { ...tree, tiers };
};

export const envTreeOf = (env: Record<string, string | undefined>): Tree => {
  let tree: Tree = {};
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith("ALLAY__") || value === undefined || value.trim() === "") continue;
    const parts = name.slice("ALLAY__".length).toLowerCase().split("__");
    if (parts.some((part) => !part)) throw new ConfigError(`${name}: an empty part in the path`);
    tree = merge(tree, parts.reduceRight<unknown>((inner, part) => ({ [part]: inner }), value) as Tree);
  }
  return tree;
};

const profileOf = (profiles: Tree, name: string, seen: string[] = []): Tree => {
  if (seen.includes(name)) throw new ConfigError(`profiles: ${[...seen, name].join(" → ")} extends itself`);
  const profile = profiles[name];
  if (profile === undefined) {
    const known = Object.keys(profiles);
    throw new ConfigError(`ALLAY_PROFILE is ${name}, but allay.toml has ${known.length ? `only ${known.join(", ")}` : "no profiles"}`);
  }
  if (!isTable(profile)) throw typeError(`profiles.${name}`, "a table");
  const { extends: parent, ...own } = profile;
  if (parent === undefined) return own;
  if (typeof parent !== "string") throw typeError(`profiles.${name}.extends`, "a profile's name");
  return merge(profileOf(profiles, parent, [...seen, name]), own);
};

interface Files {
  read: (path: string) => string;
  exists: (path: string) => boolean;
}

const disk: Files = { read: (path) => readFileSync(path, "utf8"), exists: existsSync };

/**
 * Finds and reads allay.toml: ALLAY_CONFIG_TOML holds the whole file, ALLAY_CONFIG names it, or the first of
 * [DEFAULT_PATHS] that exists. No file is fine and changes nothing. ALLAY_PROFILE picks a profile. Throws a
 * [ConfigError] the start stops on: an unreadable file, an unknown key or profile, a value of the wrong kind.
 */
export const loadConfig = (env: Record<string, string | undefined>, files: Files = disk): Config => {
  const warnings: string[] = [];
  const inline = env.ALLAY_CONFIG_TOML?.trim() ? env.ALLAY_CONFIG_TOML : undefined;
  const named = env.ALLAY_CONFIG?.trim() || undefined;
  if (inline && named) throw new ConfigError("ALLAY_CONFIG_TOML and ALLAY_CONFIG are both set; keep one");
  let origin: string | undefined;
  let text: string | undefined;
  if (inline) {
    origin = "ALLAY_CONFIG_TOML";
    text = inline;
  } else {
    const path = named ?? DEFAULT_PATHS.find((candidate) => files.exists(candidate));
    if (named && !files.exists(named)) throw new ConfigError(`ALLAY_CONFIG names ${named}, which doesn't exist`);
    if (path) {
      origin = path;
      try {
        text = files.read(path);
      } catch (error) {
        throw new ConfigError(`Can't read ${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const envTree = tiersTyped(plansTyped(envTreeOf(env)));
  const profile = env.ALLAY_PROFILE?.trim() || undefined;
  if (text === undefined) {
    if (profile) throw new ConfigError(`ALLAY_PROFILE is ${profile}, but there's no allay.toml (ALLAY_CONFIG, ALLAY_CONFIG_TOML, or ${DEFAULT_PATHS.join(", ")})`);
    check(envTree);
    return { tree: {}, envTree, warnings };
  }
  let parsed: Tree;
  try {
    parsed = Bun.TOML.parse(text) as Tree;
  } catch (error) {
    throw new ConfigError(`${origin} isn't valid TOML: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { profiles = {}, ...base } = parsed;
  if (!isTable(profiles)) throw typeError("profiles", "a table of profiles");
  if (!profile && Object.keys(profiles).length) warnings.push(`${origin} has profiles (${Object.keys(profiles).join(", ")}), but ALLAY_PROFILE picks none: only the common part applies`);
  const merged = profile ? merge(base, profileOf(profiles, profile)) : base;
  const tree = expandAll(merged, env, "", warnings) as Tree;
  check(tree);
  // An ALLAY__ variable may change one key of a plan the file declares, so the plans hold only together.
  check(merge(tree, envTree));
  return { tree, envTree, origin, profile, warnings };
};

/** Variables an older backend read, each with what replaces it. */
export const deprecations = (env: Record<string, string | undefined>, deprecated: Array<{ name: string; use?: string }>) =>
  deprecated
    .filter(({ name }) => Object.keys(env).some((key) => key === name || (name === "SYSTEM_MESSAGE" && key.startsWith("SYSTEM_MESSAGE"))))
    .map(({ name, use }) => (use ? `${name} is deprecated: use ${use}` : `${name} is no longer read: remove it`));
