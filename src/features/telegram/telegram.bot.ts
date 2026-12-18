import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { logger } from "../../shared/logging/logger";
import { type Billing, quotaFor, serverName, sha256 } from "../billing/billing";
import { accountOf } from "../billing/account";
import { type BuiltInPlan, type Plan, customName, kindOf, planOf, soloOn, starPlans } from "../billing/plans";
import { isOfferPlan, offersFor, planFor, resolvePlan } from "../billing/offers";
import { checkPromo, countUse, redeemGift, starsWith } from "../billing/promos";
import { tierName, tierOf, tiers } from "../billing/tiers";
import type { PromoRecord } from "../../infrastructure/billing/commerce";
import { sells } from "../billing/providers";
import { methodOf } from "../billing/methods";
import { releaseSolo } from "../billing/solo";
import { alongside, book, bookTopup, refundPayment, stopRenewal, unbook } from "../billing/payments";
import { TOPUP_PLAN, starTopupUsd } from "../billing/topups";
import { limitOf } from "../billing/account";
import { MoveRefused, moveLicense } from "../billing/transfer";
import { issueLink } from "../panel/panel";
import { invoice, priceOf, topupAllowed, topupInvoice } from "./telegram.invoices";
import type { SuccessfulPayment, TelegramApi, TelegramUser, Update } from "./telegram.client";
import { settings } from "../settings/settings";
import { PLAN_NAMES, dateIn, fill, languageOf, textsOf } from "./telegram.texts";

type Button = { text: string; callback_data?: string; url?: string };

const say = (api: TelegramApi, chat: number, text: string, buttons?: Button[][]) =>
  api.call("sendMessage", { chat_id: chat, text, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) });

/** Puts [text] in place of the message a button sat on, so going between the list and a server keeps one message. */
const show = (api: TelegramApi, chat: number, message: number | undefined, text: string, buttons: Button[][]) =>
  message === undefined
    ? say(api, chat, text, buttons)
    : api.call("editMessageText", { chat_id: chat, message_id: message, text, reply_markup: { inline_keyboard: buttons } });

/** The site's install section and the guide, in the visitor's language where the site has it. */
const SITE_LOCALES = ["ru", "es"];
const installUrl = (language: string) => `https://allay.chat/${SITE_LOCALES.includes(language) ? `${language}/` : ""}#install`;
const GUIDE_URL = "https://allay.chat/wiki/plugin/installation/";

/** What Allay is and how to link a server, with the way to the download; and to this account's servers when it has some. */
const onboarding = (api: TelegramApi, chat: number, language: string, hasServers: boolean) => {
  const t = textsOf(language);
  const buttons: Button[][] = [[{ text: t.download_button, url: installUrl(language) }, { text: t.guide_button, url: GUIDE_URL }]];
  if (hasServers) buttons.push([{ text: t.servers_button, callback_data: "list" }]);
  return say(api, chat, t.welcome, buttons);
};

/** A license buys the plans of its kind with a price in Stars; Solo ones only while SOLO_PLANS is on, none while PAYMENT_PROVIDERS leaves Stars out. */
const forSale = (license: LicenseRecord): Plan[] => (!sells("stars") || (kindOf(license) === "solo" && !soloOn()) ? [] : starPlans(kindOf(license)));

/**
 * Whether [plan] may be paid for [license] at pre-checkout: a plan of its kind with a price in Stars, on sale or not, so
 * a subscription to a plan taken off sale (or bought before Stars were turned off) still renews. A personal offer only
 * for the license it was made for (since 7.0).
 */
const payable = async (billing: Billing, license: LicenseRecord, plan: Plan) =>
  plan.kind === kindOf(license) && plan.stars !== null && (kindOf(license) !== "solo" || soloOn()) && (await planFor(billing, license, plan));

/** A plan's name in the bot: its text for a built-in one, the name allay.toml or the offer gives one of your own. */
const nameOf = (language: string, plan: Plan, form: "button" | "list" = "button") =>
  plan.custom ? customName(plan, languageOf(language)) : form === "list" ? textsOf(language).plan[plan.id as BuiltInPlan] : PLAN_NAMES[languageOf(language)][plan.id as BuiltInPlan];

/**
 * What the bot offers [license] now: no second subscription to the plan that renews, since Telegram would charge both.
 * Another plan is a switch (TASK-10.5), whose payment ends the running subscription. Pre-checkout doesn't ask this, so
 * the running subscription's renewals pass.
 */
const offered = async (billing: Billing, license: LicenseRecord): Promise<Plan[]> => {
  // The license's personal offers first (since 7.0), then the plans, each tier after the one below it.
  const offers = forSale(license).length ? (await offersFor(billing, license)).filter((plan) => plan.stars !== null) : [];
  const all = [...offers, ...forSale(license)];
  const second = await Promise.all(all.map((plan) => (plan.subscription ? alongside(billing, license, plan) : false)));
  return all.filter((_, i) => !second[i]);
};

/**
 * Promo codes in the bot (since 7.0). A code someone entered stays with their account and that license for an hour,
 * and the plans, the buttons, and the invoice use it. In memory, as the backend runs as one instance: a restart only
 * means entering it again.
 */
const PROMO_TTL = 3_600_000;
const entered = new Map<string, { code: string; at: number }>();
/** Accounts that pressed “Enter a promo code” and owe the code in their next message, with the license it's for. */
const awaiting = new Map<number, { license: string; at: number }>();
/** A code /promo got from an account with several servers, until it picks one. */
const picking = new Map<number, { code: string; at: number }>();

const fresh = <T extends { at: number }>(entry: T | undefined, now: number) => (entry && now - entry.at < PROMO_TTL ? entry : undefined);
const prune = (now: number) => {
  for (const map of [entered, awaiting, picking, restoring, asking] as Array<Map<unknown, { at: number }>>) {
    if (map.size > 10_000) for (const [key, value] of map) if (now - value.at >= PROMO_TTL) map.delete(key);
  }
};

