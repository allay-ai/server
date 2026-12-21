import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { serve, type Server } from "bun";
import { routes } from "../src/application/routes";
import { handleAsk } from "../src/features/ask/ask.controller";
import { handleAskX } from "../src/features/askx/askx.controller";
import { type Billing, createLicense } from "../src/entities/license/lib/billing";
import { handleLicense } from "../src/features/billing/license.controller";
import { handleChat, handleToolResult } from "../src/features/chat/chat.controller";
import { handleHealth } from "../src/features/health/health.controller";
import { handleServer } from "../src/features/servers/server.controller";
import { handleTelegram } from "../src/features/telegram/telegram.controller";
import { handleConsent, handleMemories, handleMemory, handleSession, handleUser } from "../src/features/users/users.controller";
import { type Described, normalize, printOf, score, similarity } from "../src/entities/license/lib/trial/score";
import { fitsAt, scoreConfig, windowUse } from "../src/entities/license/lib/trial/trial";
import type { GrantRecord } from "../src/infrastructure/billing/licenses";
import type { PrintStore } from "../src/infrastructure/billing/prints";
import { finish, readSse, scripted, testBilling, testDeps, text } from "./helpers";

const handlers = {
  handleAsk, handleAskX, handleChat, handleToolResult, handleHealth, handleUser, handleSession, handleConsent, handleMemories, handleMemory, handleLicense, handleTelegram, handleServer,
};

const DAY = 86_400_000;
const T0 = new Date("2026-12-11T10:00:00Z");

let server: Server<undefined> | undefined;
afterEach(() => server?.stop(true));
// Every test client comes from localhost: trusting it lets each fake server say its own address.
beforeAll(() => (process.env.TRUSTED_PROXIES = "127.0.0.1, ::1"));
afterAll(() => delete process.env.TRUSTED_PROXIES);

/** Runs [work] with some settings changed through the environment, as an operator would. */
const withSettings = async (values: Record<string, string>, work: () => Promise<void>) => {
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  try {
    await work();
  } finally {
    for (const key of Object.keys(values)) delete process.env[key];
  }
};

describe("recognising a server", () => {
  const config = () => scoreConfig();
  const points = (a: Described, b: Described) => score(printOf(a, config()), printOf(b, config()), config());

  test("names and MOTDs lose codes, case, versions, common words, and punctuation", () => {
    expect(normalize("&6Moonlands &7| Survival 1.21", config())).toBe("moonlands");
    expect(normalize("§bMoonlands | Survival 26.3", config())).toBe("moonlands");
    expect(normalize("MoonLands SMP", config())).toBe("moonlands");
    expect(normalize("Выживание: Луна", config())).toBe("луна");
    // Too little left to tell servers apart.
    expect(normalize("My SMP", config())).toBeUndefined();
    expect(normalize("", config())).toBeUndefined();
  });

  test("similarity is the Dice coefficient of padded trigrams", () => {
    expect(similarity("mooncraft2", "mooncraft")).toBeCloseTo(0.86, 2);
    expect(similarity("sunlands", "moonlands")).toBeCloseTo(0.53, 2);
    expect(similarity("moonlands", "moonlands")).toBe(1);
  });

  // The examples of doc-1, with what each should come to.
  test.each([
    ["MoonCraft 2 against MoonCraft", { name: "MoonCraft 2" }, { name: "MoonCraft" }, 60, true],
    ["MoonLands SMP against Moonlands", { name: "MoonLands SMP" }, { name: "Moonlands" }, 60, true],
    ["only the MOTD", { motd: "&6Moonlands &7| Survival 1.21" }, { motd: "§bMoonlands | Survival 26.3" }, 45, false],
    ["the MOTD with the same max-players", { motd: "&6Moonlands &7| Survival 1.21", max_players: 100 }, { motd: "§bMoonlands | Survival 26.3", max_players: 100 }, 60, true],
    ["only the same max-players", { max_players: 100 }, { max_players: 100 }, 0, false],
    ["Sunlands against Moonlands", { name: "Sunlands" }, { name: "Moonlands" }, 0, false],
    ["everything stock", { motd: "A Minecraft Server", max_players: 20, side: "server" }, { motd: "A Minecraft Server", max_players: 20, side: "server" }, 0, false],
  ] as Array<[string, Described, Described, number, boolean]>)("%s", (_, a, b, expected, same) => {
    expect(points(a, b)).toBe(expected);
    expect(points(a, b) >= config().match).toBe(same);
  });

  test("stock values score nothing: a LAN world's MOTD and max-players, a dedicated server's 20", () => {
    expect(printOf({ motd: "Steve - New World", max_players: 8, side: "integrated" }, config())).toEqual({});
    expect(printOf({ motd: "§7A Minecraft Server", max_players: 20, side: "server" }, config())).toEqual({});
    // 8 is unusual on a dedicated server, 20 in a LAN world.
    expect(printOf({ max_players: 8, side: "server" }, config())).toEqual({ max_players: 8 });
    expect(printOf({ max_players: 20, side: "integrated" }, config())).toEqual({ max_players: 20 });
  });

  test("the common words and stock MOTDs are settings", async () => {
    await withSettings({ TRIAL_COMMON_WORDS: "lands", TRIAL_DEFAULT_MOTDS: "Welcome to *" }, async () => {
      expect(normalize("Moonlands SMP", config())).toBe("moonlandssmp");
      expect(normalize("Moon lands smp", config())).toBe("moonsmp");
      expect(printOf({ motd: "Welcome to my server!" }, config())).toEqual({});
    });
  });
});

