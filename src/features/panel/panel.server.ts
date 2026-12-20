import { z } from "zod";
import type { AllayDeps } from "../../agent/allay";
import { windowsOf } from "../../infrastructure/billing/licenses";
import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { type KnownPlayer, NAME_SEARCH } from "../../infrastructure/privacy/players";
import { PSEUDONYM } from "../../infrastructure/privacy/pseudonyms";
import type { RunRecord, TenantDay } from "../../infrastructure/runs/runs";
import { record } from "../../entities/admin/lib/admin";
import { body, error } from "../admin/admin.http";
import { headKey, headOf } from "../admin/heads";
import { licenseName, statusOf } from "../../entities/license/lib/billing";
import { kindOf, usable } from "../../entities/license/lib/plans";
import { findPlayer } from "../users/privacy";
import { issuerOf } from "./panel";
import type { PanelContext, PanelRoute } from "./panel.http";
import { issuerView } from "./panel.routes";

/**
 * The server panel's view of its own server (since 7.0, TASK-2.4, decision-2): usage, servers, players, bans, the
 * context of a server and of a player, sessions, and the journal. The tenant comes from the session only, and every
 * store is asked for that tenant alone; the license's plan and payments live in `/api/panel/billing`. Numbers and names
 * only, never what anyone asked, what Allay answered, what a tool got or gave, or what Allay remembers.
 *
 * Reading is for the server's operators, `full` and `view`; a payer from the bot never sees players. Blocking,
 * unblocking, and clearing a context take `full`, and each goes to the tenant's journal. Erasing a player's data isn't
 * here: that stays with the player (`/allay forget`) and allay.chat's operators. A license's money shows as a share of
 * its limit, a server's own key (BYOK) in dollars, since that's the owner's own spending (decision-2).
 */

const DAY = 86_400_000;
/** How far back the usage page reaches, in days. */
export const USAGE_RANGES = [7, 30, 90] as const;

const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/**
 * Dollars the license may spend in the windows open now, the base its spending is a share of: a capped year's 30 days,
 * else the whole budget, the trial's too; top-ups aside. Null when nothing is open.
 */
const limitOf = async (deps: AllayDeps, license: LicenseRecord) => {
  const windows = await windowsOf(deps.billing.licenses, license);
  const own = usable(windows, deps.billing.now()).filter((g) => !g.topup);
  const limit = own.reduce((sum, g) => sum + (g.cap ?? g.budget), 0);
  return limit > 0 ? limit : null;
};

/** A license's dollars as a share of its limit, to a tenth of a percent; null without a limit to compare with. */
const shareOf = (usd: number, limit: number | null) => (limit ? round((usd / limit) * 100, 1) : null);

/** The money of a day or a model: a share of the license's limit, and the server's own key's dollars. */
const spendOf = (cost: Partial<Record<RunRecord["payer"], number>>, limit: number | null) => ({
  limit_percent: cost.license ? shareOf(cost.license, limit) : 0,
  byok_usd: round(cost.byok ?? 0, 6),
});

/** Every day from [from] to today, the quiet ones with zeros, so a chart has no gaps. */
const everyDay = (days: TenantDay[], from: Date, now: Date) => {
  const found = new Map(days.map((d) => [d.day, d]));
  const out: TenantDay[] = [];
  for (let at = Date.parse(`${dayOf(from)}T00:00:00Z`); at <= now.getTime(); at += DAY) {
    const day = dayOf(new Date(at));
    out.push(found.get(day) ?? { day, questions: 0, errors: 0, cancelled: 0, searches: 0, cost: { license: 0, byok: 0, self: 0 }, models: [], tools: [] });
  }
  return out;
};

/** The start of the day [days] days back, today counted, in UTC. */
const since = (now: Date, days: number) => new Date(Date.parse(`${dayOf(now)}T00:00:00Z`) - (days - 1) * DAY);