/** The discount code an account entered for a license and that still works, or nothing. */
const promoFor = async (billing: Billing, user: number, license: LicenseRecord): Promise<PromoRecord | undefined> => {
  const code = fresh(entered.get(`${user}:${license.id}`), billing.now().getTime())?.code;
  if (!code) return undefined;
  const checked = await checkPromo(billing, code, license);
  return checked.ok && checked.promo.kind !== "gift" ? checked.promo : undefined;
};

const planButtons = (language: string, license: LicenseRecord, offer: Plan[], promo?: PromoRecord): Button[][] => [
  ...offer.map((plan) => [
    {
      text: isOfferPlan(plan.id)
        ? fill(textsOf(language).offer_button, { stars: priceOf(plan) })
        : fill(textsOf(language).plan_button, { plan: nameOf(language, plan), stars: priceOf(plan, promo) }),
      callback_data: `buy:${plan.id}:${license.id}`,
    },
  ]),
  [{ text: textsOf(language).promo_button, callback_data: `promo:${license.id}` }],
];

/** The heading of a tier in the list: Basic's and Advanced's own lines, a tier of your own by its name. */
const tierHeading = (language: string, id: string) => {
  const t = textsOf(language);
  return id === "basic" ? t.tier_basic : id === "advanced" ? t.tier_advanced : tierName(tierOf(id), languageOf(language));
};

const planList = (language: string, offer: Plan[], promo?: PromoRecord) => {
  const t = textsOf(language);
  const contact = settings.get("SUPPORT_CONTACT")?.trim();
  const price = (plan: Plan) => {
    const now = priceOf(plan, promo);
    return now !== plan.stars ? fill(t.price_promo, { stars: now, old: plan.stars ?? 0 }) : `${now} ⭐`;
  };
  const offers = offer.filter((plan) => isOfferPlan(plan.id));
  const rest = offer.filter((plan) => !isOfferPlan(plan.id));
  // Plans by tier, Basic first; a heading only when there's more than one tier to tell apart.
  const sold = tiers().filter((tier) => rest.some((plan) => plan.tier === tier.id));
  const lines = sold.flatMap((tier, i) => [
    ...(sold.length > 1 ? [...(i ? [""] : []), tierHeading(language, tier.id)] : []),
    ...rest.filter((plan) => plan.tier === tier.id).map((plan) => `• ${nameOf(language, plan, "list")} — ${price(plan)}`),
  ]);
  const personal = offers.map((plan) => fill(t.offer_line, { tier: tierName(tierOf(plan.tier), languageOf(language)), days: plan.days, stars: priceOf(plan) }));
  return [
    t.plans,
    "",
    ...(personal.length ? [...personal, ""] : []),
    ...lines,
    ...(promo ? ["", fill(t.promo_applied, { code: promo.code })] : []),
    ...(contact ? ["", fill(t.more, { contact })] : []),
  ].join("\n");
};

const showPlans = async (billing: Billing, api: TelegramApi, chat: number, language: string, license: LicenseRecord, user?: number) => {
  const offer = await offered(billing, license);
  const promo = user !== undefined ? await promoFor(billing, user, license) : undefined;
  return offer.length ? say(api, chat, `${planList(language, offer, promo)}`, planButtons(language, license, offer, promo)) : say(api, chat, `⚠️ ${textsOf(language).unavailable}`);
};

/**
 * A code someone entered for [license]: a gift adds its days and budget at once, a discount stays for an hour and
 * shows the plans with it. A few tries an hour per account, so codes aren't guessed one by one.
 */
const applyPromo = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, license: LicenseRecord, raw: string) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const now = billing.now().getTime();
  prune(now);
  const take = billing.limits.promos.take(`telegram:${from.id}`, now);
  if (!take.ok) return say(api, chat, `⚠️ ${t.promo_bad}`);
  take.release();
  const checked = await checkPromo(billing, raw, license);
  if (!checked.ok) return say(api, chat, `⚠️ ${t.promo_bad}`);
  const { promo } = checked;
  if (promo.kind === "gift") {
    const done = await redeemGift(billing, promo.code, license);
    if (!done.ok) return say(api, chat, `⚠️ ${t.promo_bad}`);
    const tier = tierName(tierOf(promo.gift?.tier), languageOf(language));
    return say(api, chat, fill(t.promo_gift, { code: promo.code, days: promo.gift?.days ?? 0, tier, server: serverName(license) }), [[{ text: t.servers_button, callback_data: "list" }]]);
  }
  entered.set(`${from.id}:${license.id}`, { code: promo.code, at: now });
  return showPlans(billing, api, chat, language, license, from.id);
};

/**
 * /start <claim code>: ties the server to this Telegram account and offers the plans. Since 7.0 a promo code may follow
 * the claim code's 16 characters, when the pay page sends someone here with one.
 */
const claim = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, start: string) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const code = start.slice(0, 16);
  const promo = start.slice(16);
  // Since 7.0 the code isn't used up here: the site's pay page reads the same one for its 24 hours.
  const license = await billing.licenses.byClaim(sha256(code), billing.now());
  if (!license || license.revoked_at) return say(api, chat, `⌛ ${t.claim_failed}`);
  // The code came from an operator's /allay link: it proves access to the server, not that this account pays for it.
  // While the previous account's own Stars hold the server, the new one only sees it and may ask for it (TASK-10.11).
  const previous = license.telegram_user_id;
  if (previous !== undefined && previous !== from.id) {
    if (await holds(billing, license, previous)) return viewOnly(billing, api, chat, from, license);
    await handOver(billing, api, license);
  }
  return take(billing, api, chat, from, license, promo);
};

/** Ties [license] to this account and goes on as a claim does: a promo code, a restore, or the plans. */
const take = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, license: LicenseRecord, promo = "") => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const moved = license.telegram_user_id !== from.id;
  await billing.licenses.update(license.id, { telegram_user_id: from.id, telegram_chat_id: chat, language, ...(moved ? { handover: undefined } : {}) });
  logger.info(`License ${license.id} claimed in Telegram`);
  await say(api, chat, `${fill(t.claimed, { server: serverName(license) })}`);
  const claimed = { ...license, telegram_user_id: from.id };
  if (promo) return applyPromo(billing, api, chat, from, claimed, promo);
  const sources = await sourcesFor(billing, from.id, claimed);
  if (sources.length) return offerRestore(billing, api, chat, from, claimed, sources);
  return showPlans(billing, api, chat, language, claimed, from.id);
};