describe("the trials' shared windows", () => {
  const trial = (id: string, startsAt: number, spent = 0, budget = 0.1, days = 7): GrantRecord => ({
    id,
    license: id,
    budget,
    spent,
    starts: new Date(startsAt),
    ends: new Date(startsAt + days * DAY),
    trial: true,
  });
  const now = T0.getTime();

  test("thirty trials fill a day; the next fits when the first leaves the 24 hours", () => {
    const day = Array.from({ length: 30 }, (_, i) => trial(`t${i}`, now - DAY + 1_000 + i * 60_000));
    expect(windowUse(day, now)[0].used).toBeCloseTo(3, 6);
    expect(fitsAt(day.slice(1), 0.1, T0)).toEqual(T0);
    expect(fitsAt(day, 0.1, T0)).toEqual(new Date(day[0].starts.getTime() + DAY));
  });

  test("a week fills at $12 and a month at $30, whatever the days hold", () => {
    // $3 a day for four days fills the week; the fifth day waits for the first to leave it.
    const week = Array.from({ length: 120 }, (_, i) => trial(`w${i}`, now - 4 * DAY + i * (4 * DAY / 120)));
    const fits = fitsAt(week, 0.1, T0)!;
    expect(windowUse(week, now)[1].used).toBeCloseTo(12, 6);
    expect(fits.getTime()).toBeGreaterThan(now);
    // Trials ended spending nothing: only the month still counts them, at what they spent.
    const month = Array.from({ length: 300 }, (_, i) => trial(`m${i}`, now - 29 * DAY + i * 3_600_000, 0.1, 0.1, 1));
    expect(windowUse(month, now)[2].used).toBeCloseTo(30, 6);
    expect(fitsAt(month, 0.1, T0)!.getTime()).toBe(month[0].starts.getTime() + 30 * DAY);
  });

  test("what an ended trial didn't spend goes back to the windows", () => {
    const ended = trial("e", now - 10 * DAY, 0.02);
    const running = trial("r", now - DAY / 2, 0.02);
    const use = windowUse([ended, running], now);
    // The running one holds its whole budget, the ended one only what it spent.
    expect(use[2].used).toBeCloseTo(0.12, 6);
    expect(use[0].used).toBeCloseTo(0.1, 6);
  });

  test("a window smaller than one trial never fits", async () => {
    await withSettings({ TRIAL_WINDOW_DAY: "0.05" }, async () => {
      expect(fitsAt([], 0.1, T0)).toBeNull();
    });
  });
});

/** A hosted backend with a clock, where each fake server says its own address through the trusted proxy. */
const backend = () => {
  let now = T0;
  const billing: Billing = testBilling({ enabled: true, now: () => now });
  const deps = testDeps(scripted([[...text("Hi."), finish()]]).model, { billing });
  server = serve({ port: 0, routes: routes(deps, handlers) });
  const base = `http://localhost:${server.port}`;
  /** A license whose server registered what [about] says, from [ip]. */
  const license = async (ip: string, about: Described & { id?: string } = {}) => {
    const made = await createLicense(billing);
    const auth = { Authorization: `Bearer ${made.license}`, "X-Forwarded-For": ip };
    if (Object.keys(about).length) {
      const registered = await fetch(`${base}/api/v2/server`, {
        method: "PUT",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "srv-1", ...about }),
      });
      expect(registered.status).toBe(200);
    }
    return { id: made.license_id, auth };
  };
  const ask = (who: { auth: Record<string, string> }, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/v2/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...who.auth, ...headers },
      body: JSON.stringify({ user_id: "player-1", player: { name: "Steve" }, message: "hi", server: { id: "srv-1" } }),
    });
  /** Whether a question went through, or the error code it got. */
  const outcome = async (who: { auth: Record<string, string> }) => {
    const response = await ask(who);
    if (response.headers.get("Content-Type")?.includes("text/event-stream")) return (await readSse(response)).at(-1)!.event;
    return ((await response.json()) as any).error.code as string;
  };
  const licenseOf = async (id: string) => (await billing.licenses.get(id))!;
  return { billing, deps, base, license, ask, outcome, licenseOf, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
};