/** Who each pseudonym is on this tenant: the directory's name and operator flag; nobody for a private player. */
const namesOf = async (deps: AllayDeps, tenant: string, pseudonyms: string[]) => {
  const known = (await deps.players?.of(pseudonyms.filter((p) => PSEUDONYM.test(p)))) ?? new Map<string, KnownPlayer[]>();
  return (id: string) => {
    const entry = (known.get(id) ?? []).find((e) => e.tenant === tenant);
    return entry ? { name: entry.name, op: entry.op ?? null } : null;
  };
};

/** A pseudonym of this tenant's: one that asked here, or one blocked here; anything else is nobody's here. */
const playerHere = async (deps: AllayDeps, tenant: string, id: string) => {
  if (!PSEUDONYM.test(id)) return false;
  if (await deps.bans.has(tenant, id)) return true;
  return ((await deps.runs?.tenantsOf(id)) ?? []).includes(tenant);
};

const NO_PLAYER = () => error(404, "NOT_FOUND", "No such player on this server");

/** A run as numbers, without its dollars unless the server's own key paid them. */
const runView = (run: RunRecord, serverName: (run: RunRecord) => string | null) => ({
  id: run.id,
  at: run.at.toISOString(),
  kind: run.kind,
  payer: run.payer,
  server_id: run.server_id ?? null,
  server_name: serverName(run),
  model: run.model,
  steps: run.steps,
  tools: run.tools.map((t) => ({ name: t.name, ok: t.ok, ...(t.code ? { code: t.code } : {}) })),
  searches: run.searches,
  duration_ms: run.duration_ms,
  result: run.result,
  error_code: run.error_code ?? null,
  ...(run.payer === "byok" ? { cost_usd: run.cost } : {}),
});

const limitParam = (url: URL, max = 100) => Math.min(max, Math.max(1, Number(url.searchParams.get("limit")) || 50));

const contextSchema = z.object({ server_id: z.string().trim().min(1).max(64).optional() }).strict();

/** Every request to these routes has a session and its license; the router checked both. */
const tenantOf = (ctx: PanelContext) => ctx.session!.tenant;