/**
 * Stars restore (since 7.0): an operator who lost license.key links the new server here, and this account moves what
 * it paid for another of its servers onto it (`moveLicense`, the same move as a card receipt on the pay page). The
 * new license is the one this account claimed last, kept here for 15 minutes, never what a button says: a button names
 * only the source, which has to be this account's own. A stolen code of the new license moves nothing but the thief's
 * own Stars.
 */
const RESTORE_TTL = 900_000;
const MOVES_PER_30_DAYS = 3;
const restoring = new Map<number, { license: string; at: number }>();

type Source = { license: LicenseRecord; paidUntil: Date; mixed: boolean };

/**
 * The licenses [user] may move to [to]: linked to this account now, of the same kind, neither blocked nor revoked, with
 * a window this account paid in Stars still open. Where a card or another account paid for something that runs now,
 * the source is `mixed`, and only support moves it: nobody takes someone else's money along.
 */
const sourcesFor = async (billing: Billing, user: number, to: LicenseRecord): Promise<Source[]> => {
  const now = billing.now();
  const sources: Source[] = [];
  for (const license of await billing.licenses.ofTelegram(user)) {
    if (license.id === to.id || license.revoked_at || license.blocked_at || kindOf(license) !== kindOf(to)) continue;
    const open = (await billing.licenses.grants(license.id)).filter((g) => !g.trial && g.payment && g.ends > now);
    const live = new Set(open.map((g) => g.payment));
    if (license.renews && license.subscription_charge_id) live.add(license.subscription_charge_id);
    const active = (await billing.licenses.payments({ license: license.id, limit: 1000 })).filter((p) => !p.refunded_at && live.has(p.charge_id));
    const mine = active.filter((p) => methodOf(p) === "stars" && p.telegram_user_id === user);
    if (!mine.length) continue;
    const quota = await quotaFor(billing, license);
    if (!quota.active || !quota.paidUntil) continue;
    sources.push({ license, paidUntil: quota.paidUntil, mixed: mine.length < active.length });
  }
  return sources;
};

const supportLine = (language: string) => {
  const contact = settings.get("SUPPORT_CONTACT")?.trim();
  return contact ? fill(textsOf(language).restore_support, { contact }) : undefined;
};

/** After a claim: the servers this account paid for that could move here, and the way to the plans instead. */
const offerRestore = (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, to: LicenseRecord, sources: Source[]) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  restoring.set(from.id, { license: to.id, at: billing.now().getTime() });
  const support = sources.some((s) => s.mixed) ? supportLine(language) : undefined;
  const lines = [
    fill(t.restore_offer, { server: serverName(to) }),
    "",
    ...sources.map((s) => fill(s.mixed ? t.restore_mixed : t.restore_line, { server: serverName(s.license), date: dateIn(language, s.paidUntil) })),
    ...(support ? ["", support] : []),
  ];
  const buttons: Button[][] = sources
    .filter((s) => !s.mixed)
    .map((s) => [{ text: fill(t.restore_button, { server: serverName(s.license) }).slice(0, 64), callback_data: `restore:${s.license.id}` }]);
  buttons.push([{ text: t.restore_plans_button, callback_data: `plans:${to.id}` }]);
  return say(api, chat, lines.join("\n"), buttons);
};

/** The `restore:<source>` button: everything is checked again, since the offer may be minutes old. */
const restore = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, source: LicenseRecord) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const now = billing.now();
  const wanted = restoring.get(from.id);
  const to = wanted && now.getTime() - wanted.at < RESTORE_TTL ? await billing.licenses.get(wanted.license) : null;
  // The new license is still this account's, and its code from /allay link still works.
  if (!to || to.revoked_at || to.telegram_user_id !== from.id || !to.claim_hash || !to.claim_expires || to.claim_expires <= now) {
    return say(api, chat, `⌛ ${t.restore_expired}`);
  }
  const found = (await sourcesFor(billing, from.id, to)).find((s) => s.license.id === source.id);
  if (!found) return say(api, chat, `⚠️ ${t.unavailable}`);
  if (found.mixed) {
    const support = supportLine(language);
    return say(api, chat, [fill(t.restore_mixed, { server: serverName(found.license), date: dateIn(language, found.paidUntil) }), ...(support ? [support] : [])].join("\n"));
  }
  if ((await billing.licenses.movedBy(from.id, new Date(now.getTime() - 30 * 86_400_000))) >= MOVES_PER_30_DAYS) return say(api, chat, `⚠️ ${t.restore_limit}`);
  try {
    await moveLicense(billing, found.license, to, { telegram: from.id });
  } catch (error) {
    if (!(error instanceof MoveRefused)) throw error;
    if (error.code === "RELEASE_WAIT" && error.until) return say(api, chat, `⏳ ${fill(t.release_wait, { date: dateIn(language, error.until) })}`);
    if (error.code === "ALREADY_RENEWING") return say(api, chat, `⚠️ ${fill(t.restore_busy, { server: serverName(to) })}`);
    return say(api, chat, `⚠️ ${t.unavailable}`);
  }
  restoring.delete(from.id);
  const moved = (await billing.licenses.get(to.id)) ?? to;
  const quota = await quotaFor(billing, moved);
  return say(api, chat, fill(t.restore_done, { from: serverName(found.license), server: serverName(moved), date: dateIn(language, quota.paidUntil ?? found.paidUntil) }), [
    [{ text: t.servers_button, callback_data: "list" }],
  ]);
};

/**
 * A server goes to another Telegram account whose previous one holds nothing of its own there (no Stars window or
 * subscription of its own): nothing is stopped, since a card subscription doesn't depend on Telegram. It hears why.
 */
