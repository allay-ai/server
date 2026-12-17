import { configSchema } from "../features/settings/schema";
import { ConfigError, loadConfig } from "../features/settings/config";
import { settings } from "../features/settings/settings";
import { DEFINITIONS, STARTUP, type SettingDefinition, type StartupKey } from "../features/settings/settings.definitions";
import { planOf } from "../features/billing/plans";

const USAGE = `Checks allay.toml and shows what the backend would run with, inside the backend's container:

  bun run dist/application/config.js check    the file, its profile, and every value with where it comes from
  bun run dist/application/config.js schema   allay.toml's JSON Schema, for an editor

Secrets show as set or unset with their last four characters. Values saved in the panel live in MongoDB, which this
doesn't read: a field the panel saved wins over the file, and the environment over both.`;

const masked = (value: unknown) => {
  if (value === undefined || value === "") return "unset";
  const text = String(value);
  return `set${text.length > 8 ? ` …${text.slice(-4)}` : ""}`;
};

const main = (args: string[]) => {
  const [command] = args;
  if (command === "schema") {
    console.log(JSON.stringify(configSchema(), null, 2));
    return 0;
  }
  if (command !== "check") {
    console.log(USAGE);
    return command ? 2 : 0;
  }
  try {
    settings.useConfig(loadConfig(process.env));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.log(`✗ ${error.message}`);
    return 1;
  }
  const { origin, profile } = settings.origin;
  console.log(origin ? `✓ ${origin}${profile ? `, profile ${profile}` : ""}` : "No allay.toml: the environment and the defaults only");
  const rows: string[][] = [];
  for (const key of Object.keys(STARTUP) as StartupKey[]) {
    const definition = STARTUP[key];
    const value = settings.startup(key);
    rows.push([definition.path, key, definition.type === "secret" ? masked(value) : String(value ?? "unset")]);
  }
  for (const [key, definition] of Object.entries(DEFINITIONS) as Array<[keyof typeof DEFINITIONS, SettingDefinition]>) {
    const value = settings.get(key);
    rows.push([definition.path, key, `${definition.type === "secret" ? masked(value) : String(value ?? "unset")}  (${settings.source(key)})`]);
  }
  const width = Math.max(...rows.map((row) => row[0]!.length));
  const keyWidth = Math.max(...rows.map((row) => row[1]!.length));
  for (const [path, key, value] of rows) console.log(`${path!.padEnd(width)}  ${key!.padEnd(keyWidth)}  ${value}`);
  const custom = Object.keys(settings.section("plans")).filter((id) => planOf(id)?.custom);
  if (custom.length) console.log(`\nPlans of your own: ${custom.join(", ")}`);
  return 0;
};

process.exitCode = main(process.argv.slice(2));
