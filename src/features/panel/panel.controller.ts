import type { Server } from "bun";
import { z } from "zod";
import type { AllayDeps } from "../../agent/allay";
import { PANEL_ROLES } from "../../infrastructure/admin/panel-links";
import { clientAddress } from "../../shared/lib/address";
import { jsonError } from "../../shared/lib/http";
import { API_ERRORS, ApiFailure, apierror } from "../../shared/types/errors";
import { record } from "../admin/admin";
import { identify } from "../auth/caller";
import { settings } from "../settings/settings";
import { trustOf } from "../settings/trust";
import { actorOf, issueLink } from "./panel";
import { panelRouter } from "./panel.http";
import { billingRoutes } from "./panel.billing";
import { panelRoutes } from "./panel.routes";

/** Every route of the server panel's API; `test/access.test.ts` checks that only enter is public. */
export const PANEL_ROUTES = [...panelRoutes, ...billingRoutes];

/** /api/panel/*: the server panel's API, the tenant from the session only. */
export const handlePanel = panelRouter(PANEL_ROUTES);

const linkSchema = z
  .object({
    // The player who typed /allay panel; none from the console.
    user_id: z.string().trim().min(1).max(64).optional(),
    // What the plugin found the asker may do: allay.panel (full) or allay.panel.view (view); the bot's payer isn't the plugin's to give.
    role: z.enum(PANEL_ROLES).exclude(["payer"]).default("view"),
  })
;

/**
 * POST /api/v2/panel/link (since 7.0): a one-time link into the asking license's panel, for 10 minutes. Only a license
 * on a backend with billing has a panel; a self-hosted backend says it has none, after the token, like every route.
 */
export const handlePanelLink = (deps: AllayDeps) => async (req: Request, server?: Server<undefined>): Promise<Response> => {
  if (req.method !== "POST") return jsonError(apierror(API_ERRORS.METHOD_NOT_SUPPORTED));
  const caller = await identify(deps.billing, req);
  if (caller instanceof ApiFailure) return jsonError(caller.toApiError());
  const { license } = caller;
  if (!license || !deps.admin) return jsonError(apierror(API_ERRORS.PANEL_UNAVAILABLE));
  if (license.blocked_at) return jsonError(apierror(API_ERRORS.LICENSE_BLOCKED));
  const input = linkSchema.safeParse(await req.json().catch(() => ({})));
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
  return Response.json({ ...made, role: input.data.role });
};
