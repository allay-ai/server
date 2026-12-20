import type { Server } from "bun";
import { z } from "zod";
import type { AllayDeps } from "../../agent/allay";
import { PANEL_ROLES } from "../../infrastructure/admin/panel-links";
import { clientAddress } from "../../shared/lib/address";
import { jsonError } from "../../shared/lib/http";
import { API_ERRORS, ApiFailure, apierror } from "../../shared/types/errors";
import { type AdminDeps, needsSetup, record } from "../../entities/admin/lib/admin";
import { error } from "../admin/admin.http";
import { panelUrl } from "../admin/init.controller";
import { identify } from "../../entities/license/lib/caller";
import { settings } from "../../shared/infra/settings/settings";
import { trustOf } from "../../shared/infra/settings/trust";
import { actorOf, issueLink } from "./panel";
import { panelRouter } from "./panel.http";
import { billingRoutes } from "./panel.billing";
import { panelRoutes } from "./panel.routes";
import { serverRoutes } from "./panel.server";

/** Every route of the server panel's API; `test/access.test.ts` checks that only enter is public. */
export const PANEL_ROUTES = [...panelRoutes, ...billingRoutes, ...serverRoutes];

/** /api/panel/*: the server panel's API, the tenant from the session only. */
export const handlePanel = panelRouter(PANEL_ROUTES);

const linkSchema = z
  .object({
    // The player who typed /allay panel; none from the console.
    user_id: z.string().trim().min(1).max(64).optional(),
    // What the plugin found the asker may do: allay.panel (full) or allay.panel.view (view); the bot's payer isn't the plugin's to give.
    role: z.enum(PANEL_ROLES).exclude(["payer"]).default("view"),
    // Since 7.0 (TASK-10.12): on a self-hosted backend, a recovery link into the Allay panel instead of its sign-in.
    recover: z.boolean().optional().catch(undefined),
  })
;

/**
 * POST /api/v2/panel/link (since 7.0): one request behind /allay panel (TASK-10.12, decision-11). On allay.chat a
 * one-time link into the asking license's server panel, for 10 minutes (`panel: "server"`). On a self-hosted backend
 * the Allay panel, as /allay init gave it (`panel: "allay"`): the setup link while nobody can sign in, a recovery link
 * when asked (`recover`), else the sign-in page. Setup and recovery codes go to the full role only.
 */
export const handlePanelLink = (deps: AllayDeps) => async (req: Request, server?: Server<undefined>): Promise<Response> => {
  if (req.method !== "POST") return jsonError(apierror(API_ERRORS.METHOD_NOT_SUPPORTED));
  const caller = await identify(deps.billing, req);
  if (caller instanceof ApiFailure) return jsonError(caller.toApiError());
  const { license } = caller;
  const input = linkSchema.safeParse(await req.json().catch(() => ({})));
  if (!license && deps.admin?.selfHosted) {
    if (!input.success) return jsonError(apierror(API_ERRORS.BAD_REQUEST));
    return allayPanel(deps.admin, input.data.role, !!input.data.recover);
  }
  if (!license || !deps.admin) return jsonError(apierror(API_ERRORS.PANEL_UNAVAILABLE));
  if (license.blocked_at) return jsonError(apierror(API_ERRORS.LICENSE_BLOCKED));
  if (!input.success) return jsonError(apierror(API_ERRORS.BAD_REQUEST));
  const take = deps.billing.limits.panelLinks.take(license.id, deps.billing.now().getTime());
  if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), message: "Too many panel links for this server; try again later", retry_after: take.retryAfter });
  take.release();
  // The audit log and the session know a player by pseudonym only; the panel names them from the directory.
  const issuer = input.data.user_id ? deps.pseudonyms.of(caller.tenant, input.data.user_id) : "console";
  const made = await issueLink(deps.billing, { tenant: caller.tenant, role: input.data.role, issuer });
  await record(deps.admin, {
    actor: actorOf(issuer),
    action: "panel.link",
    tenant: caller.tenant,
    changes: [{ field: "role", old: "", new: input.data.role }],
    ip: clientAddress(req, server, trustOf(settings)),
  });
  return Response.json({ panel: "server", ...made, role: input.data.role });
};

/**
 * The Allay panel of a self-hosted backend for /allay panel (since 7.0, TASK-10.12): what /allay init hands out, under
 * the same rules (codes for 30 minutes, never logged, a new one replaces the pending one), and the plain sign-in page
 * once someone can sign in. A read-only operator gets the sign-in page only: a setup or recovery code is the panel's key.
 */
const allayPanel = async (admin: AdminDeps, role: "full" | "view", recover: boolean): Promise<Response> => {
  const url = panelUrl(admin.settings.get("PUBLIC_URL"));
  const signin = () => Response.json({ panel: "allay", mode: "signin", url, expires_at: null, role });
  if (role !== "full") return signin();
  if (await needsSetup(admin)) {
    const { code, expires } = admin.setup.issue();
    return Response.json({ panel: "allay", mode: "setup", url: `${url}/setup?code=${encodeURIComponent(code)}`, expires_at: expires!.toISOString(), role });
  }
  if (!recover) return signin();
  if ((await admin.accounts.count()) === 0) return error(409, "ADMIN_EXISTS", "The panel's only admin is defined by the environment", { url });
  const { code, expires } = admin.recovery.issue();
  return Response.json({ panel: "allay", mode: "recover", url: `${url}/recover?code=${encodeURIComponent(code)}`, expires_at: expires!.toISOString(), role });
};