const handOver = async (billing: Billing, api: TelegramApi, license: LicenseRecord) => {
  logger.info(`License ${license.id} moved to another Telegram account`);
  if (license.telegram_chat_id === undefined) return;
  const language = license.language ?? "en";
  const quota = await quotaFor(billing, license);
  const text = quota.active && quota.paidUntil
    ? fill(textsOf(language).taken_paid, { server: serverName(license), date: dateIn(language, quota.paidUntil) })
    : fill(textsOf(language).taken, { server: serverName(license) });
  await say(api, license.telegram_chat_id, `${text}`).catch(() => undefined);
};

/** The license's subscription when [user] pays it in Stars, or null: only its payer stops or resumes it. */
const ownSubscription = async (billing: Billing, license: LicenseRecord, user: number) => {
  if (!license.subscription_charge_id) return null;
  const payment = await billing.licenses.payment(license.subscription_charge_id);
  return payment && methodOf(payment) === "stars" && payment.telegram_user_id === user && !payment.refunded_at ? payment : null;
};

/**
 * Whether [user]'s own Stars hold [license] (TASK-10.11): its Stars subscription renews it, or a plan's window one of
 * its payments opened still runs. Trials, top-ups, budgets given by hand, and cards don't count.
 */
const holds = async (billing: Billing, license: LicenseRecord, user: number) => {
  if (license.renews && (await ownSubscription(billing, license, user))) return true;
  const now = billing.now();
  const open = new Set((await billing.licenses.grants(license.id)).filter((g) => !g.trial && !g.topup && g.payment && g.ends > now).map((g) => g.payment));
  if (!open.size) return false;
  const payments = await billing.licenses.payments({ license: license.id, limit: 1000 });
  return payments.some((p) => open.has(p.charge_id) && !p.refunded_at && methodOf(p) === "stars" && p.telegram_user_id === user);
};

/**
 * Hand-overs (since 7.0, TASK-10.11, decision-10). A fresh claim code from /allay link no longer takes a server from
 * the account that pays for it in Stars: the new account sees the server and may ask for it. The payer agrees or keeps
 * it; without an answer in HANDOVER_DAYS it moves anyway. Either way what was paid stays on the license, the payer's
 * Stars subscription stops renewing (Telegram keeps it to the period's end), and only its payer could resume it.
 * The button works for the account that opened the code in the last hour, while the code still lasts.
 */
const ASK_TTL = 3_600_000;
const asking = new Map<number, { license: string; at: number }>();
const DAY = 86_400_000;

const dueOf = (from: Date) => new Date(from.getTime() + settings.get("HANDOVER_DAYS") * DAY);

/** What the new account sees: the server's state and the way to ask for it, or that it asked already. */
const viewOnly = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, license: LicenseRecord) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  asking.set(from.id, { license: license.id, at: billing.now().getTime() });
  const view = card(language, { license, quota: (await accountOf(billing, license)).quota, mine: false }, false).text;
  const mine = license.handover?.to === from.id ? license.handover : undefined;
  if (mine) return say(api, chat, [view, "", fill(t.handover_asked, { server: serverName(license), date: dateIn(language, dueOf(mine.at)) })].join("\n"));
  return say(api, chat, [view, "", fill(t.handover_view, { server: serverName(license), date: dateIn(language, dueOf(billing.now())) })].join("\n"), [
    [{ text: t.handover_ask_button, callback_data: `handask:${license.id}` }],
  ]);
};

/** The `handask:<license>` button: asks the payer, who gets the choice; a newer request replaces an older one. */
const askHandover = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, licenseId: string) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const now = billing.now();
  const wanted = asking.get(from.id);
  const license = wanted && wanted.license === licenseId && now.getTime() - wanted.at < ASK_TTL ? await billing.licenses.get(licenseId) : null;
  if (!license || license.revoked_at || license.blocked_at || !license.claim_expires || license.claim_expires <= now) return say(api, chat, `⌛ ${t.claim_failed}`);
  const payer = license.telegram_user_id;
  // The payer's Stars ran out or it's this account's already: the server is free to take.
  if (payer === undefined || payer === from.id || !(await holds(billing, license, payer))) {
    asking.delete(from.id);
    if (payer !== undefined && payer !== from.id) await handOver(billing, api, license);
    return take(billing, api, chat, from, license);
  }
  if (license.handover?.to === from.id) return say(api, chat, fill(t.handover_asked, { server: serverName(license), date: dateIn(language, dueOf(license.handover.at)) }));
  const limit = billing.limits.handovers.take(license.id, now.getTime());
  if (!limit.ok) return say(api, chat, `⚠️ ${t.handover_later}`);
  limit.release();
  await billing.licenses.update(license.id, { handover: { to: from.id, chat, language, at: now } });
  logger.info(`License ${license.id}: another Telegram account asked for it`);
  if (license.telegram_chat_id !== undefined) {
    const theirs = license.language ?? "en";
    const t2 = textsOf(theirs);
    const quota = await quotaFor(billing, license);
    const text = fill(t2.handover_request, {
      server: serverName(license),
      date: quota.paidUntil ? dateIn(theirs, quota.paidUntil) : "—",
      due: dateIn(theirs, dueOf(now)),
    });
    await say(api, license.telegram_chat_id, text, [
      [{ text: t2.handover_yes_button, callback_data: `handyes:${license.id}` }],
      [{ text: t2.handover_no_button, callback_data: `handno:${license.id}` }],
    ]).catch(() => undefined);
  }
  return say(api, chat, fill(t.handover_asked, { server: serverName(license), date: dateIn(language, dueOf(now)) }));
};

/**
 * Moves [license] to the account that asked for it, with its payer's consent or after HANDOVER_DAYS without an answer:
 * the payer's own Stars subscription stops renewing, everything paid stays, and both accounts hear it.
 */
