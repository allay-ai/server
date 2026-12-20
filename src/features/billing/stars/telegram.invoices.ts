import type { LicenseRecord } from "../../../infrastructure/billing/licenses";
import type { PromoRecord } from "../../../infrastructure/billing/commerce";
import { type Billing, serverName } from "../../../entities/license/lib/billing";
import { type BuiltInPlan, type Plan, customName } from "../../../entities/license/lib/plans";
import { isOfferPlan } from "../offers";
import { starsWith } from "../promos";
import { tierName, tierOf } from "../../../entities/license/lib/tiers";
import { sells } from "../providers";
import { checkTopup, starAmountOk, starTopupUsd, TOPUP_PLAN } from "../topups";
import type { TelegramApi } from "../../../infrastructure/telegram/telegram.client";
import { fill, languageOf, textsOf } from "./telegram.texts";

/**
 * Stars invoices as links (since 7.0): `createInvoiceLink` makes a link that opens Telegram's payment form at once,
 * without a talk with the bot. The bot's buttons used them first; since TASK-10.12 (decision-11) the server's cabinet
 * and the plugin ask for the same links, so a server pays in Stars without a claim code, and since TASK-10.9 only they do. Pre-checkout checks every
 * payload again, since a link can be kept or forwarded.
 */

/** Telegram allows only this period for Stars subscriptions: 30 days. */
export const SUBSCRIPTION_PERIOD = 2_592_000;

/** A plan's price in Stars, lowered by [promo] where it lowers that plan. */
export const priceOf = (plan: Plan, promo?: PromoRecord) => (promo ? (starsWith(plan, promo) ?? plan.stars) : plan.stars) ?? 0;

/** An invoice for [plan], lowered by [promo] (since 7.0), whose code rides in the payload so the payment counts it. */
export const invoice = async (api: TelegramApi, language: string, license: LicenseRecord, plan: Plan, promo?: PromoRecord) => {
  const t = textsOf(language);
  const offer = isOfferPlan(plan.id);
  const title = offer ? t.offer_title : plan.custom ? `Allay · ${customName(plan, languageOf(language))}`.slice(0, 32) : t.invoice_title[plan.id as BuiltInPlan];
  const renews = plan.subscription ? [t.custom_renews] : [];
  const description = offer
    ? [fill(t.offer_description, { server: serverName(license), days: plan.days, tier: tierName(tierOf(plan.tier), languageOf(language)) }), ...renews].join(" ")
    : plan.custom
      ? plan.description ?? [fill(plan.kind === "solo" ? t.custom_solo : t.custom_server, { server: serverName(license), days: plan.days }), ...renews].join(" ")
      : fill(t.invoice_description[plan.id as BuiltInPlan], { server: serverName(license) });
  return api.call<string>("createInvoiceLink", {
    title,
    description: description.slice(0, 255),
    payload: `${plan.id}:${license.id}${promo ? `:${promo.code}` : ""}`,
    currency: "XTR",
    prices: [{ label: title, amount: priceOf(plan, promo) }],
    ...(plan.subscription ? { subscription_period: SUBSCRIPTION_PERIOD } : {}),
  });
};

/**
 * A top-up's invoice (since 7.0, TASK-10.6): [stars] once, payload `topup:<license>:<stars>`, which pre-checkout checks
 * again. The server panel and the plugin ask for it (`billing/stars.controller.ts`); the bot sells nothing since TASK-10.9.
 */
export const topupInvoice = (api: TelegramApi, language: string, license: LicenseRecord, stars: number) => {
  const t = textsOf(language);
  return api.call<string>("createInvoiceLink", {
    title: t.topup_title,
    description: fill(t.topup_description, { server: serverName(license) }).slice(0, 255),
    payload: `${TOPUP_PLAN}:${license.id}:${stars}`,
    currency: "XTR",
    prices: [{ label: t.topup_title, amount: stars }],
  });
};

/** Whether [stars] may top [license] up now: in the bounds, on a paid plan, within 30 days' room, in Stars at all. */
export const topupAllowed = async (billing: Billing, license: LicenseRecord, stars: number) =>
  sells("stars") && (await checkTopup(billing, license, starTopupUsd(stars), starAmountOk(stars))).ok;
