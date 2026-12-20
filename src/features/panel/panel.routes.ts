import { z } from "zod";
import { record } from "../../entities/admin/lib/admin";
import { body, error } from "../admin/admin.http";
import { licenseName, sha256 } from "../../entities/license/lib/billing";
import { kindOf } from "../../entities/license/lib/plans";
import { CLAIM } from "../billing/pay.controller";
import type { PanelRole } from "../../infrastructure/admin/panel-links";
import type { AdminSession } from "../../infrastructure/admin/sessions";
import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import type { AllayDeps } from "../../agent/allay";
import { PANEL_IDLE, PANEL_MAX, TOKEN, actorOf, issuerOf, panelLicense } from "./panel";
import { type PanelContext, type PanelRoute, panelCookie } from "./panel.http";

/**
 * A one-time link's token, or since 7.0 (TASK-10.7) the claim code of /allay link. Only an operator sees that code, in
 * the game or the console, so it proves the server is theirs and opens the full role (the owner, 2026-12-18). It's never
 * used up, as on the pay page, which keeps working with it.
 */
const enterSchema = z.union([z.object({ token: z.string().regex(TOKEN) }).strict(), z.object({ claim: z.string().regex(CLAIM) }).strict()]);

/** Who opened the link: the console, the bot, or a player named from the directory (a private player has no name). */
export const issuerView = async (deps: AllayDeps, tenant: string, issuer: string) => {
  if (issuer === "console" || issuer === "telegram" || issuer === "claim") return { kind: issuer, name: null };
  const known = await deps.players?.get(tenant, issuer).catch(() => null);
  return { kind: "player", name: known?.name ?? null };
};

/** What the panel learns about its session: the server, the role, who opened it, and when it ends. Never the tenant's id. */
const meOf = async (deps: AllayDeps, session: AdminSession & { tenant: string }, license: LicenseRecord) => {
  const known = (await deps.servers?.list(session.tenant)) ?? [];
  return {
    server: { name: licenseName(license, known), kind: kindOf(license) },
    role: session.role,
    issuer: await issuerView(deps, session.tenant, issuerOf(session.username)),
    signed_in_at: session.created_at,
    expires_at: session.expires_at,
  };
};

/** What the body opens: a one-time link, taken, or the license a live claim code names, with the full role. */
const linkOf = async (deps: AllayDeps, input: { token: string } | { claim: string }): Promise<{ tenant: string; role: PanelRole; issuer: string } | null> => {
  const { billing } = deps;
  if ("token" in input) return billing.panel.take(sha256(input.token), billing.now());
  const license = await billing.licenses.byClaim(sha256(input.claim), billing.now());
  return license ? { tenant: `license:${license.id}`, role: "full", issuer: "claim" } : null;
};

const LINK_INVALID = () => error(400, "LINK_INVALID", "This link was used or has expired; ask for a new one with /allay panel");

export const panelRoutes: PanelRoute[] = [
  {
    method: "POST",
    path: "/enter",
    access: "public",
    async handle(ctx: PanelContext) {
      const { admin, deps } = ctx;
      // Wrong tokens count against the address, as wrong codes do on the admin panel's sign-in, in a limiter of their
      // own: ten wrong ones from an address behind the same NAT mustn't lock the owner out of the admin panel.
      const wait = admin.panelLimiter.blocked(ctx.ip);
      if (wait) return error(429, "RATE_LIMITED", "Too many tries; wait a little", { retry_after: wait });
      const input = enterSchema.safeParse(await body(ctx.req));
      if (!input.success) {
        admin.panelLimiter.fail(ctx.ip);
        return LINK_INVALID();
      }
      const link = await linkOf(deps, input.data);
      if (!link) {
        admin.panelLimiter.fail(ctx.ip);
        return LINK_INVALID();
      }
      const license = await panelLicense(deps.billing, link.tenant);
      if (!license) return error(403, "PANEL_CLOSED", "This server's panel is closed");
      const now = admin.now().getTime();
      const until = new Date(now + PANEL_MAX * 1000);
      const username = actorOf(link.issuer);
      const id = await admin.sessions.create(username, PANEL_IDLE, { tenant: link.tenant, role: link.role, until });
      await record(admin, { actor: username, action: "panel.enter", tenant: link.tenant, changes: [{ field: "role", old: "", new: link.role }], ip: ctx.ip });
      const session = { username, created_at: new Date(now).toISOString(), tenant: link.tenant, role: link.role, expires_at: new Date(now + PANEL_IDLE * 1000).toISOString() };
      return Response.json({ me: await meOf(deps, session, license) }, { headers: { "Set-Cookie": panelCookie(ctx.req, id, PANEL_MAX) } });
    },
  },
  {
    method: "GET",
    path: "/me",
    access: "signed",
    async handle({ deps, session, license }) {
      return Response.json({ me: await meOf(deps, session!, license!) });
    },
  },
  {
    method: "POST",
    path: "/logout",
    access: "signed",
    async handle(ctx) {
      await ctx.admin.sessions.remove(ctx.session!.id);
      return Response.json({ ok: true }, { headers: { "Set-Cookie": panelCookie(ctx.req, "", 0) } });
    },
  },
  {
    // “Sign out everywhere”: every session of this server, this one too.
    method: "POST",
    path: "/logout-all",
    access: "full",
    async handle(ctx) {
      const { admin, session } = ctx;
      const ended = await admin.sessions.removeTenant(session!.tenant);
      await record(admin, { actor: session!.username, action: "panel.sign_out_all", tenant: session!.tenant, changes: [{ field: "sessions", old: String(ended), new: "0" }], ip: ctx.ip });
      return Response.json({ ended }, { headers: { "Set-Cookie": panelCookie(ctx.req, "", 0) } });
    },
  },
];