const completeHandover = async (billing: Billing, api: TelegramApi, license: LicenseRecord, agreed: boolean) => {
  const asked = license.handover;
  if (!asked) return;
  const payer = license.telegram_user_id;
  if (payer !== undefined && license.renews && (await ownSubscription(billing, license, payer))) await stopRenewal(billing, license);
  await billing.licenses.update(license.id, { telegram_user_id: asked.to, telegram_chat_id: asked.chat, language: asked.language, handover: undefined });
  logger.info(`License ${license.id} moved to another Telegram account ${agreed ? "with its payer's consent" : "after its payer didn't answer"}`);
  const quota = await quotaFor(billing, license);
  if (license.telegram_chat_id !== undefined) {
    const theirs = license.language ?? "en";
    const t = textsOf(theirs);
    const date = quota.paidUntil ? dateIn(theirs, quota.paidUntil) : undefined;
    const text = agreed
      ? fill(t.handover_given, { server: serverName(license), date: date ?? "—" })
      : quota.active && date ? fill(t.taken_paid, { server: serverName(license), date }) : fill(t.taken, { server: serverName(license) });
    await say(api, license.telegram_chat_id, text).catch(() => undefined);
  }
  const t = textsOf(asked.language);
  await say(api, asked.chat, fill(t.handover_done, { server: serverName(license) }), [[{ text: t.servers_button, callback_data: "list" }]]).catch(() => undefined);
};

/** The payer's `handyes:` and `handno:` buttons. */
const answerHandover = async (billing: Billing, api: TelegramApi, chat: number, language: string, license: LicenseRecord, agreed: boolean) => {
  const t = textsOf(language);
  const asked = license.handover;
  if (!asked) return say(api, chat, t.handover_gone);
  if (agreed) return completeHandover(billing, api, license, true);
  await billing.licenses.update(license.id, { handover: undefined });
  logger.info(`License ${license.id}: its payer kept it`);
  await say(api, asked.chat, fill(textsOf(asked.language).handover_declined, { server: serverName(license) })).catch(() => undefined);
  return say(api, chat, fill(t.handover_kept, { server: serverName(license) }));
};

/**
 * Hand-overs nobody answered in HANDOVER_DAYS go through; the backend looks every hour. A revoked license's request
 * goes away, a blocked one's waits for the block to end.
 */
export const finishHandovers = async (billing: Billing) => {
  const api = billing.bot.api;
  if (!api) return 0;
  const due = await billing.licenses.handoversDue(new Date(billing.now().getTime() - settings.get("HANDOVER_DAYS") * DAY));
  let done = 0;
  for (const license of due) {
    if (license.revoked_at) {
      await billing.licenses.update(license.id, { handover: undefined });
      continue;
    }
    if (license.blocked_at) continue;
    await completeHandover(billing, api, license, false);
    done++;
  }
  return done;
};

/** [mine]: the license's subscription is this account's own Stars, which only its payer stops or resumes. */
type Card = { license: LicenseRecord; quota: Awaited<ReturnType<typeof quotaFor>>; mine: boolean };

const cardsOf = async (billing: Billing, from: TelegramUser): Promise<Card[]> => {
  const licenses = (await billing.licenses.ofTelegram(from.id)).filter((l) => !l.revoked_at);
  // The same account the plugin and the site read (TASK-10.4); the bot sells Stars only, so no country.
  return Promise.all(
    licenses.map(async (license) => ({ license, quota: (await accountOf(billing, license)).quota, mine: !!(await ownSubscription(billing, license, from.id)) })),
  );
};

/** 🟢 paid with limit left, 🔴 paid but spent, ⚪️ not paid. */
const mark = ({ quota }: Card) => (!quota.active || !quota.paidUntil ? "⚪️" : quota.remaining > 0 ? "🟢" : "🔴");

/** One server: its state, its limit, and what can be done with it. */
const card = (language: string, { license, quota, mine }: Card, back: boolean) => {
  const t = textsOf(language);
  const lines = [`${serverName(license)}`, ""];
  if (!quota.active || !quota.paidUntil) {
    lines.push(`⚪️ ${t.status_inactive}`);
  } else {
    lines.push(`🟢 ${fill(t.status_active, { date: dateIn(language, quota.paidUntil) })}`);
    lines.push(
      quota.remaining > 0 && quota.resetsAt
        ? `${fill(t.status_quota, { percent: quota.usedPercent, date: dateIn(language, quota.resetsAt) })}`
        : `🔴 ${t.status_quota_spent}`,
    );
    if (license.renews) lines.push(`${t.status_renews}`);
  }
  if (kindOf(license) === "solo") lines.push(`${license.player ? t.status_solo_bound : t.status_solo_free}`);
  const buttons: Button[][] = [[{ text: t.renew_button, callback_data: `plans:${license.id}` }]];
  if (mine && quota.active) {
    buttons.push([
      license.renews
        ? { text: `⏸ ${t.stop_button}`, callback_data: `stop:${license.id}` }
        : { text: `${t.resume_button}`, callback_data: `resume:${license.id}` },
    ]);
  }
  if (kindOf(license) === "solo" && license.player) buttons.push([{ text: t.release_button, callback_data: `release:${license.id}` }]);
  buttons.push(back ? [{ text: t.back_button, callback_data: "list" }] : [{ text: t.howto_button, callback_data: "howto" }]);
  return { text: lines.join("\n"), buttons };
};

/**
 * /status and the list button: one server opens as its card; several are a list of buttons, each opening its card in
 * the same message. An account without servers gets the onboarding.
 */
const status = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, message?: number) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const cards = await cardsOf(billing, from);
  if (!cards.length) return onboarding(api, chat, language, false);
  if (cards.length === 1) {
    const one = card(language, cards[0], false);
    return show(api, chat, message, one.text, one.buttons);
  }
  const lines = [t.status_title, ""];
  for (const each of cards) {
    const state = !each.quota.active || !each.quota.paidUntil ? t.status_inactive : each.quota.remaining > 0 ? fill(t.status_active, { date: dateIn(language, each.quota.paidUntil) }) : t.status_quota_spent;
    lines.push(`${mark(each)} ${serverName(each.license)} · ${state}`);
  }
  const buttons: Button[][] = cards.map((each) => [{ text: `${mark(each)} ${serverName(each.license)}`, callback_data: `server:${each.license.id}` }]);
  buttons.push([{ text: t.howto_button, callback_data: "howto" }]);
  return show(api, chat, message, lines.join("\n"), buttons);
};