export const serverRoutes: PanelRoute[] = [
  {
    // The first page: the server, how its plan stands as a share, and the last day, week, and 30 days in numbers.
    method: "GET",
    path: "/overview",
    access: "operator",
    async handle(ctx) {
      const { deps, license } = ctx;
      const tenant = tenantOf(ctx);
      const now = deps.billing.now();
      const [days, status, limit, known, bans] = await Promise.all([
        deps.runs?.usage(tenant, since(now, 30)) ?? [],
        statusOf(deps.billing, license!),
        limitOf(deps, license!),
        deps.servers?.list(tenant) ?? [],
        deps.bans.list(1000, tenant),
      ]);
      const period = async (n: number) => {
        const from = since(now, n);
        const inside = days.filter((d) => d.day >= dayOf(from));
        const cost = { license: inside.reduce((s, d) => s + d.cost.license, 0), byok: inside.reduce((s, d) => s + d.cost.byok, 0) };
        return {
          questions: inside.reduce((s, d) => s + d.questions, 0),
          errors: inside.reduce((s, d) => s + d.errors, 0),
          players: (await deps.runs?.players({ server: tenant, from, limit: 1, skip: 0 }))?.total ?? 0,
          ...spendOf(cost, limit),
        };
      };
      const last = (await deps.runs?.list({ server: tenant, limit: 1 }))?.[0];
      return Response.json({
        server: { name: licenseName(license!, known), kind: kindOf(license!) },
        // How the newest question was paid: a server on its own key sees dollars, one on a plan a share of the limit.
        byok: last?.payer === "byok",
        plan: {
          active: status.active,
          plan: status.plan,
          trial: status.trial,
          paid_until: status.paid_until,
          renews: status.renews,
          used_percent: status.quota.used_percent,
          resets_at: status.quota.resets_at,
        },
        today: await period(1),
        week: await period(7),
        month: await period(30),
        servers: known.length,
        players: (await deps.runs?.players({ server: tenant, limit: 1, skip: 0 }))?.total ?? 0,
        blocked: bans.length,
        last_question_at: last?.at.toISOString() ?? null,
      });
    },
  },
  {
    // Day by day: questions, errors, money, models, and tools by name with their failures.
    method: "GET",
    path: "/usage",
    access: "operator",
    async handle(ctx) {
      const { deps, license, url } = ctx;
      const days = Number(url.searchParams.get("days") ?? 30) as (typeof USAGE_RANGES)[number];
      if (!USAGE_RANGES.includes(days)) return error(400, "BAD_REQUEST", `days is one of ${USAGE_RANGES.join(", ")}`);
      const now = deps.billing.now();
      const from = since(now, days);
      const [found, limit] = await Promise.all([deps.runs?.usage(tenantOf(ctx), from) ?? [], limitOf(deps, license!)]);
      return Response.json({
        days,
        // What limit_percent is a share of: the limit open now. Without one, a license's money shows as null.
        limit_percent_of: limit ? "current_limit" : null,
        series: everyDay(found, from, now).map((d) => ({
          day: d.day,
          questions: d.questions,
          errors: d.errors,
          cancelled: d.cancelled,
          searches: d.searches,
          ...spendOf(d.cost, limit),
          models: d.models.map((m) => ({ model: m.model, payer: m.payer, runs: m.runs, ...spendOf({ [m.payer]: m.cost }, limit) })),
          tools: d.tools,
        })),
      });
    },
  },
  {
    // A network shares one license: every server that asked on it or registered, what it runs, and its numbers.
    method: "GET",
    path: "/servers",
    access: "operator",
    async handle(ctx) {
      const { deps } = ctx;
      const tenant = tenantOf(ctx);
      const [asked, known] = await Promise.all([deps.runs?.servers({ server: tenant, limit: 200 }) ?? [], deps.servers?.list(tenant) ?? []]);
      const ids = [...new Set([...known.map((k) => k.server_id), ...asked.map((s) => s.server_id ?? "")])];
      return Response.json({
        servers: ids.map((id) => {
          const entry = known.find((k) => k.server_id === id);
          const numbers = asked.find((s) => (s.server_id ?? "") === id);
          return {
            server_id: id || null,
            name: entry?.name ?? null,
            motd: entry?.motd ?? null,
            address: entry?.address ?? null,
            port: entry?.port ?? null,
            software: entry?.software ?? null,
            version: entry?.version ?? null,
            plugin_version: entry?.plugin_version ?? null,
            loader: entry?.loader ?? null,
            side: entry?.side ?? null,
            questions: numbers?.questions ?? 0,
            players: numbers?.players ?? 0,
            first_seen: (entry?.first_seen ?? numbers?.first_seen)?.toISOString() ?? null,
            last_seen: (numbers && entry ? (numbers.last_seen > entry.last_seen ? numbers.last_seen : entry.last_seen) : (numbers?.last_seen ?? entry?.last_seen))?.toISOString() ?? null,
            last_question_at: numbers?.last_seen.toISOString() ?? null,
          };
        }),
      });
    },
  },
  {
    // Players of this server, newest first: by pseudonym, with the directory's name unless the player is private.
    method: "GET",
    path: "/players",
    access: "operator",
    async handle(ctx) {
      const { deps, url } = ctx;
      const tenant = tenantOf(ctx);
      const limit = limitParam(url);
      const page = Math.max(0, Number(url.searchParams.get("page")) || 0);
      const text = url.searchParams.get("search")?.trim().slice(0, 32) || undefined;
      let search: { search?: string; ids?: string[] } = {};
      if (text && /^p_[0-9a-f]{0,20}$/.test(text)) search = { search: text };
      // By the start of a name this server's directory knows; a private player has none, so only their pseudonym finds them.
      else if (text) search = { ids: NAME_SEARCH.test(text) ? ((await deps.players?.search(text, { tenant, limit: 500 })) ?? []).map((p) => p.pseudonym) : [] };
      if (search.ids?.length === 0) return Response.json({ total: 0, page, limit, players: [] });
      const { players, total } = (await deps.runs?.players({ ...search, server: tenant, limit, skip: page * limit })) ?? { players: [], total: 0 };
      const [who, bans] = await Promise.all([namesOf(deps, tenant, players.map((p) => p.user_id)), Promise.all(players.map((p) => deps.bans.has(tenant, p.user_id)))]);
      return Response.json({
        total,
        page,
        limit,
        players: players.map((p, i) => ({
          user_id: p.user_id,
          player: who(p.user_id),
          questions: p.questions,
          errors: p.errors,
          first_seen: p.first_seen.toISOString(),
          last_question_at: p.last_seen.toISOString(),
          blocked: bans[i],
        })),
      });
    },
  },
  {
    method: "GET",
    path: "/players/blocked",
    access: "operator",
    async handle(ctx) {
      const { deps } = ctx;
      const tenant = tenantOf(ctx);
      const bans = await deps.bans.list(500, tenant);
      const who = await namesOf(deps, tenant, bans.map((b) => b.pseudonym));
      // Who blocked: a panel's issuer or allay.chat's operators, never an admin's name.
      return Response.json({
        bans: await Promise.all(
          bans.map(async (b) => ({
            user_id: b.pseudonym,
            player: who(b.pseudonym),
            blocked_at: b.blocked_at,
            by: b.by.startsWith("panel:") ? await issuerView(deps, tenant, issuerOf(b.by)) : { kind: "allay", name: null },
          })),
        ),
      });
    },
  },
  {
    // One player on this server: their numbers, the servers of this license they asked on, and their newest runs.
    method: "GET",
    path: "/players/:id",
    access: "operator",
    async handle(ctx) {
      const { deps, params } = ctx;
      const tenant = tenantOf(ctx);
      if (!(await playerHere(deps, tenant, params.id))) return NO_PLAYER();
      const [summary, runs, asked, blocked, known, who] = await Promise.all([
        deps.runs?.players({ search: params.id, server: tenant, limit: 1, skip: 0 }),
        deps.runs?.list({ user_id: params.id, server: tenant, limit: 50 }) ?? [],
        deps.runs?.servers({ server: tenant, user_id: params.id, limit: 50 }) ?? [],
        deps.bans.has(tenant, params.id),
        deps.servers?.list(tenant) ?? [],
        namesOf(deps, tenant, [params.id]),
      ]);
      const player = summary?.players.find((p) => p.user_id === params.id);
      const nameOf = (serverId?: string) => known.find((k) => k.server_id === (serverId ?? ""))?.name ?? null;
      return Response.json({
        user_id: params.id,
        player: who(params.id),
        language: player?.language ?? null,
        questions: player?.questions ?? 0,
        errors: player?.errors ?? 0,
        first_seen: player?.first_seen.toISOString() ?? null,
        last_question_at: player?.last_seen.toISOString() ?? null,
        blocked,
        servers: asked.map((s) => ({ server_id: s.server_id ?? null, name: nameOf(s.server_id), questions: s.questions, last_question_at: s.last_seen.toISOString() })),
        runs: runs.map((run) => runView(run, (r) => nameOf(r.server_id))),
      });
    },
  },
  {
    // The face, fetched by the backend: a private player and a pseudonym of another server have none.
    method: "GET",
    path: "/players/:id/head",
    access: "operator",
    async handle(ctx) {
      const { deps, params } = ctx;
      const player = PSEUDONYM.test(params.id) ? await deps.players?.get(tenantOf(ctx), params.id) : null;
      const head = player ? await headOf(headKey(player.user_id, player.name)) : null;
      if (!head) return error(404, "NOT_FOUND", "No face for this player");
      return new Response(head.body, { headers: { "Content-Type": head.type, "Cache-Control": "private, max-age=21600" } });
    },
  },
  ...(["block", "unblock"] as const).map(
    (action): PanelRoute => ({
      // A ban holds on this server's license only; the player asks on other servers as before.
      method: "POST",
      path: `/players/:id/${action}`,
      access: "full",
      async handle(ctx) {
        const { deps, params, session } = ctx;
        const tenant = tenantOf(ctx);
        if (!(await playerHere(deps, tenant, params.id))) return NO_PLAYER();
        const changed = action === "block" ? await deps.bans.block(tenant, params.id, session!.username) : await deps.bans.unblock(tenant, params.id);
        if (changed) {
          await record(ctx.admin, {
            actor: session!.username,
            action: `panel.player.${action}`,
            tenant,
            target: params.id,
            changes: [{ field: "blocked", old: action === "block" ? "no" : "yes", new: action === "block" ? "yes" : "no" }],
            ip: ctx.ip,
          });
        }
        return Response.json({ blocked: action === "block" });
      },
    }),
  ),
  {
    // The player's own /allay new on this server: their conversation with Allay goes; memories, places, deaths, their
    // agents, and every other server stay.
    method: "POST",
    path: "/players/:id/reset",
    access: "full",
    async handle(ctx) {
      const { deps, params, session } = ctx;
      const tenant = tenantOf(ctx);
      if (!(await playerHere(deps, tenant, params.id))) return NO_PLAYER();
      const userId = await findPlayer(deps, tenant, params.id);
      if (!userId) return error(404, "UNKNOWN_PLAYER", "Nothing kept on this server tells who this player is, so there's no conversation to clear");
      await deps.history.clear({ tenant, userId });
      await record(ctx.admin, { actor: session!.username, action: "panel.player.reset", tenant, target: params.id, ip: ctx.ip });
      return Response.json({ cleared: true });
    },
  },
  {
    // The server's shared conversation of public questions, on one server of the license or on all of them. Players'
    // own conversations, memories, places, and deaths stay.
    method: "POST",
    path: "/context/reset",
    access: "full",
    async handle(ctx) {
      const { deps, session } = ctx;
      const tenant = tenantOf(ctx);
      const input = contextSchema.safeParse((await body(ctx.req)) ?? {});
      if (!input.success) return error(400, "BAD_REQUEST", "Name one of this license's servers by server_id, or none for all of them");
      const serverId = input.data.server_id;
      if (serverId) {
        const known = [...((await deps.servers?.list(tenant)) ?? []).map((k) => k.server_id), ...((await deps.runs?.servers({ server: tenant, limit: 200 })) ?? []).map((s) => s.server_id ?? "")];
        if (!known.includes(serverId)) return error(404, "NOT_FOUND", "No such server on this license");
      }
      const cleared = await deps.history.clearPublic(tenant, serverId);
      await record(ctx.admin, { actor: session!.username, action: "panel.server.reset", tenant, target: serverId ?? "*", changes: [{ field: "threads", old: String(cleared), new: "0" }], ip: ctx.ip });
      return Response.json({ cleared });
    },
  },
  {
    // Who is signed in to this server's panel: the role, who opened the link, and when it ends. Never an id or a token.
    method: "GET",
    path: "/sessions",
    access: "operator",
    async handle(ctx) {
      const { deps, admin, session } = ctx;
      const tenant = tenantOf(ctx);
      const live = await admin.sessions.ofTenant(tenant, session!.id);
      return Response.json({
        sessions: await Promise.all(
          live.map(async (s) => ({ role: s.role, issuer: await issuerView(deps, tenant, issuerOf(s.username)), signed_in_at: s.created_at, expires_at: s.expires_at, current: s.current })),
        ),
      });
    },
  },
  {
    // This server's journal: what its panel did, newest first, `before` pages back. No addresses.
    method: "GET",
    path: "/audit",
    access: "operator",
    async handle(ctx) {
      const { deps, admin, url } = ctx;
      const tenant = tenantOf(ctx);
      const before = url.searchParams.get("before");
      const at = before ? new Date(before) : undefined;
      const entries = await admin.audit.list({ limit: 100, before: at && !Number.isNaN(at.getTime()) ? at : undefined, tenant });
      const who = await namesOf(deps, tenant, entries.map((e) => e.target ?? ""));
      return Response.json({
        entries: await Promise.all(
          entries.map(async (e) => ({
            at: e.at.toISOString(),
            action: e.action,
            actor: e.actor.startsWith("panel:") ? await issuerView(deps, tenant, issuerOf(e.actor)) : { kind: "allay", name: null },
            target: e.target ?? null,
            ...(e.target && PSEUDONYM.test(e.target) ? { player: who(e.target) } : {}),
            changes: e.changes ?? [],
          })),
        ),
      });
    },
  },
];
