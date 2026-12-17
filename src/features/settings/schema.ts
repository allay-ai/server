import { BUILT_IN_PLANS } from "./config";
import { DEFINITIONS, PLAN_KEYS, PLAN_PARTS, STARTUP, type SettingDefinition, type StartupDefinition } from "./settings.definitions";

/**
 * allay.toml's JSON Schema (since 6.37), made from the same definitions the backend checks the file with. Editors that
 * read `#:schema` (Taplo, Even Better TOML in VS Code) complete keys and flag mistakes with it. docs/allay.schema.json
 * holds a copy; test/config.test.ts keeps it current.
 */

type Json = Record<string, unknown>;

const leaf = (definition: SettingDefinition | StartupDefinition, env: string): Json => {
  const description = `${definition.description}. Environment: ${env}`;
  const list = "list" in definition && definition.list;
  switch (definition.type) {
    case "int":
      return { type: "integer", minimum: definition.min, maximum: definition.max, ...("default" in definition && typeof definition.default === "number" ? { default: definition.default } : {}), description };
    case "number":
      return { type: "number", minimum: definition.min, maximum: definition.max, ...(typeof definition.default === "number" ? { default: definition.default } : {}), description };
    case "bool":
      return { type: "boolean", ...("default" in definition ? { default: definition.default } : {}), description };
    case "enum":
      return { type: "string", enum: definition.options, ...("default" in definition ? { default: definition.default } : {}), description };
    default: {
      const text: Json = { type: "string", ...("pattern" in definition && definition.pattern ? { pattern: definition.pattern } : {}), ...("default" in definition && typeof definition.default === "string" ? { default: definition.default } : {}) };
      return list ? { anyOf: [text, { type: "array", items: { type: ["string", "integer"] } }], description } : { ...text, description };
    }
  }
};

const put = (root: Json, path: string, value: Json) => {
  const parts = path.split(".");
  let node = root;
  for (const part of parts.slice(0, -1)) {
    const properties = (node.properties ??= {}) as Record<string, Json>;
    node = properties[part] ??= { type: "object", additionalProperties: false };
  }
  ((node.properties ??= {}) as Record<string, Json>)[parts.at(-1)!] = value;
};

const planSchema = (): Json => {
  const properties: Record<string, Json> = {
    sale: { type: "boolean", default: true, description: "false stops selling it; what was bought renews and reads as before" },
    name: { type: "object", patternProperties: { "^[a-z]{2}$": { type: "string", maxLength: 64 } }, additionalProperties: false, description: "Its name by language, en at least: the bot and the pay page show it" },
    questions: { type: "integer", minimum: 0, description: "About how many questions it buys, for the pay page" },
    description: { type: "string", maxLength: 200, description: "The invoice's text in Stars instead of the stock one" },
    kind: { type: "string", enum: ["server", "solo"], default: "server", description: "A server's plan or one player's (Solo)" },
    days: { type: "integer", minimum: 1, maximum: 3650, description: "How long it lasts" },
    budget: { type: "number", minimum: 0.01, description: "What its runs may cost in all, in US dollars" },
    cap: { type: "number", minimum: 0.01, description: "At most this many dollars in each 30 days from the purchase" },
    renews: { type: "boolean", default: false, description: "Renews by itself: every 30 days in Stars (only a 30-day plan), as its Polar product says by card" },
    tier: { type: "string", default: "basic", description: "The tier it buys: basic, advanced, or one of [tiers]" },
  };
  for (const [part, fields] of Object.entries(PLAN_PARTS)) {
    properties[part] = {
      type: "object",
      additionalProperties: false,
      required: Object.entries(fields).filter(([, f]) => f.required).map(([k]) => k),
      properties: Object.fromEntries(
        Object.entries(fields).map(([k, f]) => [k, f.type === "uuid" ? { type: "string", format: "uuid" } : { type: f.type === "int" ? "integer" : "number", minimum: f.min, maximum: f.max }]),
      ),
      description: `Sold by ${part}`,
    };
  }
  return { type: "object", additionalProperties: false, properties };
};