const callback = async (billing: Billing, api: TelegramApi, query: NonNullable<Update["callback_query"]>) => {
  const language = languageOf(query.from.language_code);
  const t = textsOf(language);
  const chat = query.message?.chat.id ?? query.from.id;
  const [action, a, b] = (query.data ?? "").split(":");
  // Buttons that belong to no one license: the list of servers and the way to link one.
  if (action === "list" || action === "howto") {
    await api.call("answerCallbackQuery", { callback_query_id: query.id });
    if (action === "list") return status(billing, api, chat, query.from, query.message?.message_id);
    return onboarding(api, chat, language, true);
  }
  // Since 7.0 (TASK-10.11): an account that opened a server's code asks its payer for it; the server isn't its yet.
  if (action === "handask") {
    await api.call("answerCallbackQuery", { callback_query_id: query.id });
    return askHandover(billing, api, chat, query.from, a ?? "");
  }
  const licenseId = action === "buy" ? b : a;
  const license = licenseId ? await billing.licenses.get(licenseId) : null;
  if (!license || license.revoked_at || license.telegram_user_id !== query.from.id) {
    return api.call("answerCallbackQuery", { callback_query_id: query.id, text: `${t.not_yours}`, show_alert: true });
  }
  await api.call("answerCallbackQuery", { callback_query_id: query.id });

  if (action === "server") {
    const one = card(language, { license, quota: (await accountOf(billing, license)).quota, mine: !!(await ownSubscription(billing, license, query.from.id)) }, true);
    return show(api, chat, query.message?.message_id, one.text, one.buttons);
  }
  if (action === "plans") return showPlans(billing, api, chat, language, license, query.from.id);
  if (action === "buy") {
    const plan = a ? await resolvePlan(billing, a) : undefined;
    if (!plan || !(await offered(billing, license)).some((p) => p.id === plan.id)) return say(api, chat, `⚠️ ${t.unavailable}`);
    // The code entered for this license, where it lowers this plan.
    const entered = await promoFor(billing, query.from.id, license);
    const promo = entered && starsWith(plan, entered) !== null ? entered : undefined;
    const link = await invoice(api, language, license, plan, promo);
    return say(api, chat, `${t.invoice_ready}`, [[{ text: fill(t.pay_button, { stars: priceOf(plan, promo) }), url: link }]]);
  }
  // Since 7.0: the next message is a promo code for this license; or the code /promo got goes to the server picked.
  if (action === "promo") {
    awaiting.set(query.from.id, { license: license.id, at: billing.now().getTime() });
    return api.call("sendMessage", { chat_id: chat, text: t.promo_ask, reply_markup: { force_reply: true } });
  }
  if (action === "promofor") {
    const wanted = fresh(picking.get(query.from.id), billing.now().getTime());
    picking.delete(query.from.id);
    if (!wanted) return say(api, chat, t.promo_ask);
    return applyPromo(billing, api, chat, query.from, license, wanted.code);
  }
  if (action === "topup") {
    const stars = Number(b);
    if (!(await topupAllowed(billing, license, stars))) return say(api, chat, `⚠️ ${t.unavailable}`);
    const link = await topupInvoice(api, language, license, stars);
    return say(api, chat, `${t.invoice_ready}`, [[{ text: fill(t.pay_button, { stars }), url: link }]]);
  }
  if (action === "release") return release(billing, api, chat, language, license);
  if (action === "restore") return restore(billing, api, chat, query.from, license);
  if (action === "handyes" || action === "handno") return answerHandover(billing, api, chat, language, license, action === "handyes");
  if (action === "stop" || action === "resume") {
    // Only its payer's own Stars subscription: a card one stops in the card provider's portal, and an account that got
    // the server from someone else can't stop or resume their subscription (TASK-10.11).
    const payment = await ownSubscription(billing, license, query.from.id);
    if (!payment) return say(api, chat, `⚠️ ${t.unavailable}`);
    await api.call("editUserStarSubscription", {
      user_id: payment.telegram_user_id,
      telegram_payment_charge_id: payment.charge_id,
      is_canceled: action === "stop",
    });
    await billing.licenses.update(license.id, action === "resume" ? { renews: true, stopped_at: undefined } : { renews: false, stopped_at: billing.now() });
    if (action === "resume") return say(api, chat, `${t.resumed}`);
    const quota = await quotaFor(billing, license);
    return say(api, chat, `⏸ ${fill(t.stopped, { date: quota.paidUntil ? dateIn(language, quota.paidUntil) : "—" })}`);
  }
};

/** The payer hands a Solo license to another player (`releaseSolo`), the same as on the site's pay page. */
const release = async (billing: Billing, api: TelegramApi, chat: number, language: string, license: LicenseRecord) => {
  const t = textsOf(language);
  const done = await releaseSolo(billing, license);
  if (done.kind === "wait") return say(api, chat, `⏳ ${fill(t.release_wait, { date: dateIn(language, done.until) })}`);
  return say(api, chat, `${fill(t.released, { server: serverName(license) })}`);
};

/** An invoice's payload: `<plan>:<license>`, and since 7.0 `:<promo code>` when one lowered it. */
const parsePayload = async (billing: Billing, payload: string) => {
  const [plan, license, promo] = payload.split(":");
  return { plan: plan ? await resolvePlan(billing, plan) : undefined, license, promo };
};

/** Telegram waits up to 10 seconds for this answer before it charges the Stars. */
const preCheckout = async (billing: Billing, api: TelegramApi, query: NonNullable<Update["pre_checkout_query"]>) => {
  if (query.invoice_payload.startsWith(`${TOPUP_PLAN}:`)) return topupPreCheckout(billing, api, query);
  const { plan, license, promo } = await parsePayload(billing, query.invoice_payload);
  const known = license ? await billing.licenses.get(license) : null;
  // A promo code in the payload (since 7.0) must still lower this plan for this license, and the price must be its.
  const checked = promo && plan && known ? await checkPromo(billing, promo, known, plan) : undefined;
  const price = plan ? (checked?.ok ? priceOf(plan, checked.promo) : plan.stars) : null;
  // The license's own account pays, or since 7.0 anyone while no other account's Stars hold it (TASK-10.12): an invoice
  // link someone kept or was forwarded can't take a server another account pays for (TASK-10.11).
  const allowed = !!known && (await mayPay(billing, known, query.from.id));
  const ok =
    !!plan && !!known && (await payable(billing, known, plan)) && !known.blocked_at && !known.revoked_at && allowed &&
    (!promo || !!checked?.ok) && query.currency === "XTR" && query.total_amount === price;
  await answerPreCheckout(api, query, ok, !!known && !allowed);
};

