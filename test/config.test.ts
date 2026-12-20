import { envAdminOf } from "../src/entities/admin/lib/admin";
import { afterEach, describe, expect, test } from "bun:test";
import { ConfigError, EMPTY_CONFIG, deprecations, expand, loadConfig } from "../src/shared/infra/settings/config";
import { configSchema } from "../src/shared/infra/settings/schema";
import { Settings, settings } from "../src/shared/infra/settings/settings";
import { DEPRECATED } from "../src/shared/infra/settings/settings.definitions";
import { memorySettings } from "../src/shared/infra/settings/store";
import { testVault } from "../src/shared/infra/settings/secrets";
import { cardPlans, planOf, planOfProduct, plans, starPlans } from "../src/entities/license/lib/plans";
import { chosenProviders, providerProblems, sells } from "../src/features/billing/providers";
import { mongoUri } from "../src/infrastructure/database/mongodb.env";

const toml = (text: string, env: Record<string, string> = {}) => loadConfig({ ALLAY_CONFIG_TOML: text, ...env });

const files = (map: Record<string, string>) => ({ read: (path: string) => map[path]!, exists: (path: string) => path in map });

const settingsWith = (text: string, env: Record<string, string> = {}) => new Settings(memorySettings(), testVault(), env, toml(text, env));

const PROFILES = `
[model]
name = "~anthropic/claude-haiku-latest"
reasoning = "low"

[log]
level = "info"

[profiles.dev]
log = { level = "debug" }
payments.polar = { mode = "sandbox" }

[profiles.prod]
model = { reasoning = "high" }

[profiles.prod-1337]
extends = "prod"
model = { name = "openai/gpt-6-luna" }
`;

afterEach(() => settings.useConfig(EMPTY_CONFIG));

describe("finding allay.toml", () => {
  test("no file changes nothing, and a profile without one stops the start", () => {
    expect(loadConfig({}, files({}))).toEqual({ tree: {}, envTree: {}, warnings: [] });
    expect(() => loadConfig({ ALLAY_PROFILE: "prod" }, files({}))).toThrow(ConfigError);
  });

  test("next to the code first, then /etc/allay, and ALLAY_CONFIG must name a file that exists", () => {
    expect(loadConfig({}, files({ "/etc/allay/allay.toml": "[log]\nlevel = \"warn\"" })).origin).toBe("/etc/allay/allay.toml");
    expect(loadConfig({}, files({ "allay.toml": "", "/etc/allay/allay.toml": "" })).origin).toBe("allay.toml");
    expect(loadConfig({ ALLAY_CONFIG: "/srv/a.toml" }, files({ "/srv/a.toml": "" })).origin).toBe("/srv/a.toml");
    expect(() => loadConfig({ ALLAY_CONFIG: "/srv/missing.toml" }, files({}))).toThrow("doesn't exist");
  });

  test("ALLAY_CONFIG_TOML holds the whole file, and not together with ALLAY_CONFIG", () => {
    expect(toml("[server]\nport = 4000").tree).toEqual({ server: { port: 4000 } });
    expect(() => loadConfig({ ALLAY_CONFIG_TOML: "", ALLAY_CONFIG: "x" }, files({}))).toThrow("doesn't exist");
    expect(() => loadConfig({ ALLAY_CONFIG_TOML: "[log]", ALLAY_CONFIG: "x" }, files({ x: "" }))).toThrow("both set");
  });

  test("broken TOML stops the start", () => {
    expect(() => toml("[model\nname = 1")).toThrow("isn't valid TOML");
  });
});

describe("profiles", () => {
  test("a profile lays over the common part, and extends another", () => {
    expect(toml(PROFILES, { ALLAY_PROFILE: "dev" }).tree).toMatchObject({ log: { level: "debug" }, model: { reasoning: "low" }, payments: { polar: { mode: "sandbox" } } });
    const leaf = toml(PROFILES, { ALLAY_PROFILE: "prod-1337" });
    expect(leaf.profile).toBe("prod-1337");
    expect(leaf.tree).toMatchObject({ model: { name: "openai/gpt-6-luna", reasoning: "high" } });
    expect(leaf.tree).not.toHaveProperty("extends");
  });

  test("an unknown profile, or one that extends itself, stops the start", () => {
    expect(() => toml(PROFILES, { ALLAY_PROFILE: "stage" })).toThrow("only dev, prod, prod-1337");
    expect(() => toml("[profiles.a]\nextends = \"b\"\n[profiles.b]\nextends = \"a\"", { ALLAY_PROFILE: "a" })).toThrow("extends itself");
  });

  test("profiles without ALLAY_PROFILE use the common part, with a warning", () => {
    const config = toml(PROFILES);
    expect(config.tree).toMatchObject({ log: { level: "info" } });
    expect(config.warnings[0]).toContain("ALLAY_PROFILE picks none");
  });
});

