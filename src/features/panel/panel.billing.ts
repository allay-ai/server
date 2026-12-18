import { z } from "zod";
import { record } from "../admin/admin";
import { error } from "../admin/admin.http";
import { botUrl, refreshClaim } from "../billing/billing";
import { type Door, checkout, read, redeem, release, transfer, tryPromo } from "../billing/pay.controller";
import { settings } from "../settings/settings";
import type { PanelContext, PanelRoute } from "./panel.http";

/**
 * The cabinet's billing (since 7.0, TASK-10.7, decision-10): the pay page's API by the panel's session instead of the
 * claim code in the path, so an operator comes back from a bookmark for as long as the session lives. The tenant comes
 * from the session only; every action is the pay page's own, on the license the session belongs to. A read-only session
 * reads; paying, switching, topping up, moving a subscription, and handing a Solo license on take `full` or `payer`.
 * Stars are paid in the bot, which knows a server by its claim code. A server has one code at a time: the cabinet's
 * Stars button replaces it, as a new /allay link does, so the button always works (the owner, 2026-12-18).
 *
 * - GET /api/panel/billing: what the pay page shows, `?promo=` and `?country=` as there
 * - POST /api/panel/billing/checkout `{ plan | topup, locale?, promo? }`: a Polar checkout, back to the cabinet when paid
 * - POST /api/panel/billing/redeem `{ promo }`, /transfer `{ email, order }`, /release: as on the pay page
 * - POST /api/panel/billing/stars `{ promo? }`: the bot's link with a new claim code, which replaces the one before
 */

/** The cabinet's door: checkouts come back to the panel, and no claim code rides along. */
const door = (): Door => ({ page: settings.get("PANEL_URL") });

const starsSchema = z.object({ promo: z.string().trim().min(1).max(40).optional() });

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
    // Stars are paid in the bot, which knows a server by its claim code; the cabinet keeps none, so it makes a fresh one.
    method: "POST",
    path: "/billing/stars",
    access: "billing",
    async handle(ctx) {
      const { deps, license } = ctx;
      const { billing } = deps;
      if (!billing.bot.username) return error(409, "STARS_OFF", "Stars aren't set up on this backend");
      const input = starsSchema.safeParse(await ctx.req.json().catch(() => ({})));
      if (!input.success) return error(400, "BAD_REQUEST", "Bad request");
      let promo = "";
      if (input.data.promo) {
        const checked = await tryPromo(deps, license!, input.data.promo, ctx.req, ctx.server);
        if (checked instanceof Response) return checked;
        if (!checked.ok || checked.promo.kind === "gift") return error(409, "PROMO_INVALID", "This promo code doesn't lower a price in Stars", { problem: checked.ok ? "kind" : checked.problem });
        promo = checked.promo.code;
      }
      const take = billing.limits.panelLinks.take(license!.id, billing.now().getTime());
      if (!take.ok) return error(429, "RATE_LIMITED", "Too many links for this server; try again later", { retry_after: take.retryAfter });
      take.release();
      const claim = await refreshClaim(billing, license!);
      return audited(ctx, "panel.billing.stars", Response.json({ url: botUrl(billing, `${claim.claim_code}${promo}`), expires_at: claim.claim_expires_at }));
    },
  },
];
