import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { logger } from "../../shared/logging/logger";
import { type Billing, quotaFor, serverName, sha256 } from "../billing/billing";
import { type BuiltInPlan, type Plan, customName, kindOf, soloOn, starPlans } from "../billing/plans";
import { isOfferPlan, offersFor, planFor, resolvePlan } from "../billing/offers";
import { checkPromo, countUse, redeemGift, starsWith } from "../billing/promos";
import { tierName, tierOf, tiers } from "../billing/tiers";
import type { PromoRecord } from "../../infrastructure/billing/commerce";
import { sells } from "../billing/providers";
import { methodOf } from "../billing/methods";
import { releaseSolo } from "../billing/solo";
import { book, refundPayment, renewing, stopRenewal, unbook } from "../billing/payments";
import type { SuccessfulPayment, TelegramApi, TelegramUser, Update } from "./telegram.client";
import { settings } from "../settings/settings";
import { PLAN_NAMES, dateIn, fill, languageOf, textsOf } from "./telegram.texts";

/** Telegram allows only this period for Stars subscriptions: 30 days. */
const SUBSCRIPTION_PERIOD = 2_592_000;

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
 * for the license it was made for (since 6.37).
 */
const payable = async (billing: Billing, license: LicenseRecord, plan: Plan) =>
  plan.kind === kindOf(license) && plan.stars !== null && (kindOf(license) !== "solo" || soloOn()) && (await planFor(billing, license, plan));

/** A plan's name in the bot: its text for a built-in one, the name allay.toml or the offer gives one of your own. */
const nameOf = (language: string, plan: Plan, form: "button" | "list" = "button") =>
  plan.custom ? customName(plan, languageOf(language)) : form === "list" ? textsOf(language).plan[plan.id as BuiltInPlan] : PLAN_NAMES[languageOf(language)][plan.id as BuiltInPlan];

/**
 * What the bot offers [license] now: no second subscription while one renews, since Telegram would charge both and
 * the bot could stop only the newer one. Pre-checkout doesn't ask this, so the running subscription's renewals pass.
 */
const offered = async (billing: Billing, license: LicenseRecord): Promise<Plan[]> => {
  const busy = await renewing(billing, license);
  // The license's personal offers first (since 6.37), then the plans, each tier after the one below it.
  const offers = forSale(license).length ? (await offersFor(billing, license)).filter((plan) => plan.stars !== null) : [];
  return [...offers, ...forSale(license)].filter((plan) => !(busy && plan.subscription));
};

/**
 * Promo codes in the bot (since 6.37). A code someone entered stays with their account and that license for an hour,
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
  for (const map of [entered, awaiting, picking] as Array<Map<unknown, { at: number }>>) {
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

/** A plan's price in Stars, lowered by [promo] where it lowers that plan. */
const priceOf = (plan: Plan, promo?: PromoRecord) => (promo ? (starsWith(plan, promo) ?? plan.stars) : plan.stars) ?? 0;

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
 * /start <claim code>: ties the server to this Telegram account and offers the plans. Since 6.37 a promo code may follow
 * the claim code's 16 characters, when the pay page sends someone here with one.
 */
const claim = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, start: string) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const code = start.slice(0, 16);
  const promo = start.slice(16);
  // Since 6.37 the code isn't used up here: the site's pay page reads the same one for its 24 hours.
  const license = await billing.licenses.byClaim(sha256(code), billing.now());
  if (!license || license.revoked_at) return say(api, chat, `⌛ ${t.claim_failed}`);
  // The code came from an operator's /allay link, so whoever opens it may take the server over. The subscription stays
  // the previous payer's, and only they could stop it: it stops now, and the new account can't resume someone else's.
  if (license.telegram_user_id !== undefined && license.telegram_user_id !== from.id) await handOver(billing, api, license);
  await billing.licenses.update(license.id, { telegram_user_id: from.id, telegram_chat_id: chat, language });
  logger.info(`License ${license.id} claimed in Telegram`);
  await say(api, chat, `${fill(t.claimed, { server: serverName(license) })}`);
  const claimed = { ...license, telegram_user_id: from.id };
  if (promo) return applyPromo(billing, api, chat, from, claimed, promo);
  return showPlans(billing, api, chat, language, claimed, from.id);
};