describe("${…} in values", () => {
  const env = { SET: "value", EMPTY: "" };
  const run = (text: string) => {
    const warnings: string[] = [];
    return { text: expand(text, env, "x", warnings), warnings };
  };

  test("as docker compose expands them", () => {
    expect(run("${SET}").text).toBe("value");
    expect(run("a-${SET}-b").text).toBe("a-value-b");
    expect(run("${UNSET:-fallback}").text).toBe("fallback");
    expect(run("${EMPTY:-fallback}").text).toBe("fallback");
    expect(run("${EMPTY-fallback}").text).toBe("");
    expect(run("${UNSET-fallback}").text).toBe("fallback");
    expect(run("$${SET}").text).toBe("${SET}");
    expect(run("${UNSET}")).toEqual({ text: "", warnings: ["x: UNSET is not set, so it's empty"] });
  });

  test("${NAME:?message} stops the start, naming the variable and never a value", () => {
    expect(() => run("${UNSET:?put the key in .env}")).toThrow("x: UNSET is not set: put the key in .env");
    expect(() => run("${EMPTY:?}")).toThrow("EMPTY is not set");
    expect(run("${EMPTY?}").text).toBe("");
  });

  test("a whole value may be a reference, and the setting's own type reads it", () => {
    const s = settingsWith('[server]\nport = "${PORT_HERE:-4100}"\n[limits]\nagent_steps = "${STEPS}"', { STEPS: "12" });
    expect(s.startup("PORT")).toBe(4100);
    expect(s.get("MAX_AGENT_STEPS")).toBe(12);
  });

  test("only the chosen profile is expanded, so another's missing variable doesn't matter", () => {
    const text = '[profiles.dev]\nmodel = { name = "${DEV_MODEL:?}" }\n[profiles.prod]\nmodel = { name = "x/y" }';
    expect(toml(text, { ALLAY_PROFILE: "prod" }).tree).toEqual({ model: { name: "x/y" } });
    expect(() => toml(text, { ALLAY_PROFILE: "dev" })).toThrow("DEV_MODEL is not set");
  });
});

describe("one schema", () => {
  test("an unknown key, a wrong kind, or a value out of bounds stops the start", () => {
    expect(() => toml("[model]\nnmae = \"x\"")).toThrow("model.nmae: unknown key");
    expect(() => toml("[mdoel]\nname = \"x\"")).toThrow("mdoel: unknown key");
    expect(() => toml("[model]\nname = [\"a\"]")).toThrow("a single value, not a list");
    expect(() => settingsWith("[limits]\nagent_steps = 500")).toThrow("limits.agent_steps (MAX_AGENT_STEPS) in ALLAY_CONFIG_TOML: must be 1–50");
    expect(() => settingsWith('[log]\nlevel = "verbose"')).toThrow("log.level (LOG_LEVEL)");
  });

  test("lists may be arrays, and an empty providers list sells nothing", () => {
    const s = settingsWith('[payments]\nproviders = []\n[payments.stars]\nadmin_ids = [1, 2]\n[access]\ntrusted_proxies = ["10.0.0.0/8", "::1"]');
    expect(s.get("PAYMENT_PROVIDERS")).toBe("none");
    expect(s.get("TELEGRAM_ADMIN_IDS")).toBe("1, 2");
    expect(s.get("TRUSTED_PROXIES")).toBe("10.0.0.0/8, ::1");
    // Top-up presets (since 7.0): numbers, and an empty list offers none.
    const t = settingsWith("[topups]\ncard_presets = [7.5, 14]\nstars_presets = []\nmarkup = 1.2");
    expect(t.get("TOPUP_CARD_PRESETS")).toBe("7.5, 14");
    expect(t.get("TOPUP_STARS_PRESETS")).toBe("none");
    expect(t.get("TOPUP_MARKUP")).toBe(1.2);
  });

  test("ALLAY__ variables set any path, plans included, and a wrong path stops the start", () => {
    const s = settingsWith('[model]\nname = "a/b"', { ALLAY__MODEL__NAME: "c/d", ALLAY__LOG__LEVEL: "error" });
    expect(s.get("OPENROUTER_API_MODEL")).toBe("c/d");
    expect(s.source("OPENROUTER_API_MODEL")).toBe("env");
    expect(s.startup("LOG_LEVEL")).toBe("error");
    expect(() => loadConfig({ ALLAY__MODEL__NMAE: "x" }, files({}))).toThrow("model.nmae: unknown key");
  });

  test("the JSON Schema in docs/ matches the definitions", async () => {
    const kept = await Bun.file(`${import.meta.dir}/../docs/allay.schema.json`).json();
    expect(kept).toEqual(JSON.parse(JSON.stringify(configSchema())));
  });
});

