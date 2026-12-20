import type { Server } from "bun";
import { z } from "zod";
import type { AllayDeps } from "../../agent/allay";
import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import type { PromoRecord } from "../../infrastructure/billing/commerce";
import { jsonError } from "../../shared/lib/http";
import { logger } from "../../shared/logging/logger";
import { API_ERRORS, ApiFailure, type ApiError, apierror } from "../../shared/types/errors";
import { identify } from "../../entities/license/lib/caller";
import { invoice, priceOf, topupAllowed, topupInvoice } from "./stars/telegram.invoices";
import { languageOf } from "./stars/telegram.texts";
import { accountOf } from "./account";
import { resolvePlan } from "./offers";
import { tryPromo } from "./pay.controller";
import { starsWith } from "./promos";
import { sells } from "./providers";

/**
 * A Stars invoice link for one server (since 7.0, TASK-10.12, decision-11): the button opens Telegram's payment form at
 * once, with no talk with the bot and no claim code. The server's cabinet (`POST /api/panel/billing/stars`) and the
 * plugin (`POST /api/v2/license/stars`) share it. A plan sells as the plan list says (a switch, a 30-day subscription,
 * a promo code's lower price), a top-up as the bot sells it. Pre-checkout checks the payload again, and whoever pays
 * becomes the server's payer unless another account's Stars hold it (TASK-10.11).
 *
 * Body: `{ plan, promo?, locale? }` or `{ topup: <stars>, locale? }`. Answer: `{ url, stars, renews }`.
 */
const schema = z.object({
  plan: z.string().trim().min(1).max(40).optional(),
  topup: z.number().int().positive().max(1_000_000).optional(),
  promo: z.string().trim().min(1).max(40).optional(),
  // The invoice's words: the bot's languages, English for the rest.
  locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).optional().catch(undefined),
});

const failure = (code: string, message: string, statusCode: number, extra: Partial<ApiError> = {}): ApiError => ({ code, message, statusCode, ...extra });

export const starsInvoice = async (deps: AllayDeps, license: LicenseRecord, req: Request, server?: Server<undefined>): Promise<Response> => {
  const { billing } = deps;
  const input = schema.safeParse(await req.json().catch(() => undefined));
  if (!input.success || (input.data.plan === undefined) === (input.data.topup === undefined) || (input.data.topup !== undefined && input.data.promo)) {
    return jsonError(apierror(API_ERRORS.BAD_REQUEST));
  }
  const api = billing.bot.api;
  if (!api || !billing.bot.username || !sells("stars")) return jsonError(failure("STARS_OFF", "Stars aren't set up on this backend", 409));
  if (license.blocked_at || license.revoked_at) return jsonError(failure("LICENSE_BLOCKED", "This server can't pay now", 409));
  const language = languageOf(input.data.locale?.slice(0, 2));
  const { plan: planId, topup, promo: code } = input.data;

  let make: () => Promise<string>;
  let stars: number;
  let renews = false;
  if (topup !== undefined) {
    if (!(await topupAllowed(billing, license, topup))) return jsonError(failure("TOPUP_UNAVAILABLE", "This top-up can't be paid in Stars for this server now", 409));
    make = () => topupInvoice(api, language, license, topup);
    stars = topup;
  } else {
    // What the plan list offers in Stars now: no second subscription to the plan that renews, a switch otherwise.
    const offered = (await accountOf(billing, license)).plans.some((p) => p.id === planId && p.stars !== null);
    const plan = offered ? await resolvePlan(billing, planId!) : undefined;
    if (!plan) return jsonError(failure("PLAN_UNAVAILABLE", "This plan can't be paid in Stars for this server now", 409));
    let promo: PromoRecord | undefined;
    if (code) {
      const checked = await tryPromo(deps, license, code, req, server, plan);
      if (checked instanceof Response) return checked;
      if (!checked.ok || checked.promo.kind === "gift" || starsWith(plan, checked.promo) === null) {
        return jsonError(failure("PROMO_INVALID", "This promo code doesn't lower this plan in Stars", 409, { problem: checked.ok ? "plan" : checked.problem }));
      }
      promo = checked.promo;
    }
    make = () => invoice(api, language, license, plan, promo);
    stars = priceOf(plan, promo);
    renews = plan.subscription;
  }
  // As many as card checkouts: each link is a call to Telegram.
  const take = billing.limits.checkouts.take(license.id, billing.now().getTime());
  if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), message: "Too many payment links for this server", retry_after: take.retryAfter });
  take.release();
  try {
    return Response.json({ url: await make(), stars, renews });
  } catch (error) {
    logger.warn(`Stars invoice for license ${license.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    return jsonError(failure("PROVIDER_FAILED", "Telegram didn't answer; try again in a minute", 502));
  }
};

/** POST /api/v2/license/stars: the plugin's Stars link for its own license (since 7.0, TASK-10.12). */
export const handleLicenseStars = (deps: AllayDeps) => async (req: Request, server?: Server<undefined>): Promise<Response> => {
  if (req.method !== "POST") return jsonError(apierror(API_ERRORS.METHOD_NOT_SUPPORTED));
  const caller = await identify(deps.billing, req);
  if (caller instanceof ApiFailure) return jsonError(caller.toApiError());
  if (!caller.license || !deps.billing.enabled) return jsonError(apierror(API_ERRORS.BILLING_UNAVAILABLE));
  const response = await starsInvoice(deps, caller.license, req, server);
  response.headers.set("Cache-Control", "no-store");
  return response;
};
