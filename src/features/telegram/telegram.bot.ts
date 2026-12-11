import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { logger } from "../../shared/logging/logger";
import { type Billing, quotaFor, serverName, sha256 } from "../billing/billing";
import { type Plan, kindOf, planOf, plans, soloOn, windowsFor } from "../billing/plans";
import type { SuccessfulPayment, TelegramApi, TelegramUser, Update } from "./telegram.client";
import { settings } from "../settings/settings";
import { PLAN_NAMES, dateIn, fill, languageOf, textsOf } from "./telegram.texts";
import { paymentMade } from "../../infrastructure/telemetry/signals";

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

/** A license buys the plans of its kind; Solo ones only while SOLO_PLANS is on. */
const forSale = (license: LicenseRecord): Plan[] => (kindOf(license) === "solo" && !soloOn() ? [] : plans(kindOf(license)));

/** Whether [plan] may be paid for [license] now. */
const sells = (license: LicenseRecord, plan: Plan) => forSale(license).some((p) => p.id === plan.id);

/**
 * What the bot offers [license] now: no second subscription while one renews, since Telegram would charge both and
 * the bot could stop only the newer one. Pre-checkout doesn't ask this, so the running subscription's renewals pass.
 */
const offered = async (billing: Billing, license: LicenseRecord): Promise<Plan[]> => {
  const renewing = license.renews && !!license.subscription_charge_id && (await quotaFor(billing, license)).active;
  return forSale(license).filter((plan) => !(renewing && plan.subscription));
};

const planButtons = (language: string, license: LicenseRecord, offer: Plan[]): Button[][] =>
  offer.map((plan) => [
    {
      text: fill(textsOf(language).plan_button, { plan: PLAN_NAMES[languageOf(language)][plan.id], stars: plan.stars }),
      callback_data: `buy:${plan.id}:${license.id}`,
    },
  ]);

const planList = (language: string, offer: Plan[]) => {
  const t = textsOf(language);
  const contact = settings.get("SUPPORT_CONTACT")?.trim();
  return [t.plans, "", ...offer.map((plan) => `• ${t.plan[plan.id]} — ${plan.stars} ⭐`), ...(contact ? ["", fill(t.more, { contact })] : [])].join("\n");
};

const showPlans = async (billing: Billing, api: TelegramApi, chat: number, language: string, license: LicenseRecord) => {
  const offer = await offered(billing, license);
  return offer.length ? say(api, chat, `💳 ${planList(language, offer)}`, planButtons(language, license, offer)) : say(api, chat, `⚠️ ${textsOf(language).unavailable}`);
};

/** /start <claim code>: ties the server to this Telegram account and offers the plans. */
const claim = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, code: string) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const license = await billing.licenses.claim(sha256(code), billing.now());
  if (!license || license.revoked_at) return say(api, chat, `⌛ ${t.claim_failed}`);
  // The code came from an operator's /allay link, so whoever opens it may take the server over. The subscription stays
  // the previous payer's, and only they could stop it: it stops now, and the new account can't resume someone else's.
  if (license.telegram_user_id !== undefined && license.telegram_user_id !== from.id) await handOver(billing, api, license);
  await billing.licenses.update(license.id, { telegram_user_id: from.id, telegram_chat_id: chat, language });
  logger.info(`License ${license.id} claimed in Telegram`);
  await say(api, chat, `✅ ${fill(t.claimed, { server: serverName(license) })}`);
  return showPlans(billing, api, chat, language, { ...license, telegram_user_id: from.id });
};

/**
 * Stops a license's subscription in Telegram and in the books: a server taken over in the bot, blocked, or deleted in the
 * panel. What was paid stays until its end. Telegram may refuse a subscription that's over already; that's fine.
 */
export const stopRenewal = async (billing: Billing, api: TelegramApi, license: LicenseRecord) => {
  const payment = license.subscription_charge_id ? await billing.licenses.payment(license.subscription_charge_id) : null;
  if (payment && license.renews) {
    await api
      .call("editUserStarSubscription", { user_id: payment.telegram_user_id, telegram_payment_charge_id: payment.charge_id, is_canceled: true })
      .catch(() => undefined);
  }
  if (license.renews) await billing.licenses.update(license.id, { renews: false, stopped_at: billing.now() });
};