describe("where a value comes from", () => {
  const FILE = '[model]\nname = "file/base"\n[limits]\nagent_steps = 10\n[profiles.prod]\nlimits = { agent_steps = 20 }';

  test("the code, then the file, then its profile, then the panel, then the environment", async () => {
    const store = memorySettings();
    const env: Record<string, string> = {};
    const s = new Settings(store, testVault(), env, toml(FILE));
    expect([s.get("MAX_TASK_STEPS"), s.source("MAX_TASK_STEPS")]).toEqual([32, "default"]);
    expect([s.get("MAX_AGENT_STEPS"), s.source("MAX_AGENT_STEPS")]).toEqual([10, "file"]);

    s.useConfig(toml(FILE, { ALLAY_PROFILE: "prod" }));
    expect([s.get("MAX_AGENT_STEPS"), s.source("MAX_AGENT_STEPS")]).toEqual([20, "file"]);

    expect((await s.update({ MAX_AGENT_STEPS: 30 }, 0, "owner")).ok).toBe(true);
    expect([s.get("MAX_AGENT_STEPS"), s.source("MAX_AGENT_STEPS")]).toEqual([30, "stored"]);

    env.MAX_AGENT_STEPS = "40";
    expect([s.get("MAX_AGENT_STEPS"), s.source("MAX_AGENT_STEPS")]).toEqual([40, "env"]);
    expect((await s.update({ MAX_AGENT_STEPS: 31 }, 1, "owner")).ok).toBe(false);

    // Clearing the panel's value goes back to the file's, which the panel shows as the default.
    delete env.MAX_AGENT_STEPS;
    expect((await s.update({ MAX_AGENT_STEPS: null }, 1, "owner")).ok).toBe(true);
    expect(s.get("MAX_AGENT_STEPS")).toBe(20);
    const field = s.view().fields.find((f) => f.key === "MAX_AGENT_STEPS") as { default: unknown; source: string };
    expect(field).toMatchObject({ default: 20, source: "file" });
    expect(s.view().config).toEqual({ origin: "ALLAY_CONFIG_TOML", profile: "prod" });
  });

  test("startup values: the variable, then the file, then the default; never the panel", () => {
    const env: Record<string, string> = {};
    const s = new Settings(memorySettings(), testVault(), env, toml('[server]\nport = 4000\nselfhosted = true\n[database]\nname = "allay"'));
    expect([s.startup("PORT"), s.startup("SELFHOSTED"), s.startup("MONGODB_DATABASE"), s.startup("HOST")]).toEqual([4000, true, "allay", "0.0.0.0"]);
    env.PORT = "5000";
    expect(s.startup("PORT")).toBe(5000);
  });

  test("MONGODB_PASSWORD goes into an address that names a user without one", () => {
    settings.useConfig(toml('[database]\nuri = "mongodb://allay@mongo:27017/?authSource=admin"\npassword = "p@ss:w/rd"'));
    expect(mongoUri()).toBe("mongodb://allay:p%40ss%3Aw%2Frd@mongo:27017/?authSource=admin");
    settings.useConfig(toml('[database]\nuri = "mongodb://allay:kept@mongo:27017/"\npassword = "other"'));
    expect(mongoUri()).toBe("mongodb://allay:kept@mongo:27017/");
  });
});