/** Telegram shows [error_message] in the payment form; a server another account pays for says so. */
const answerPreCheckout = (api: TelegramApi, query: NonNullable<Update["pre_checkout_query"]>, ok: boolean, elsewhere: boolean) => {
  const t = textsOf(languageOf(query.from.language_code));
  return api.call("answerPreCheckoutQuery", { pre_checkout_query_id: query.id, ok, ...(ok ? {} : { error_message: elsewhere ? t.paid_elsewhere : t.unavailable }) });
};

/** A top-up's pre-checkout: an account that may pay (`mayPay`), the Stars the payload names, and everything `checkTopup` asks. */
const topupPreCheckout = async (billing: Billing, api: TelegramApi, query: NonNullable<Update["pre_checkout_query"]>) => {
  const [, licenseId, raw] = query.invoice_payload.split(":");
  const stars = Number(raw);
  const known = licenseId ? await billing.licenses.get(licenseId) : null;
  const allowed = !!known && !known.revoked_at && (await mayPay(billing, known, query.from.id));
  const ok = !!known && allowed && query.currency === "XTR" && query.total_amount === stars && (await topupAllowed(billing, known, stars));
  await answerPreCheckout(api, query, ok, !!known && !allowed);
};

/**
 * Whether [user] may pay for [license] in Stars. Before 7.0 only the license's own account did, tied by a claim code
 * in the bot. Since TASK-10.12 (decision-11) the cabinet and the plugin hand out invoice links without a code, so
 * whoever pays first becomes the payer: anyone may pay while the license has no account, or its account's own Stars
 * don't hold it (`holds`, TASK-10.11). A server another account pays for stays that account's.
 */
const mayPay = async (billing: Billing, license: LicenseRecord, user: number) =>
  license.telegram_user_id === undefined || license.telegram_user_id === user || !(await holds(billing, license, license.telegram_user_id));

/**
 * The account that paid becomes the license's payer (since 7.0, TASK-10.12): the bot's /panel, the stop and resume
 * buttons, and the payer's notices follow it. Not when the license moved on or another account's Stars took hold
 * between pre-checkout and the payment; the payment still counts. The previous account hears it.
 */
const becomePayer = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, license: LicenseRecord): Promise<LicenseRecord> => {
  if (license.revoked_at || license.telegram_user_id === from.id || !(await mayPay(billing, license, from.id))) return license;
  const language = languageOf(from.language_code);
  await billing.licenses.update(license.id, { telegram_user_id: from.id, telegram_chat_id: chat, language, handover: undefined });
  logger.info(`License ${license.id}: the Telegram account that paid became its payer`);
  if (license.telegram_user_id !== undefined && license.telegram_chat_id !== undefined) {
    const theirs = license.language ?? "en";
    await say(api, license.telegram_chat_id, fill(textsOf(theirs).taken_payer, { server: serverName(license) })).catch(() => undefined);
  }
  return { ...license, telegram_user_id: from.id, telegram_chat_id: chat, language, handover: undefined };
};

/** A top-up paid in Stars: what the Stars paid buy, once per charge id. */
const paidTopup = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, payment: SuccessfulPayment) => {
  const [, licenseId] = payment.invoice_payload.split(":");
  const license = licenseId ? await billing.licenses.get(licenseId) : null;
  if (license) await becomePayer(billing, api, chat, from, license);
  const booked = await bookTopup(billing, {
    method: "stars",
    charge_id: payment.telegram_payment_charge_id,
    license: licenseId ?? "",
    plan: TOPUP_PLAN,
    stars: payment.total_amount,
    telegram_user_id: from.id,
    topup: starTopupUsd(payment.total_amount),
    recurring: false,
    first: false,
    owner: true,
  });
  const language = languageOf(from.language_code);
  if (booked.kind === "returned") return void (await say(api, chat, `${fill(textsOf(language).returned, { stars: payment.total_amount })}`).catch(() => undefined));
  if (booked.kind === "again") return;
  const plan = booked.license.plan ? planOf(booked.license.plan) : undefined;
  const percent = plan && limitOf(plan) > 0 ? Math.round((booked.usd / limitOf(plan)) * 100) : 0;
  const t = textsOf(booked.license.language ?? language);
  await say(api, chat, fill(t.topup_paid, { server: serverName(booked.license), percent }), [[{ text: t.servers_button, callback_data: "list" }]]);
};

/** Books a Stars payment once per charge id; Telegram may deliver the same payment twice. */
const paid = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, payment: SuccessfulPayment) => {
  if (payment.invoice_payload.startsWith(`${TOPUP_PLAN}:`)) return paidTopup(billing, api, chat, from, payment);
  const [plan, licenseId, promo] = payment.invoice_payload.split(":");
  const known = licenseId ? await billing.licenses.get(licenseId) : null;
  // A first payment by link makes its account the payer; a renewal changes nobody (TASK-10.12).
  const first = !payment.is_recurring || !!payment.is_first_recurring;
  const license = known && first ? await becomePayer(billing, api, chat, from, known) : known;
  const booked = await book(billing, {
    method: "stars",
    charge_id: payment.telegram_payment_charge_id,
    license: licenseId ?? "",
    plan: plan ?? "",
    stars: payment.total_amount,
    telegram_user_id: from.id,
    recurring: !!payment.is_recurring,
    first: !!payment.is_first_recurring,
    // The bot stops and resumes this charge for the license's owner, so only the owner's own subscription counts.
    owner: !!license && from.id === license.telegram_user_id,
  });
  if (booked.kind === "returned") {
    const language = languageOf(from.language_code);
    return void (await say(api, chat, `${fill(textsOf(language).returned, { stars: payment.total_amount })}`).catch(() => undefined));
  }
  if (booked.kind === "again") return;
  // A promo code counts on the payment it first lowered; a Stars subscription's renewals keep that price by themselves.
  if (promo && (!payment.is_recurring || payment.is_first_recurring)) await countUse(billing, promo, booked.license.id, payment.telegram_payment_charge_id, "stars", booked.plan.id);
  const language = booked.license.language ?? languageOf(from.language_code);
  const t = textsOf(language);
  await say(api, chat, `${fill(booked.renewal ? t.renewed : t.paid, { server: serverName(booked.license), date: dateIn(language, booked.paidUntil) })}`, [
    [{ text: t.servers_button, callback_data: "list" }],
  ]);
};