/** A server goes to another Telegram account: the previous one's renewal stops, and it hears why. */
const handOver = async (billing: Billing, api: TelegramApi, license: LicenseRecord) => {
  const renewed = license.renews && !!license.subscription_charge_id;
  await stopRenewal(billing, api, license);
  await billing.licenses.update(license.id, { subscription_charge_id: undefined });
  logger.info(`License ${license.id} moved to another Telegram account${renewed ? "; its renewal stopped" : ""}`);
  if (license.telegram_chat_id === undefined) return;
  const language = license.language ?? "en";
  const quota = await quotaFor(billing, license);
  const text = quota.active && quota.paidUntil
    ? fill(textsOf(language).taken_paid, { server: serverName(license), date: dateIn(language, quota.paidUntil) })
    : fill(textsOf(language).taken, { server: serverName(license) });
  await say(api, license.telegram_chat_id, `🔁 ${text}`).catch(() => undefined);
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
  const lines = [`🖥 ${serverName(license)}`, ""];
  if (!quota.active || !quota.paidUntil) {
    lines.push(`⚪️ ${t.status_inactive}`);
  } else {
    lines.push(`🟢 ${fill(t.status_active, { date: dateIn(language, quota.paidUntil) })}`);
    lines.push(
      quota.remaining > 0 && quota.resetsAt
        ? `📊 ${fill(t.status_quota, { percent: quota.usedPercent, date: dateIn(language, quota.resetsAt) })}`
        : `🔴 ${t.status_quota_spent}`,
    );
    if (license.renews) lines.push(`🔁 ${t.status_renews}`);
  }
  if (kindOf(license) === "solo") lines.push(`👤 ${license.player ? t.status_solo_bound : t.status_solo_free}`);
  const buttons: Button[][] = [[{ text: t.renew_button, callback_data: `plans:${license.id}` }]];
  if (license.subscription_charge_id && quota.active) {
    buttons.push([
      license.renews
        ? { text: `⏸ ${t.stop_button}`, callback_data: `stop:${license.id}` }
        : { text: `▶️ ${t.resume_button}`, callback_data: `resume:${license.id}` },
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

const invoice = async (api: TelegramApi, language: string, license: LicenseRecord, plan: Plan) => {
  const t = textsOf(language);
  const title = t.invoice_title[plan.id];
  return api.call<string>("createInvoiceLink", {
    title,
    description: fill(t.invoice_description[plan.id], { server: serverName(license) }),
    payload: `${plan.id}:${license.id}`,
    currency: "XTR",
    prices: [{ label: title, amount: plan.stars }],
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
    return api.call("answerCallbackQuery", { callback_query_id: query.id, text: `🔒 ${t.not_yours}`, show_alert: true });
  }
  await api.call("answerCallbackQuery", { callback_query_id: query.id });

  if (action === "server") {
    const one = card(language, { license, quota: await quotaFor(billing, license) }, true);
    return show(api, chat, query.message?.message_id, one.text, one.buttons);
  }
  if (action === "plans") return showPlans(billing, api, chat, language, license);
  if (action === "buy") {
    const plan = planOf(a);
    if (!plan || !(await offered(billing, license)).some((p) => p.id === plan.id)) return say(api, chat, `⚠️ ${t.unavailable}`);
    const link = await invoice(api, language, license, plan);
    return say(api, chat, `🧾 ${t.invoice_ready}`, [[{ text: fill(t.pay_button, { stars: plan.stars }), url: link }]]);
  }
  if (action === "release") return release(billing, api, chat, language, license);
  if (action === "stop" || action === "resume") {
    const payment = license.subscription_charge_id ? await billing.licenses.payment(license.subscription_charge_id) : null;
    if (!payment) return say(api, chat, `⚠️ ${t.unavailable}`);
    await api.call("editUserStarSubscription", {
      user_id: payment.telegram_user_id,
      telegram_payment_charge_id: payment.charge_id,
      is_canceled: action === "stop",
    });
    await billing.licenses.update(license.id, action === "resume" ? { renews: true, stopped_at: undefined } : { renews: false, stopped_at: billing.now() });
    if (action === "resume") return say(api, chat, `▶️ ${t.resumed}`);
    const quota = await quotaFor(billing, license);
    return say(api, chat, `⏸ ${fill(t.stopped, { date: quota.paidUntil ? dateIn(language, quota.paidUntil) : "—" })}`);
  }
};

/**
 * The payer hands a Solo license to another player: the next who asks takes it. Once every SOLO_RELEASE_DAYS, so one
 * Solo license doesn't serve a whole server in turns; the panel may do it any time.
 */
const release = async (billing: Billing, api: TelegramApi, chat: number, language: string, license: LicenseRecord) => {
  const t = textsOf(language);
  const server = serverName(license);
  if (kindOf(license) !== "solo" || !license.player) return say(api, chat, `🔄 ${fill(t.released, { server })}`);
  const days = settings.get("SOLO_RELEASE_DAYS");
  const next = license.released_at ? new Date(license.released_at.getTime() + days * 86_400_000) : null;
  if (next && next > billing.now()) return say(api, chat, `⏳ ${fill(t.release_wait, { date: dateIn(language, next) })}`);
  await billing.licenses.update(license.id, { player: undefined, player_bound_at: undefined, released_at: billing.now() });
  logger.info(`Solo license ${license.id} handed to its next player in the bot`);
  return say(api, chat, `🔄 ${fill(t.released, { server })}`);
};

const parsePayload = (payload: string) => {
  const [plan, license] = payload.split(":");
  return { plan: planOf(plan), license };
};

/** Telegram waits up to 10 seconds for this answer before it charges the Stars. */
const preCheckout = async (billing: Billing, api: TelegramApi, query: NonNullable<Update["pre_checkout_query"]>) => {
  const { plan, license } = parsePayload(query.invoice_payload);
  const known = license ? await billing.licenses.get(license) : null;
  // Only the license's own Telegram account pays for it: an invoice link someone kept or was forwarded can't tie another
  // account's subscription to the license, and a subscription that outlived a handover stops renewing.
  const ok =
    !!plan && !!known && sells(known, plan) && !known.blocked_at && !known.revoked_at && known.telegram_user_id === query.from.id &&
    query.currency === "XTR" && query.total_amount === plan.stars;
  await api.call("answerPreCheckoutQuery", {
    pre_checkout_query_id: query.id,
    ok,
    ...(ok ? {} : { error_message: textsOf(languageOf(query.from.language_code)).unavailable }),
  });
};

/** Credits a period once per charge id; Telegram may deliver the same payment twice. */
const paid = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, payment: SuccessfulPayment) => {
  const { plan, license: licenseId } = parsePayload(payment.invoice_payload);
  const license = licenseId ? await billing.licenses.get(licenseId) : null;
  if (!plan || !license || license.revoked_at) return giveBack(api, chat, from, payment);
  const now = billing.now();
  const before = await quotaFor(billing, license);
  const recurring = !!payment.is_recurring;
  const fresh = await billing.licenses.pay(
    {
      charge_id: payment.telegram_payment_charge_id,
      license: license.id,
      plan: plan.id,
      stars: payment.total_amount,
      telegram_user_id: from.id,
      at: now,
      recurring,
    },
    windowsFor(plan, now, before.active ? before.paidUntil : null),
  );
  if (!fresh) return;
  await billing.licenses.update(license.id, {
    plan: plan.id,
    last_payment_at: now,
    ...(plan.subscription ? { renews: true } : {}),
    // The bot stops and resumes this charge for the license's owner, so only the owner's own subscription goes here.
    ...(payment.is_first_recurring && from.id === license.telegram_user_id ? { subscription_charge_id: payment.telegram_payment_charge_id } : {}),
  });
  logger.info(`License ${license.id} paid ${payment.total_amount} Stars for ${plan.id}${recurring ? " (subscription)" : ""}`);
  paymentMade(`license:${license.id}`, plan.id, payment.total_amount, recurring && !payment.is_first_recurring ? "renewal" : "payment");
  const after = await quotaFor(billing, license);
  const language = license.language ?? languageOf(from.language_code);
  const t = textsOf(language);
  const renewal = recurring && !payment.is_first_recurring;
  await say(api, chat, `${renewal ? "🔁" : "🎉"} ${fill(renewal ? t.renewed : t.paid, { server: serverName(license), date: dateIn(language, after.paidUntil ?? now) })}`, [
    [{ text: t.servers_button, callback_data: "list" }],
  ]);
};

/**
 * A payment nothing can serve: its license was deleted or revoked while a subscription still renewed, or the payload
 * names no plan. Its Stars go back at once, and so does the subscription, so it doesn't come again.
 */
const giveBack = async (api: TelegramApi, chat: number, from: TelegramUser, payment: SuccessfulPayment) => {
  const charge = payment.telegram_payment_charge_id;
  logger.warn(`Payment ${charge} has no license to serve (${payment.invoice_payload}); refunding it`);
  if (payment.is_recurring) {
    await api.call("editUserStarSubscription", { user_id: from.id, telegram_payment_charge_id: charge, is_canceled: true }).catch(() => undefined);
  }
  await api.call("refundStarPayment", { user_id: from.id, telegram_payment_charge_id: charge });
  const language = languageOf(from.language_code);
  await say(api, chat, `↩️ ${fill(textsOf(language).returned, { stars: payment.total_amount })}`).catch(() => undefined);
};

/** Takes a payment back from the books: a refund we made, or one Telegram reports. */
const unbook = async (billing: Billing, chargeId: string) => {
  const payment = await billing.licenses.refund(chargeId, billing.now());
  if (!payment) return null;
  const license = await billing.licenses.get(payment.license);
  if (license?.subscription_charge_id && payment.recurring) await billing.licenses.update(license.id, { renews: false });
  logger.info(`Payment ${chargeId} of license ${payment.license} refunded`);
  paymentMade(`license:${payment.license}`, payment.plan, payment.stars, "refund");
  return { payment, license };
};

/**
 * Returns a payment's Stars and closes what they paid for, stopping the subscription it belonged to:
 * the bot's /refund and the admin panel's button. Null when there's no such payment or it's refunded already.
 */
export const refundPayment = async (billing: Billing, api: TelegramApi, chargeId: string) => {
  const payment = await billing.licenses.payment(chargeId);
  if (!payment || payment.refunded_at) return null;
  await api.call("refundStarPayment", { user_id: payment.telegram_user_id, telegram_payment_charge_id: chargeId });
  if (payment.recurring) {
    const license = await billing.licenses.get(payment.license);
    if (license?.subscription_charge_id) {
      await api
        .call("editUserStarSubscription", {
          user_id: payment.telegram_user_id,
          telegram_payment_charge_id: license.subscription_charge_id,
          is_canceled: true,
        })
        .catch(() => undefined);
    }
  }
  const done = await unbook(billing, chargeId);
  return { payment, license: done?.license ?? null };
};

export class LicenseRefundFailure extends Error {
  constructor(
    readonly refunded: number,
    readonly left: number,
    cause: Error,
  ) {
    super(cause.message);
  }
}

/**
 * Returns every payment of a license that isn't refunded yet, stops its subscription, and revokes it, so its key stops
 * working and the server takes a new license. When Telegram refuses one payment, the license stays as it is and
 * `LicenseRefundFailure` says how many went back; trying again returns the rest.
 */
export const refundLicense = async (billing: Billing, api: TelegramApi, license: LicenseRecord) => {
  const payments = (await billing.licenses.payments({ license: license.id, limit: 100_000 })).filter((p) => !p.refunded_at);
  let stars = 0;
  let refunded = 0;
  // Who paid what: a server taken over in the bot may have had more than one payer.
  const payers = new Map<number, number>();
  for (const payment of payments) {
    const done = await refundPayment(billing, api, payment.charge_id).catch((failure: Error) => {
      throw new LicenseRefundFailure(refunded, payments.length - refunded, failure);
    });
    if (!done) continue;
    stars += payment.stars;
    refunded++;
    payers.set(payment.telegram_user_id, (payers.get(payment.telegram_user_id) ?? 0) + payment.stars);
  }
  const now = await billing.licenses.get(license.id);
  // A subscription whose own payment went back earlier still renews until someone cancels it.
  if (now?.renews && now.subscription_charge_id && now.telegram_user_id !== undefined) {
    await api
      .call("editUserStarSubscription", { user_id: now.telegram_user_id, telegram_payment_charge_id: now.subscription_charge_id, is_canceled: true })
      .catch(() => undefined);
  }
  await billing.licenses.update(license.id, { revoked_at: billing.now(), renews: false, claim_hash: undefined, claim_expires: undefined });
  logger.info(`License ${license.id} revoked after refunding ${refunded} payments`);
  // A private chat's id is its user's, so each payer hears in the chat they paid from; the language is the account's.
  for (const [payer, back] of payers) {
    const language = (payer === license.telegram_user_id ? license.language : undefined) ?? "en";
    await say(api, payer, `↩️ ${fill(textsOf(language).revoked, { stars: back, server: serverName(license) })}`).catch(() => undefined);
  }
  return { stars, payments: refunded };
};

/** /refund <charge id>, for the bot's admins only. */
const refund = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, chargeId: string) => {
  if (!billing.bot.admins.includes(from.id)) return;
  const done = await refundPayment(billing, api, chargeId);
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
    default:
      // Anything else: the steps for someone who came here first, the way to their servers for the rest.
      if (!(await hasServers())) return void (await onboarding(api, chat, language, false));
      return void (await say(api, chat, t.chatter, [
        [{ text: t.servers_button, callback_data: "list" }],
        [{ text: t.howto_button, callback_data: "howto" }],
      ]));
  }
};