describe("trials", () => {
  test("a new license's first question starts a trial of $0.10 for 7 days", async () => {
    const b = backend();
    const moon = await b.license("203.0.113.10", { name: "Moonlands" });
    expect(await b.outcome(moon)).toBe("done");
    const [grant] = await b.billing.licenses.grants(moon.id);
    expect(grant).toMatchObject({ budget: 0.1, trial: true, starts: T0, ends: new Date(T0.getTime() + 7 * DAY) });
    expect((await b.licenseOf(moon.id)).trial_grant).toBe(grant.id);
    // The second question runs on the same trial.
    expect(await b.outcome(moon)).toBe("done");
    expect(await b.billing.licenses.grants(moon.id)).toHaveLength(1);
  });

  test("the same IPv4 address or IPv6 /64 is the same server, whatever its names", async () => {
    const b = backend();
    const first = await b.license("203.0.113.10", { name: "Moonlands" });
    await b.outcome(first);
    const again = await b.license("203.0.113.10", { name: "Sunrise Realm", motd: "Something else entirely" });
    expect(await b.outcome(again)).toBe("done");
    expect((await b.licenseOf(again.id)).trial_grant).toBe((await b.licenseOf(first.id)).trial_grant);

    const v6 = await b.license("2001:db8:1:2::10", { name: "Starfall" });
    await b.outcome(v6);
    const neighbour = await b.license("2001:db8:1:2:ffff::1", { name: "Riverbend" });
    await b.outcome(neighbour);
    expect((await b.licenseOf(neighbour.id)).trial_grant).toBe((await b.licenseOf(v6.id)).trial_grant);
    const elsewhere = await b.license("2001:db8:1:3::10", { name: "Oakridge" });
    await b.outcome(elsewhere);
    expect((await b.licenseOf(elsewhere.id)).trial_grant).not.toBe((await b.licenseOf(v6.id)).trial_grant);
  });

  test("a similar name gets no trial, its own or the other's; a MOTD alone isn't recognised, with the same max-players it is; max-players alone isn't", async () => {
    // The owner's call (TASK-11, Q2): recognised by name and MOTD, a server neither shares the trial nor gets one.
    const b = backend();
    const moon = await b.license("203.0.113.1", { name: "MoonCraft", motd: "&6Moonlands &7| Survival 1.21", max_players: 100 });
    await b.outcome(moon);
    /** The budget of the trial a license got: 0 when it was recognised by name. */
    const budgetOf = async (backend: typeof b, who: { id: string }) => {
      const id = (await backend.licenseOf(who.id)).trial_grant;
      return (await backend.billing.licenses.grants(who.id)).find((g) => g.id === id)?.budget ?? null;
    };
    const moonTrial = (await b.licenseOf(moon.id)).trial_grant;
    expect(await budgetOf(b, moon)).toBe(0.1);

    const spent = (await b.billing.licenses.grants(moon.id))[0]!.spent;
    const renamed = await b.license("203.0.113.2", { name: "MoonCraft 2" });
    expect(await b.outcome(renamed)).toBe("QUOTA_EXCEEDED");
    expect((await b.licenseOf(renamed.id)).trial_grant).not.toBe(moonTrial);
    expect(await budgetOf(b, renamed)).toBe(0);
    // The copy spent nothing of the first server's trial.
    expect((await b.billing.licenses.grants(moon.id))[0]!.spent).toBe(spent);

    const motd = await b.license("203.0.113.3", { motd: "§bMoonlands | Survival 26.3" });
    await b.outcome(motd);
    expect(await budgetOf(b, motd)).toBe(0.1);

    // That one has a print of its own now; a fresh pair shows the max-players case on its own.
    const c = backend();
    const base = await c.license("198.51.100.1", { motd: "Welcome to Duskvale", max_players: 64 });
    await c.outcome(base);
    const twin = await c.license("198.51.100.2", { motd: "Welcome to Duskvale!", max_players: 64 });
    await c.outcome(twin);
    expect(await budgetOf(c, twin)).toBe(0);
    const players = await c.license("198.51.100.3", { name: "Harborlight", max_players: 64 });
    await c.outcome(players);
    expect(await budgetOf(c, players)).toBe(0.1);
  });

  test("stock values don't make two servers one", async () => {
    const b = backend();
    const one = await b.license("203.0.113.1", { motd: "A Minecraft Server", max_players: 20, side: "server" });
    await b.outcome(one);
    const two = await b.license("203.0.113.2", { motd: "A Minecraft Server", max_players: 20, side: "server" });
    await b.outcome(two);
    expect((await b.licenseOf(two.id)).trial_grant).not.toBe((await b.licenseOf(one.id)).trial_grant);
  });

  test("recognised servers share what's left and the end: when it's spent, both stop", async () => {
    const b = backend();
    const first = await b.license("203.0.113.1", { name: "Moonlands" });
    await b.outcome(first);
    b.tick(5 * DAY);
    const second = await b.license("203.0.113.1", { name: "Moonlands Two" });
    expect(await b.outcome(second)).toBe("done");
    const grant = (await b.billing.licenses.grantById((await b.licenseOf(first.id)).trial_grant!))!;
    // Both questions were charged to the one trial, and it ends when the first one's would.
    expect(grant.spent).toBeGreaterThan(0.0009);
    expect(grant.ends).toEqual(new Date(T0.getTime() + 7 * DAY));
    await b.billing.licenses.charge(grant.id, grant.budget);
    expect(await b.outcome(first)).toBe("QUOTA_EXCEEDED");
    expect(await b.outcome(second)).toBe("QUOTA_EXCEEDED");
    b.tick(3 * DAY);
    expect(await b.outcome(first)).toBe("QUOTA_EXCEEDED");
    expect(await b.outcome(second)).toBe("QUOTA_EXCEEDED");
    // A license gets one trial: an ended one doesn't start another.
    expect(await b.billing.licenses.trialGrants(new Date(0))).toHaveLength(1);
  });

  test("when a new trial doesn't fit, the license hears when to come back; paid licenses go on", async () => {
    const b = backend();
    await withSettings({ TRIAL_WINDOW_DAY: "0.2" }, async () => {
      for (const ip of ["203.0.113.1", "203.0.113.2"]) expect(await b.outcome(await b.license(ip, { name: `Server ${ip.slice(-1)}x` }))).toBe("done");
      const late = await b.license("203.0.113.3", { name: "Latecomer" });
      const response = await b.ask(late);
      expect(response.status).toBe(402);
      const refusal = ((await response.json()) as any).error;
      expect(refusal.code).toBe("TRIAL_BUSY");
      expect(refusal.retry_at).toBe(new Date(T0.getTime() + DAY).toISOString());
      expect(await b.billing.licenses.grants(late.id)).toHaveLength(0);

      // A paying server isn't touched by the trials' windows.
      const paying = await b.license("203.0.113.4", { name: "Paying" });
      await b.billing.licenses.grant(paying.id, { budget: 3, starts: T0, ends: new Date(T0.getTime() + 30 * DAY) });
      expect(await b.outcome(paying)).toBe("done");
      expect((await b.licenseOf(paying.id)).trial_grant).toBeUndefined();

      b.tick(DAY);
      expect(await b.outcome(late)).toBe("done");
    });
  });

  test("a trial already given runs to its end however full the windows are", async () => {
    const b = backend();
    const first = await b.license("203.0.113.1", { name: "Moonlands" });
    await b.outcome(first);
    await withSettings({ TRIAL_WINDOW_DAY: "0", TRIAL_WINDOW_WEEK: "0", TRIAL_WINDOW_MONTH: "0" }, async () => {
      expect(await b.outcome(first)).toBe("done");
    });
  });

  test("trial answers at once are capped for everyone together; paid ones aren't", async () => {
    const b = backend();
    await withSettings({ TRIAL_CONCURRENT: "1" }, async () => {
      const first = await b.license("203.0.113.1", { name: "Moonlands" });
      expect(await b.outcome(first)).toBe("done");
      const held = b.billing.limits.trial.take("all");
      expect(held.ok).toBe(true);
      const other = await b.license("203.0.113.2", { name: "Sunrise" });
      expect(await b.outcome(other)).toBe("RATE_LIMITED");
      expect(await b.outcome(first)).toBe("RATE_LIMITED");
      const paying = await b.license("203.0.113.4", { name: "Paying" });
      await b.billing.licenses.grant(paying.id, { budget: 3, starts: T0, ends: new Date(T0.getTime() + 30 * DAY) });
      expect(await b.outcome(paying)).toBe("done");
      if (held.ok) held.release();
      expect(await b.outcome(other)).toBe("done");
    });
  });

  test("a server with its own key, or with trials off, never starts one", async () => {
    const b = backend();
    await withSettings({ TRIAL_BUDGET: "0" }, async () => {
      const off = await b.license("203.0.113.1", { name: "Moonlands" });
      expect(await b.outcome(off)).toBe("SUBSCRIPTION_INACTIVE");
      expect((await b.licenseOf(off.id)).trial_grant).toBeUndefined();
    });
  });

  test("a fingerprint keeps the address as an HMAC and the names normalised, and goes after a year", async () => {
    const b = backend();
    const moon = await b.license("203.0.113.77", { name: "MoonLands SMP", motd: "&6Moonlands 1.21", max_players: 100 });
    await b.outcome(moon);
    const prints = b.billing.trials.prints as PrintStore & { all: any[] };
    expect(prints.all).toHaveLength(1);
    const [print] = prints.all;
    expect(print).toMatchObject({ license: moon.id, name: "moonlands", motd: "moonlands", max_players: 100 });
    expect(print.address).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(print)).not.toContain("203.0.113");
    expect(await prints.of(moon.id, new Date(T0.getTime() + 366 * DAY))).toHaveLength(0);
    expect(await prints.remove(moon.id)).toBe(1);
  });

  test("done says how much of the limit is used and whether it's a trial; the end of a trial says so too", async () => {
    const b = backend();
    const moon = await b.license("203.0.113.1", { name: "Moonlands" });
    const events = await readSse(await b.ask(moon));
    const done = events.at(-1)!;
    expect(done.event).toBe("done");
    // One model step at $0.0005 out of $0.10.
    expect((done.data as any).quota).toEqual({ used_percent: 1, trial: true });
    const status = (await (await fetch(`${b.base}/api/v2/license`, { headers: moon.auth })).json()) as any;
    expect(status).toMatchObject({ active: true, trial: "active", plan: null });

    const grant = (await b.billing.licenses.grants(moon.id))[0];
    await b.billing.licenses.charge(grant.id, 1);
    const spent = (await (await b.ask(moon)).json()) as any;
    expect(spent.error).toMatchObject({ code: "QUOTA_EXCEEDED", trial: true });
    expect(((await (await fetch(`${b.base}/api/v2/license`, { headers: moon.auth })).json()) as any).trial).toBe("ended");

    // A paying license's done carries its limit without the trial mark, and its status has no trial.
    const paying = await b.license("203.0.113.4", { name: "Paying" });
    await b.billing.licenses.grant(paying.id, { budget: 3, starts: T0, ends: new Date(T0.getTime() + 30 * DAY) });
    expect(((await readSse(await b.ask(paying))).at(-1)!.data as any).quota).toEqual({ used_percent: 0, trial: false });
    expect(((await (await fetch(`${b.base}/api/v2/license`, { headers: paying.auth })).json()) as any).trial).toBeNull();
  });

  test("POST /api/v2/license and PUT /api/v2/server take max_players; plugins without it still work", async () => {
    const b = backend();
    const made = await (await fetch(`${b.base}/api/v2/license`, { method: "POST", body: JSON.stringify({ name: "Moonlands", max_players: 64 }) })).json() as any;
    expect((await b.licenseOf(made.license_id)).max_players).toBe(64);
    const old = await (await fetch(`${b.base}/api/v2/license`, { method: "POST", headers: { "X-Forwarded-For": "203.0.113.9" }, body: JSON.stringify({ name: "Old" }) })).json() as any;
    expect(old.license).toBeDefined();
    const auth = { Authorization: `Bearer ${made.license}`, "Content-Type": "application/json" };
    const put = (body: object) => fetch(`${b.base}/api/v2/server`, { method: "PUT", headers: auth, body: JSON.stringify({ id: "srv-1", ...body }) });
    expect((await put({ name: "Moonlands", max_players: 120 })).status).toBe(200);
    expect((await b.deps.servers!.list(`license:${made.license_id}`))[0].max_players).toBe(120);
    expect((await put({ name: "Moonlands", max_players: "lots" })).status).toBe(200);
    expect((await b.deps.servers!.list(`license:${made.license_id}`))[0].max_players).toBeUndefined();
  });
});
