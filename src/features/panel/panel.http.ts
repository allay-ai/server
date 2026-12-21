import type { Server } from "bun";
import type { AllayDeps } from "../../agent/allay";
import type { AdminDeps } from "../../entities/admin/lib/admin";
import { error, notFound, prefixOf, sameOrigin } from "../admin/admin.http";
import { cookieOf } from "../admin/admin.http";
import type { AdminSession } from "../../infrastructure/admin/sessions";
import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { clientAddress } from "../../shared/lib/address";
import { jsonError } from "../../shared/lib/http";
import { logger } from "../../shared/logging/logger";
import { API_ERRORS, apierror } from "../../shared/types/errors";
import { trustOf } from "../../shared/infra/settings/trust";
import { PANEL_COOKIE, PANEL_IDLE, mayChange, mayPay, mayRead, panelLicense } from "./panel";

/**
 * The server panel's session cookie: only for its API, never readable by a script, sent to no other site, over https
 * only. A hosted backend always sits behind https, and browsers keep Secure cookies on localhost too.
 */
export const panelCookie = (req: Request, value: string, maxAge: number) =>
  [`${PANEL_COOKIE}=${value}`, `Path=${prefixOf(req)}/api/panel`, "HttpOnly", "Secure", "SameSite=Strict", `Max-Age=${Math.max(0, Math.floor(maxAge))}`].join("; ");

/** Everything a server panel endpoint gets; the tenant comes from the session, never from the request. */
export interface PanelContext {
  req: Request;
  url: URL;
  params: Record<string, string>;
  deps: AllayDeps;
  admin: AdminDeps;
  ip: string;
  /** Bun's server, for the client's address behind a trusted proxy (the pay page's limits per address). */
  server?: Server<undefined>;
  /** The signed-in session with its cookie's id, and the license it shows, for routes that need them. */
  session?: AdminSession & { id: string; tenant: string };
  license?: LicenseRecord;
}

export interface PanelRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  /**
   * public: anyone (the enter page); signed: any role; full: `allay.admin` only; billing (since 7.0, TASK-10.7): full or
   * payer; operator (TASK-2.4): full or view, the server's own operators, never a payer.
   */
  access: "public" | "signed" | "full" | "billing" | "operator";
  handle: (ctx: PanelContext) => Promise<Response>;
}

const compile = (route: PanelRoute) => {
  const names: string[] = [];
  const pattern = new RegExp(`^${route.path.replace(/:([a-zA-Z]+)/g, (_, name) => (names.push(name), "([^/]+)"))}$`);
  return { ...route, pattern, names };
};

/**
 * Serves /api/panel/* from a table of routes, as the admin router does: the route, then the origin of a change, then
 * the session. A session lives while its license may have a panel: once the license is blocked, deleted, or moved,
 * the next request ends every session of its tenant.
 */
export const panelRouter = (routes: PanelRoute[]) => {
  const table = routes.map(compile);
  return (deps: AllayDeps) =>
    async (req: Request, server?: Server<undefined>): Promise<Response> => {
      const admin = deps.admin;
      if (!admin || !deps.billing.enabled) return jsonError(apierror(API_ERRORS.PANEL_UNAVAILABLE));
      const url = new URL(req.url);
      const path = url.pathname.replace(/^\/api\/panel/, "") || "/";
      let allowed = false;
      for (const route of table) {
        const match = route.pattern.exec(path);
        if (!match) continue;
        allowed = true;
        if (route.method !== req.method) continue;
        if (req.method !== "GET" && !sameOrigin(req, admin.settings.get("PUBLIC_URL"))) {
          return error(403, "BAD_ORIGIN", "This request didn't come from the panel");
        }
        const ctx: PanelContext = {
          req,
          url,
          params: Object.fromEntries(route.names.map((name, i) => [name, decodeURIComponent(match[i + 1])])),
          deps,
          admin,
          ip: clientAddress(req, server, trustOf(admin.settings)),
          server,
        };
        if (route.access !== "public") {
          const id = cookieOf(req, PANEL_COOKIE);
          const session = id ? await admin.sessions.touch(id, PANEL_IDLE, true) : null;
          if (!id || !session?.tenant) return error(401, "SIGNED_OUT", "Open the panel again with /allay panel in the game");
          const license = await panelLicense(deps.billing, session.tenant);
          if (!license) {
            await admin.sessions.removeTenant(session.tenant);
            return error(401, "SIGNED_OUT", "This server's panel is closed");
          }
          if (route.access === "full" && !mayChange(session.role)) return error(403, "FORBIDDEN", "Your role can't do this");
          if (route.access === "billing" && !mayPay(session.role)) return error(403, "FORBIDDEN", "Your role can't do this");
          if (route.access === "operator" && !mayRead(session.role)) return error(403, "FORBIDDEN", "Your role can't do this");
          ctx.session = { ...session, id, tenant: session.tenant };
          ctx.license = license;
        }
        try {
          const response = await route.handle(ctx);
          if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
          return response;
        } catch (failure) {
          // The path never holds a token: the enter page sends it in the body.
          logger.error(`Panel ${req.method} ${path} failed: ${failure instanceof Error ? failure.message : String(failure)}`);
          return error(500, "PANEL_ERROR", "Something went wrong on the backend");
        }
      }
      return allowed ? error(405, "METHOD_NOT_SUPPORTED", "Method not supported") : notFound();
    };
};