/** /refund <charge id>, for the bot's admins only. */
const refund = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, chargeId: string) => {
  if (!billing.bot.admins.includes(from.id)) return;
  const done = await refundPayment(billing, chargeId);
  if (!done) return say(api, chat, `No such payment, or it's refunded already: ${chargeId}`);
  const server = done.license ? serverName(done.license) : done.payment.license;
  return say(api, chat, fill(textsOf(languageOf(from.language_code)).refunded, { stars: done.payment.stars, server }));
};

/** One update from the webhook or from polling. */
export const handleUpdate = async (billing: Billing, api: TelegramApi, update: Update): Promise<void> => {
  if (update.pre_checkout_query) return preCheckout(billing, api, update.pre_checkout_query);
  if (update.callback_query) return void (await callback(billing, api, update.callback_query));
  const message = update.message;
  if (!message?.from) return;
  const chat = message.chat.id;
  if (message.successful_payment) return paid(billing, api, chat, message.from, message.successful_payment);
  if (message.refunded_payment) return void (await unbook(billing, message.refunded_payment.telegram_payment_charge_id));
  // Payments and claims belong to one person, so the bot works in private chats only.
  if (message.chat.type !== "private" || !message.text) return;
  const command = message.text.match(/^\/(\w+)(?:@\w+)?(?:\s+(\S+))?/);
  const language = languageOf(message.from.language_code);
  const t = textsOf(language);
  const hasServers = async () => (await billing.licenses.ofTelegram(message.from!.id)).some((l) => !l.revoked_at);
  switch (command?.[1]) {
    case "start":
      if (command[2]) return void (await claim(billing, api, chat, message.from, command[2]));
      return void (await onboarding(api, chat, language, await hasServers()));
    case "status":
      return void (await status(billing, api, chat, message.from));
    case "refund":
      if (command[2]) return void (await refund(billing, api, chat, message.from, command[2]));
      return;
    case "promo":
      return void (await promoCommand(billing, api, chat, message.from, command[2]));
    case "panel":
      return void (await panelCommand(billing, api, chat, message.from));
    default: {
      // The code someone owes after “Enter a promo code” (since 7.0).
      const waiting = fresh(awaiting.get(message.from.id), billing.now().getTime());
      if (waiting && !command) {
        awaiting.delete(message.from.id);
        const license = await billing.licenses.get(waiting.license);
        if (license && !license.revoked_at && license.telegram_user_id === message.from.id) return void (await applyPromo(billing, api, chat, message.from, license, message.text));
      }
      // Anything else: the steps for someone who came here first, the way to their servers for the rest.
      if (!(await hasServers())) return void (await onboarding(api, chat, language, false));
      return void (await say(api, chat, t.chatter, [
        [{ text: t.servers_button, callback_data: "list" }],
        [{ text: t.howto_button, callback_data: "howto" }],
      ]));
    }
  }
};

/**
 * /panel (since 7.0, decision-2): a one-time link into the panel of each server this account paid for in Stars and still
 * holds, by the same rules as /allay panel's, with the payer's role (TASK-10.7). A refunded payment doesn't count, and a
 * server someone else took over in the bot isn't this account's any more.
 */
const panelCommand = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser) => {
  const t = textsOf(languageOf(from.language_code));
  const now = billing.now().getTime();
  const buttons: Button[][] = [];
  for (const license of await billing.licenses.ofTelegram(from.id)) {
    if (license.revoked_at || license.blocked_at || license.telegram_user_id !== from.id) continue;
    const payments = await billing.licenses.payments({ license: license.id, limit: 1000 });
    if (!payments.some((p) => methodOf(p) === "stars" && p.telegram_user_id === from.id && !p.refunded_at)) continue;
    const take = billing.limits.panelLinks.take(license.id, now);
    if (!take.ok) continue;
    take.release();
    const link = await issueLink(billing, { tenant: `license:${license.id}`, role: "payer", issuer: "telegram" });
    buttons.push([{ text: serverName(license).slice(0, 64), url: link.url }]);
  }
  return buttons.length ? say(api, chat, t.panel_links, buttons) : say(api, chat, t.panel_none);
};

/** /promo <code> (since 7.0): for the one server of this account, or the one it picks; without a code, it asks for one. */
const promoCommand = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, code?: string) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const licenses = (await billing.licenses.ofTelegram(from.id)).filter((l) => !l.revoked_at);
  if (!licenses.length) return onboarding(api, chat, language, false);
  if (!code) {
    if (licenses.length === 1) {
      awaiting.set(from.id, { license: licenses[0]!.id, at: billing.now().getTime() });
      return api.call("sendMessage", { chat_id: chat, text: t.promo_ask, reply_markup: { force_reply: true } });
    }
    // Several servers: the code goes to the one picked, whose button asks for it.
    return say(api, chat, t.promo_button, licenses.map((l) => [{ text: serverName(l), callback_data: `promo:${l.id}` }]));
  }
  if (licenses.length === 1) return applyPromo(billing, api, chat, from, licenses[0]!, code);
  picking.set(from.id, { code, at: billing.now().getTime() });
  return say(api, chat, fill(t.promo_pick, { code: code.toUpperCase().slice(0, 32) }), licenses.map((l) => [{ text: serverName(l), callback_data: `promofor:${l.id}` }]));
};
