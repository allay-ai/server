import { record } from "../../entities/admin/lib/admin";
import { type Door, checkout, read, redeem, release, transfer } from "../billing/pay.controller";
import { starsInvoice } from "../billing/stars.controller";
import { restoreLink } from "../billing/stars/telegram.restore";
import { settings } from "../../shared/infra/settings/settings";
import type { PanelContext, PanelRoute } from "./panel.http";

/**
 * The cabinet's billing (since 7.0, TASK-10.7, decision-10): the pay page's API by the panel's session instead of the
 * claim code in the path, so an operator comes back from a bookmark for as long as the session lives. The tenant comes
 * from the session only; every action is the pay page's own, on the license the session belongs to. A read-only session
 * reads; paying, switching, topping up, moving a subscription, and handing a Solo license on take `full` or `payer`.
 * Stars are paid by an invoice link (TASK-10.12): it opens Telegram's payment form, and whoever pays becomes the payer.
 *
 * - GET /api/panel/billing: what the pay page shows, `?promo=` and `?country=` as there
 * - POST /api/panel/billing/checkout `{ plan | topup, locale?, promo? }`: a Polar checkout, back to the cabinet when paid
 * - POST /api/panel/billing/redeem `{ promo }`, /transfer `{ email, order }`, /release: as on the pay page
 * - POST /api/panel/billing/stars `{ plan, promo?, locale? }` or `{ topup: <stars>, locale? }`: a Stars invoice link (`starsInvoice`)
 * - POST /api/panel/billing/restore: a one-time link into the bot that moves Stars from a lost license here (TASK-10.9), full only
 */

/** The cabinet's door: checkouts come back to the panel's license page (TASK-10.8), and no claim code rides along. */
const door = (): Door => ({ page: `${settings.get("PANEL_URL")}license` });

/** Writes a change to the tenant's journal when it went through; a refusal changes nothing. */
const audited = async (ctx: PanelContext, action: string, response: Response, changes: Array<{ field: string; old: string; new: string }> = []) => {
  if (response.ok) await record(ctx.admin, { actor: ctx.session!.username, action, tenant: ctx.session!.tenant, changes, ip: ctx.ip });
  return response;
};

export const billingRoutes: PanelRoute[] = [
  {
    method: "GET",
    path: "/billing",
    access: "signed",
    handle: (ctx) => read(ctx.deps, ctx.license!, door(), ctx.req, ctx.server),
  },
  {
    // A checkout isn't a change yet: the payment books through Polar's webhook, which the admin panel lists.
    method: "POST",
    path: "/billing/checkout",
    access: "billing",
    handle: (ctx) => checkout(ctx.deps, ctx.license!, door(), ctx.req, ctx.server),
  },
  {
    method: "POST",
    path: "/billing/redeem",
    access: "billing",
    // The journal names the gift, never its code.
    handle: async (ctx) => audited(ctx, "panel.billing.redeem", await redeem(ctx.deps, ctx.license!, door(), ctx.req, ctx.server)),
  },
  {
    method: "POST",
    path: "/billing/transfer",
    access: "billing",
    handle: async (ctx) => audited(ctx, "panel.billing.transfer", await transfer(ctx.deps, ctx.license!, door(), ctx.req, ctx.server)),
  },
  {
    method: "POST",
    path: "/billing/release",
    access: "billing",
    handle: async (ctx) => audited(ctx, "panel.billing.release", await release(ctx.deps, ctx.license!)),
  },
  {
    // Since TASK-10.12 (decision-11): an invoice link that opens Telegram's payment form at once, with no claim code.
    method: "POST",
    path: "/billing/stars",
    access: "billing",
    handle: async (ctx) => audited(ctx, "panel.billing.stars", await starsInvoice(ctx.deps, ctx.license!, ctx.req, ctx.server)),
  },
  {
    // Since TASK-10.9: the operator's way to the bot's Stars restore, which a claim code was before. Only the full role:
    // whoever opens the link ties the server to their Telegram account.
    method: "POST",
    path: "/billing/restore",
    access: "full",
    handle: async (ctx) => audited(ctx, "panel.billing.restore", await restoreLink(ctx.deps.billing, ctx.license!)),
  },
];