describe("older names", () => {
  test("POLAR_SANDBOX still picks the sandbox, from the environment or the panel, with a warning", () => {
    expect(new Settings(memorySettings(), testVault(), { POLAR_SANDBOX: "1" }).get("POLAR_MODE")).toBe("sandbox");
    expect(new Settings(memorySettings(), testVault(), { POLAR_SANDBOX: "0" }).get("POLAR_MODE")).toBe("live");
    expect(new Settings(memorySettings(), testVault(), { POLAR_MODE: "live", POLAR_SANDBOX: "1" }).get("POLAR_MODE")).toBe("live");
    expect(new Settings(memorySettings(), testVault(), {}).get("POLAR_MODE")).toBe("live");
    expect(deprecations({ POLAR_SANDBOX: "1", MAX_MESSAGES: "10", SYSTEM_MESSAGE_RU: "x" }, DEPRECATED)).toEqual([
      "POLAR_SANDBOX is deprecated: use POLAR_MODE=sandbox (payments.polar.mode)",
      "MAX_MESSAGES is no longer read: remove it",
      "SYSTEM_MESSAGE is no longer read: remove it",
    ]);
  });

  test("a stored POLAR_SANDBOX reads as POLAR_MODE", async () => {
    const store = memorySettings();
    await store.save({ version: 1, values: { POLAR_SANDBOX: true }, secrets: {} }, 0);
    const s = new Settings(store, testVault(), {});
    await s.reload();
    expect([s.get("POLAR_MODE"), s.source("POLAR_MODE")]).toEqual(["sandbox", "stored"]);
  });
});

const CUSTOM = `
[plans.month]
sale = false

[plans.year.polar]
product = "22222222-2222-4222-8222-222222222222"

[plans.pro_month]
days = 30
budget = 15
renews = true
questions = 3000
name = { en = "Pro month", ru = "Pro на месяц" }
stars = { price = 2500 }
polar = { price = 35, product = "44444444-4444-4444-8444-444444444444" }

[plans.pro_quarter]
days = 90
budget = 40
cap = 15
renews = true
stars = { price = 6000 }

[plans.solo_plus]
kind = "solo"
days = 30
budget = 3
polar = { price = 9, product = "55555555-5555-4555-8555-555555555555" }
`;

describe("plans in allay.toml", () => {
  test("plans of your own sit beside the built-in ones, sold by the providers whose part they have", () => {
    settings.useConfig(toml(CUSTOM));
    const pro = planOf("pro_month")!;
    expect(pro).toMatchObject({ kind: "server", days: 30, budget: 15, stars: 2500, eur: 35, subscription: true, custom: true, sale: true, questions: 3000 });
    expect(pro.names).toEqual({ en: "Pro month", ru: "Pro на месяц" });
    expect(plans("server").map((p) => p.id)).toEqual(["week", "year", "advanced_month", "advanced_year", "pro_month", "pro_quarter"]);
    expect(starPlans("server").map((p) => p.id)).toEqual(["week", "year", "advanced_month", "advanced_year", "pro_month", "pro_quarter"]);
    expect(cardPlans("server").map((p) => p.id)).toEqual(["year", "advanced_month", "advanced_year", "pro_month"]);
    expect(cardPlans("solo").map((p) => p.id)).toContain("solo_plus");
    expect(planOfProduct("44444444-4444-4444-8444-444444444444")).toBe("pro_month");
    expect(planOfProduct("22222222-2222-4222-8222-222222222222")).toBe("year");
  });

  test("Telegram renews only 30 days, so a longer plan is bought once in Stars; a cap works as a year's", () => {
    settings.useConfig(toml(CUSTOM));
    expect(planOf("pro_quarter")).toMatchObject({ subscription: false, cap: 15, eur: null });
  });

  test("a plan off sale still reads, so what was bought renews", () => {
    settings.useConfig(toml(CUSTOM));
    expect(planOf("month")).toMatchObject({ sale: false, stars: 500 });
    expect(plans("server").some((p) => p.id === "month")).toBe(false);
  });

  test("a plan's own keys are checked, and a built-in plan's code stays as it is", () => {
    expect(() => toml("[plans.pro]\nbudget = 5")).toThrow("plans.pro.days: a plan of your own needs it");
    expect(() => toml("[plans.pro]\ndays = 30\nbudget = 5\nprice = 3")).toThrow("plans.pro.price: unknown key");
    expect(() => toml("[plans.pro]\ndays = 30\nbudget = 5\npolar = { price = 3, product = \"nope\" }")).toThrow("plans.pro.polar.product: must be a UUID");
    expect(() => toml("[plans.Pro]\ndays = 30\nbudget = 5")).toThrow("a plan's id");
    expect(() => toml("[plans.infinity]\ndays = 30\nbudget = 5")).toThrow("neither infinity nor topup");
    expect(() => toml("[plans.topup]\ndays = 30\nbudget = 5")).toThrow("neither infinity nor topup");
    expect(() => toml("[plans.month]\ndays = 31")).toThrow("plans.month.days: a built-in plan's days is fixed");
    expect(() => toml("[plans.pro]\ndays = 30.5\nbudget = 5")).toThrow("whole number");
    expect(() => toml("[plans.pro]\ndays = 30\nbudget = 5\nname = { english = \"x\" }")).toThrow("a table of languages");
    expect(toml("[plans.month.stars]\nprice = 450").tree).toEqual({ plans: { month: { stars: { price: 450 } } } });
  });

  test("a built-in plan's prices from the file are its settings, under the panel and the environment", () => {
    settings.useConfig(toml("[plans.month]\nbudget = 4\n[plans.month.stars]\nprice = 450"));
    expect(planOf("month")).toMatchObject({ stars: 450, budget: 4 });
    expect(settings.source("PLAN_MONTH_STARS")).toBe("file");
  });
});