const PLAN_LEAVES = Object.keys(PLAN_KEYS);

export const configSchema = (): Json => {
  const root: Json = { type: "object", additionalProperties: false };
  for (const [key, definition] of Object.entries(DEFINITIONS) as Array<[string, SettingDefinition]>) {
    if (!definition.path.startsWith("plans.") && !definition.path.startsWith("tiers.")) put(root, definition.path, leaf(definition, key));
  }
  for (const [key, definition] of Object.entries(STARTUP) as Array<[string, StartupDefinition]>) put(root, definition.path, leaf(definition, key));
  const plans: Json = { type: "object", patternProperties: { "^[a-z][a-z0-9_]{1,31}$": planSchema() }, additionalProperties: false, properties: {} };
  // A built-in plan takes what its settings hold, plus sale, name, questions, and description.
  for (const id of BUILT_IN_PLANS) {
    const plan: Json = { type: "object", additionalProperties: false, properties: Object.fromEntries(Object.entries((planSchema().properties as Record<string, Json>)).filter(([k]) => ["sale", "name", "questions", "description"].includes(k))) };
    for (const [key, definition] of Object.entries(DEFINITIONS) as Array<[string, SettingDefinition]>) {
      if (definition.path.startsWith(`plans.${id}.`)) put(plan, definition.path.slice(`plans.${id}.`.length), leaf(definition, key));
    }
    (plans.properties as Record<string, Json>)[id] = plan;
  }
  put(root, "plans", plans);
  // Tiers (since 6.37): Basic and Advanced take a name, Advanced its models' settings; one of your own all its keys.
  const tierName = { type: "object", patternProperties: { "^[a-z]{2}$": { type: "string", maxLength: 64 } }, additionalProperties: false, description: "Its name by language, en at least" };
  const tierOwn: Json = {
    type: "object",
    additionalProperties: false,
    required: ["model", "rank"],
    properties: {
      model: { type: "string", maxLength: 200, description: "The model its questions run on; it must support tool calling" },
      search_model: { type: "string", maxLength: 200, description: "Its search model without a Perplexity key; absent takes SEARCH_MODEL" },
      reasoning: { type: "string", enum: ["unset", "low", "medium", "high"], description: "How hard its model thinks; absent takes OPENROUTER_REASONING_EFFORT" },
      name: tierName,
      rank: { type: "integer", minimum: -1000, maximum: 1000, description: "Its place: Basic is 0, Advanced 10; a question runs on the highest tier with money left" },
    },
  };
  const advanced: Json = { type: "object", additionalProperties: false, properties: { name: tierName } };
  for (const [key, definition] of Object.entries(DEFINITIONS) as Array<[string, SettingDefinition]>) {
    if (definition.path.startsWith("tiers.advanced.")) put(advanced, definition.path.slice("tiers.advanced.".length), leaf(definition, key));
  }
  put(root, "tiers", {
    type: "object",
    additionalProperties: false,
    patternProperties: { "^[a-z][a-z0-9_]{1,31}$": tierOwn },
    properties: { basic: { type: "object", additionalProperties: false, properties: { name: tierName } }, advanced },
    description: "Which models a plan buys (since 6.37)",
  });
  const body = { ...root, properties: { ...(root.properties as Json) } };
  const profile = { ...body, properties: { ...(body.properties as Json), extends: { type: "string", description: "Another profile this one builds on" } } };
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "allay.toml",
    description: "Allay Server's settings file. Values may use ${VAR}, ${VAR:-default}, and ${VAR:?message}.",
    ...body,
    properties: { ...(body.properties as Json), profiles: { type: "object", additionalProperties: profile, description: "Profiles under any name; ALLAY_PROFILE picks one" } },
    // Plan keys in a plan of your own; listed so editors suggest them.
    "x-plan-keys": PLAN_LEAVES,
  };
};