/** A server goes to another Telegram account: the previous one's renewal stops, and it hears why. */
const handOver = async (billing: Billing, api: TelegramApi, license: LicenseRecord) => {
  const renewed = license.renews && !!license.subscription_charge_id;
  await stopRenewal(billing, license);
  await billing.licenses.update(license.id, { subscription_charge_id: undefined });
  logger.info(`License ${license.id} moved to another Telegram account${renewed ? "; its renewal stopped" : ""}`);
  if (license.telegram_chat_id === undefined) return;
  const language = license.language ?? "en";
  const quota = await quotaFor(billing, license);
  const text = quota.active && quota.paidUntil
    ? fill(textsOf(language).taken_paid, { server: serverName(license), date: dateIn(language, quota.paidUntil) })
    : fill(textsOf(language).taken, { server: serverName(license) });
  await say(api, license.telegram_chat_id, `${text}`).catch(() => undefined);
};

type Card = { license: LicenseRecord; quota: Awaited<ReturnType<typeof quotaFor>> };

const cardsOf = async (billing: Billing, from: TelegramUser): Promise<Card[]> => {
  const licenses = (await billing.licenses.ofTelegram(from.id)).filter((l) => !l.revoked_at);
  return Promise.all(licenses.map(async (license) => ({ license, quota: await quotaFor(billing, license) })));
};

/** 🟢 paid with limit left, 🔴 paid but spent, ⚪️ not paid. */
const mark = ({ quota }: Card) => (!quota.active || !quota.paidUntil ? "⚪️" : quota.remaining > 0 ? "🟢" : "🔴");

/** One server: its state, its limit, and what can be done with it. */
const card = (language: string, { license, quota }: Card, back: boolean) => {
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
  if (license.subscription_charge_id && quota.active) {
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

/** An invoice for [plan], lowered by [promo] (since 6.37), whose code rides in the payload so the payment counts it. */
const invoice = async (api: TelegramApi, language: string, license: LicenseRecord, plan: Plan, promo?: PromoRecord) => {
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
  const licenseId = action === "buy" ? b : a;
  const license = licenseId ? await billing.licenses.get(licenseId) : null;
  if (!license || license.revoked_at || license.telegram_user_id !== query.from.id) {
    return api.call("answerCallbackQuery", { callback_query_id: query.id, text: `${t.not_yours}`, show_alert: true });
  }
  await api.call("answerCallbackQuery", { callback_query_id: query.id });

  if (action === "server") {
    const one = card(language, { license, quota: await quotaFor(billing, license) }, true);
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
  // Since 6.37: the next message is a promo code for this license; or the code /promo got goes to the server picked.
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
  if (action === "release") return release(billing, api, chat, language, license);
  if (action === "stop" || action === "resume") {
    const payment = license.subscription_charge_id ? await billing.licenses.payment(license.subscription_charge_id) : null;
    // A card subscription stops in the card provider's portal, never here.
    if (!payment || methodOf(payment) !== "stars") return say(api, chat, `⚠️ ${t.unavailable}`);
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

/** An invoice's payload: `<plan>:<license>`, and since 6.37 `:<promo code>` when one lowered it. */
const parsePayload = async (billing: Billing, payload: string) => {
  const [plan, license, promo] = payload.split(":");
  return { plan: plan ? await resolvePlan(billing, plan) : undefined, license, promo };
};

/** Telegram waits up to 10 seconds for this answer before it charges the Stars. */
const preCheckout = async (billing: Billing, api: TelegramApi, query: NonNullable<Update["pre_checkout_query"]>) => {
  const { plan, license, promo } = await parsePayload(billing, query.invoice_payload);
  const known = license ? await billing.licenses.get(license) : null;
  // A promo code in the payload (since 6.37) must still lower this plan for this license, and the price must be its.
  const checked = promo && plan && known ? await checkPromo(billing, promo, known, plan) : undefined;
  const price = plan ? (checked?.ok ? priceOf(plan, checked.promo) : plan.stars) : null;
  // Only the license's own Telegram account pays for it: an invoice link someone kept or was forwarded can't tie another
  // account's subscription to the license, and a subscription that outlived a handover stops renewing.
  const ok =
    !!plan && !!known && (await payable(billing, known, plan)) && !known.blocked_at && !known.revoked_at && known.telegram_user_id === query.from.id &&
    (!promo || !!checked?.ok) && query.currency === "XTR" && query.total_amount === price;
  await api.call("answerPreCheckoutQuery", {
    pre_checkout_query_id: query.id,
    ok,
    ...(ok ? {} : { error_message: textsOf(languageOf(query.from.language_code)).unavailable }),
  });
};

/** Books a Stars payment once per charge id; Telegram may deliver the same payment twice. */
const paid = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, payment: SuccessfulPayment) => {
  const [plan, licenseId, promo] = payment.invoice_payload.split(":");
  const license = licenseId ? await billing.licenses.get(licenseId) : null;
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
    default: {
      // The code someone owes after “Enter a promo code” (since 6.37).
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

/** /promo <code> (since 6.37): for the one server of this account, or the one it picks; without a code, it asks for one. */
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