describe("ways of paying", () => {
  test("PAYMENT_PROVIDERS picks who sells; empty is everyone set up, as before", () => {
    expect(chosenProviders()).toBeUndefined();
    expect(sells("stars") && sells("polar")).toBe(true);
    settings.useConfig(toml('[payments]\nproviders = ["polar"]'));
    expect([sells("stars"), sells("polar")]).toEqual([false, true]);
    settings.useConfig(toml("[payments]\nproviders = []"));
    expect([sells("stars"), sells("polar")]).toEqual([false, false]);
  });

  test("an unknown provider, or one without its keys, is a warning at start", () => {
    const kept = process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_BOT_TOKEN;
    try {
      settings.useConfig(toml('[payments]\nproviders = ["stars", "paypal"]'));
      expect(providerProblems()).toEqual(["PAYMENT_PROVIDERS names stars, but its keys aren't set, so it sells nothing", "PAYMENT_PROVIDERS names paypal, which isn't a way of paying (stars, polar)"]);
    } finally {
      if (kept !== undefined) process.env.TELEGRAM_BOT_TOKEN = kept;
    }
  });
});

describe("allay.example.toml", () => {
  test("holds for the base and every profile", async () => {
    const text = await Bun.file(new URL("../allay.example.toml", import.meta.url)).text();
    const profiles = Object.keys((Bun.TOML.parse(text) as { profiles: Record<string, unknown> }).profiles);
    expect(profiles.length).toBeGreaterThan(0);
    for (const profile of [undefined, ...profiles]) {
      const env: Record<string, string> = profile ? { ALLAY_PROFILE: profile } : {};
      const config = toml(text, env);
      expect(() => new Settings(memorySettings(), testVault(), env, config)).not.toThrow();
    }
  });
});

describe("ALLAY__ variables on plans", () => {
  const FILE = `
[plans.pro_month]
days = 30
budget = 15
renews = true
[plans.pro_month.polar]
price = 35
product = "44444444-4444-4444-8444-444444444444"
`;

  test("change one key of a plan the file declares, typed as the file would hold it", () => {
    const config = toml(FILE, { ALLAY__PLANS__PRO_MONTH__SALE: "false", ALLAY__PLANS__PRO_MONTH__QUESTIONS: "3000" });
    expect(config.envTree).toEqual({ plans: { pro_month: { sale: false, questions: 3000 } } });
  });

  test("still can't make half a plan", () => {
    expect(() => toml(FILE, { ALLAY__PLANS__TINY__SALE: "false" })).toThrow("plans.tiny.days");
    expect(() => toml(FILE, { ALLAY__PLANS__PRO_MONTH__SALE: "maybe" })).toThrow("plans.pro_month.sale");
  });
});

describe("the config command's hash", () => {
  const hash = async (input: string) => {
    const child = Bun.spawn(["bun", `${import.meta.dir}/../src/application/config.ts`, "hash"], { stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
    return { code: await child.exited, out: (await new Response(child.stdout).text()).trim(), err: await new Response(child.stderr).text() };
  };

  test("prints an argon2id hash of the password piped in, which signs in as ADMIN_PASSWORD_HASH", async () => {
    const made = await hash("a long password\n");
    expect(made.code).toBe(0);
    expect(made.out).toStartWith("$argon2id$");
    expect(await Bun.password.verify("a long password", made.out)).toBe(true);
    expect(envAdminOf({ ADMIN_USERNAME: "root", ADMIN_PASSWORD_HASH: made.out })).toBeDefined();
  });

  test("refuses a password the panel wouldn't take", async () => {
    const short = await hash("short\n");
    expect(short.code).toBe(1);
    expect(short.out).toBe("");
  });
});
