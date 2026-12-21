import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { logger } from "../../shared/logging/logger";
import { type Billing, quotaFor, serverName, sha256 } from "../../entities/license/lib/billing";
import { accountOf } from "../billing/account";
import { type BuiltInPlan, type Plan, customName, kindOf, planOf, soloOn } from "../../entities/license/lib/plans";
import { planFor, resolvePlan } from "../billing/offers";
import { checkPromo } from "../billing/promos";
import { tierName, tierOf } from "../../entities/license/lib/tiers";
import { methodOf } from "../../entities/license/lib/methods";
import { releaseSolo } from "../billing/solo";
import { book, bookTopup, keepStopped, refundPayment, servingLicense, stopRenewal, unbook } from "../billing/payments";
import { TOPUP_PLAN, starTopupUsd } from "../billing/topups";
import { limitOf } from "../billing/account";
import { MoveRefused, moveLicense } from "../billing/transfer";
import { issueLink } from "../panel/panel";
import { priceOf, topupAllowed } from "../billing/stars/telegram.invoices";
import { RESTORE_TOKEN, takeRestore } from "../billing/stars/telegram.restore";
import type { SuccessfulPayment, TelegramApi, TelegramUser, Update } from "../../infrastructure/telegram/telegram.client";
import { settings } from "../../shared/infra/settings/settings";
import { PLAN_NAMES, dateIn, fill, languageOf, textsOf } from "../billing/stars/telegram.texts";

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

/**
 * Whether [plan] may be paid for [license] at pre-checkout: a plan of its kind with a price in Stars, on sale, or the
 * plan the license's subscription renews now, so a subscription to a plan taken off sale still renews. An invoice link
 * outlives the sale it was made in: an offer withdrawn or past its date, or a plan taken off sale, isn't sold by a link
 * kept from before (TASK-11). A personal offer only for the license it was made for (since 7.0).
 */
const payable = async (billing: Billing, license: LicenseRecord, plan: Plan) =>
  plan.kind === kindOf(license) && plan.stars !== null && (kindOf(license) !== "solo" || soloOn()) &&
  (plan.sale || (license.renews && license.plan === plan.id)) && (await planFor(billing, license, plan));

/** A plan's name in the bot: its text for a built-in one, the name allay.toml or the offer gives one of your own. */
const nameOf = (language: string, plan: Plan) =>
  plan.custom ? customName(plan, languageOf(language)) : PLAN_NAMES[languageOf(language)][plan.id as BuiltInPlan];

/**
 * Since 7.0 (TASK-10.9, decision-11) the bot sells nothing itself: plans, switches, top-ups, and promo codes live in
 * the server panel, and Stars open there as invoice links. The bot keeps what needs Telegram: restoring Stars on a new
 * license, the payer's own subscription, hand-overs, notices, and /panel for whoever pays in Stars.
 */
const prune = (now: number) => {
  for (const map of [restoring, asking, opened] as Array<Map<unknown, { at: number }>>) {
    if (map.size > 10_000) for (const [key, value] of map) if (now - value.at >= ASK_TTL) map.delete(key);
  }
};

/** Whether [user] paid for [license] in Stars, nothing refunded, and still holds it in the bot: /panel's rule. */
const paysInStars = async (billing: Billing, license: LicenseRecord, user: number) => {
  if (license.revoked_at || license.blocked_at || license.telegram_user_id !== user) return false;
  const payments = await billing.licenses.payments({ license: license.id, limit: 1000 });
  return payments.some((p) => methodOf(p) === "stars" && p.telegram_user_id === user && !p.refunded_at);
};

/** The server panel's button: a one-time link with the payer's role for whoever pays in Stars (TASK-10.7). */
const panelButton = (language: string, license: LicenseRecord): Button => ({ text: textsOf(language).panel_button, callback_data: `panel:${license.id}` });

/** The `panel:<license>` button: a fresh link each time, since one lasts 10 minutes and opens once. */
const openPanel = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, license: LicenseRecord) => {
  const t = textsOf(languageOf(from.language_code));
  if (!(await paysInStars(billing, license, from.id))) return say(api, chat, t.panel_none);
  const take = billing.limits.panelLinks.take(license.id, billing.now().getTime());
  if (!take.ok) return say(api, chat, `⚠️ ${t.panel_later}`);
  take.release();
  const link = await issueLink(billing, { tenant: `license:${license.id}`, role: "payer", issuer: "telegram" });
  return say(api, chat, t.panel_links, [[{ text: serverName(license).slice(0, 64), url: link.url }]]);
};

/**
 * /start <claim code>, from plugins before 7.0 and the pay page's Stars button: ties the server to this Telegram
 * account for restoring Stars and hand-overs, and points to the server panel, where paying happens since TASK-10.9.
 * Whatever follows the code's 16 characters (a promo code the old pay page sent) is ignored: the panel takes codes.
 */
const claim = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, start: string) => {
  const t = textsOf(languageOf(from.language_code));
  // Since TASK-10.9 the server panel's “Restore in the bot” sends a one-time token instead (`telegram.restore.ts`).
  const restoring = RESTORE_TOKEN.test(start);
  const code = restoring ? undefined : start.slice(0, 16);
  // Since 7.0 the code isn't used up here: the site's pay page reads the same one for its 24 hours.
  const found = code ? await billing.licenses.byClaim(sha256(code), billing.now()) : await licenseOf(billing, takeRestore(billing, start));
  const license = found && !found.revoked_at && (code || !found.blocked_at) ? found : null;
  if (!license) return say(api, chat, `⌛ ${t.claim_failed}`);
  // How long this account may go on with what it opened: the code's own end, or the token's 15 minutes of a restore.
  const until = code ? (license.claim_expires ?? billing.now()) : new Date(billing.now().getTime() + RESTORE_TTL);
  opened.set(from.id, { license: license.id, at: billing.now().getTime(), until });
  // The code came from an operator's /allay link: it proves access to the server, not that this account pays for it.
  // While the previous account's own Stars hold the server, the new one only sees it and may ask for it (TASK-10.11).
  const previous = license.telegram_user_id;
  if (previous !== undefined && previous !== from.id) {
    if (await holds(billing, license, previous)) return viewOnly(billing, api, chat, from, license);
    await handOver(billing, api, license);
  }
  return take(billing, api, chat, from, license, code);
};

const licenseOf = async (billing: Billing, id: string | null) => (id ? billing.licenses.get(id) : null);

/**
 * The server each account opened last by a claim code or a restore token, and until when that counts: the restore
 * offer and the hand-over request work only while it does, so a newer /allay link or an old token ends them.
 */
const opened = new Map<number, { license: string; at: number; until: Date }>();
const openedNow = (billing: Billing, user: number, license: string) => {
  const entry = opened.get(user);
  return !!entry && entry.license === license && entry.until > billing.now();
};

/**
 * Ties [license] to this account, then offers a restore when this account paid for another server, and otherwise the
 * server's card. With the claim [code] in hand the panel's button opens the site's page by that code, which an
 * operator's code opens with the full role anyway; without one, the card's own button decides.
 */
const take = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, license: LicenseRecord, code?: string) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const moved = license.telegram_user_id !== from.id;
  await billing.licenses.update(license.id, { telegram_user_id: from.id, telegram_chat_id: chat, language, ...(moved ? { handover: undefined } : {}) });
  logger.info(`License ${license.id} claimed in Telegram`);
  const claimed = { ...license, telegram_user_id: from.id, telegram_chat_id: chat, language };
  const door: Button[][] = code ? [[{ text: t.panel_button, url: `${settings.get("PAY_URL")}${code}/` }]] : [];
  await say(api, chat, fill(t.claimed, { server: serverName(license) }), door.length ? door : undefined);
  const sources = await sourcesFor(billing, from.id, claimed);
  if (sources.length) return offerRestore(billing, api, chat, from, claimed, sources);
  if (code) return;
  const one = card(language, await cardOf(billing, claimed, from.id), false);
  return say(api, chat, one.text, one.buttons);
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
  return say(api, chat, lines.join("\n"), buttons);
};

/** The `restore:<source>` button: everything is checked again, since the offer may be minutes old. */
const restore = async (billing: Billing, api: TelegramApi, chat: number, from: TelegramUser, source: LicenseRecord) => {
  const language = languageOf(from.language_code);
  const t = textsOf(language);
  const now = billing.now();
  const wanted = restoring.get(from.id);
  const to = wanted && now.getTime() - wanted.at < RESTORE_TTL ? await billing.licenses.get(wanted.license) : null;
  // The new license is still this account's, and what opened it (a code from /allay link or the panel's token) still counts.
  if (!to || to.revoked_at || to.telegram_user_id !== from.id || !openedNow(billing, from.id, to.id)) {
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
  const view = card(language, { ...(await cardOf(billing, license, from.id)), mine: false, payer: false }, false).text;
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
  if (!license || license.revoked_at || license.blocked_at || !openedNow(billing, from.id, license.id)) return say(api, chat, `⌛ ${t.claim_failed}`);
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
      // The buttons name the account that asked: a newer request replaces this one, and then they answer nothing (TASK-11).
      [{ text: t2.handover_yes_button, callback_data: `handyes:${license.id}:${from.id}` }],
      [{ text: t2.handover_no_button, callback_data: `handno:${license.id}:${from.id}` }],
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

/** The payer's `handyes:` and `handno:` buttons, for the request of the account [to] that they name. */
const answerHandover = async (billing: Billing, api: TelegramApi, chat: number, language: string, license: LicenseRecord, agreed: boolean, to: string | undefined) => {
  const t = textsOf(language);
  const asked = license.handover;
  if (!asked || String(asked.to) !== to) return say(api, chat, t.handover_gone);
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

/**
 * [mine]: the license's subscription is this account's own Stars, which only its payer stops or resumes. [payer]: this
 * account paid for it in Stars and gets the panel's link here, as /panel gives it.
 */
type Card = { license: LicenseRecord; quota: Awaited<ReturnType<typeof quotaFor>>; tier: string | null; mine: boolean; payer: boolean };

const cardOf = async (billing: Billing, license: LicenseRecord, user: number): Promise<Card> => {
  // The same account the plugin and the site read (TASK-10.4); the bot sells nothing, so no country.
  const account = await accountOf(billing, license);
  return { license, quota: account.quota, tier: account.tier, mine: !!(await ownSubscription(billing, license, user)), payer: await paysInStars(billing, license, user) };
};

const cardsOf = async (billing: Billing, from: TelegramUser): Promise<Card[]> => {
  const licenses = (await billing.licenses.ofTelegram(from.id)).filter((l) => !l.revoked_at);
  return Promise.all(licenses.map((license) => cardOf(billing, license, from.id)));
};

/** 🟢 paid with limit left, 🔴 paid but spent, ⚪️ not paid. */
const mark = ({ quota }: Card) => (!quota.active || !quota.paidUntil ? "⚪️" : quota.remaining > 0 ? "🟢" : "🔴");

/**
 * One server: its plan and tier, its state, its limit, and what the bot can do with it. Paying is the panel's: the
 * payer in Stars opens it from here, anyone else from the game.
 */
const card = (language: string, { license, quota, tier, mine, payer }: Card, back: boolean) => {
  const t = textsOf(language);
  const lines = [`${serverName(license)}`, ""];
  if (!quota.active || !quota.paidUntil) {
    lines.push(`⚪️ ${t.status_inactive}`);
  } else {
    const plan = license.plan ? planOf(license.plan) : undefined;
    const planName = plan ? nameOf(language, plan) : undefined;
    // An Advanced plan already names its tier; the tier shows apart only when the plan's name doesn't say it.
    const tierLine = tier ? tierName(tierOf(tier), languageOf(language)) : undefined;
    const named = [planName, tierLine && !planName?.includes(tierLine) ? tierLine : undefined].filter(Boolean).join(" · ");
    if (named) lines.push(fill(t.status_plan, { plan: named }));
    lines.push(`🟢 ${fill(t.status_active, { date: dateIn(language, quota.paidUntil) })}`);
    lines.push(
      quota.remaining > 0 && quota.resetsAt
        ? `${fill(t.status_quota, { percent: quota.usedPercent, date: dateIn(language, quota.resetsAt) })}`
        : `🔴 ${t.status_quota_spent}`,
    );
    if (license.renews) lines.push(`${t.status_renews}`);
  }
  if (kindOf(license) === "solo") lines.push(`${license.player ? t.status_solo_bound : t.status_solo_free}`);
  if (!payer) lines.push("", t.status_pay_in_game);
  const buttons: Button[][] = [];
  if (payer) buttons.push([panelButton(language, license)]);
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

/** The bot's menus before TASK-10.9: plans, a plan, a top-up, and promo codes. */
const LEGACY = new Set(["plans", "buy", "topup", "promo", "promofor"]);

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
    const one = card(language, await cardOf(billing, license, query.from.id), true);
    return show(api, chat, query.message?.message_id, one.text, one.buttons);
  }
  if (action === "panel") return openPanel(billing, api, chat, query.from, license);
  // Buttons of the bot's old menus in chats from before TASK-10.9: the server's card, which says where paying went.
  if (LEGACY.has(action ?? "")) {
    const one = card(language, await cardOf(billing, license, query.from.id), false);
    return say(api, chat, `${t.moved_to_panel}\n\n${one.text}`, one.buttons);
  }
  if (action === "release") return release(billing, api, chat, language, license);
  if (action === "restore") return restore(billing, api, chat, query.from, license);
  if (action === "handyes" || action === "handno") return answerHandover(billing, api, chat, language, license, action === "handyes", b);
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
  if (booked.kind === "returned") {
    const text = booked.limit ? textsOf(language).topup_limit : textsOf(language).returned;
    return void (await say(api, chat, fill(text, { stars: payment.total_amount })).catch(() => undefined));
  }
  if (booked.kind === "again") return;
  const plan = booked.plan;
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
    // A promo code counts on the payment it first lowered; a Stars subscription's renewals keep that price by themselves.
    ...(promo && first ? { promo } : {}),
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
  if (update.subscription) return subscriptionUpdated(billing, api, update.subscription);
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
  prune(billing.now().getTime());
  switch (command?.[1]) {
    case "start":
      if (command[2]) return void (await claim(billing, api, chat, message.from, command[2]));
      return void (await onboarding(api, chat, language, await hasServers()));
    case "status":
      return void (await status(billing, api, chat, message.from));
    case "refund":
      if (command[2]) return void (await refund(billing, api, chat, message.from, command[2]));
      return;
    case "panel":
      return void (await panelCommand(billing, api, chat, message.from));
    default: {
      // Anything else, /promo from before TASK-10.9 too: the steps for someone who came here first, the way to their
      // servers for the rest.
      if (!(await hasServers())) return void (await onboarding(api, chat, language, false));
      return void (await say(api, chat, t.chatter, [
        [{ text: t.servers_button, callback_data: "list" }],
        [{ text: t.howto_button, callback_data: "howto" }],
      ]));
    }
  }
};

/**
 * A Stars subscription changed in Telegram (Bot API 10.2, `BotSubscriptionUpdated`, since TASK-10.9): its payer
 * cancelled or resumed it in Telegram's settings, or a renewal's charge failed. Telegram names it by the payer and the
 * invoice's payload only, so it counts when that's the license's current subscription, paid by that account, for the
 * plan the payload names; the license follows `moved_to` as a renewal does. A failure stops `renews` and tells the
 * payer; a later renewal that goes through turns it on again in `book()`.
 */
const subscriptionUpdated = async (billing: Billing, api: TelegramApi, update: NonNullable<Update["subscription"]>) => {
  const [planId, licenseId] = update.invoice_payload.split(":");
  if (!planId || !licenseId || planId === TOPUP_PLAN) return;
  const license = await servingLicense(billing, licenseId);
  // A subscription a switch replaced whose cancel never reached Telegram (TASK-11.2), cancelled or failed after all.
  if (license?.unended_subscription && (update.state === "canceled" || update.state === "failed")) {
    const unended = await billing.licenses.payment(license.unended_subscription);
    if (unended && methodOf(unended) === "stars" && unended.plan === planId && unended.telegram_user_id === update.user.id) {
      await billing.licenses.update(license.id, { unended_subscription: undefined });
      return void logger.info(`License ${license.id}'s replaced Stars subscription ended in Telegram`);
    }
  }
  const payment = license ? await ownSubscription(billing, license, update.user.id) : null;
  if (!license || !payment || license.revoked_at) return;
  if (payment.plan !== planId) return;
  if (update.state === "active") {
    if (license.blocked_at) return keepStopped(billing, license);
    await billing.licenses.update(license.id, { renews: true, stopped_at: undefined });
    logger.info(`License ${license.id}: its Stars subscription renews again`);
    return;
  }
  if (update.state !== "canceled" && update.state !== "failed") return;
  if (license.renews) await billing.licenses.update(license.id, { renews: false, stopped_at: billing.now() });
  logger.info(`License ${license.id}: its Stars subscription ${update.state === "failed" ? "failed to renew" : "was cancelled in Telegram"}`);
  if (update.state !== "failed") return;
  const language = license.language ?? languageOf(update.user.language_code);
  const t = textsOf(language);
  const quota = await quotaFor(billing, license);
  const text = quota.active && quota.paidUntil
    ? fill(t.renew_failed, { server: serverName(license), date: dateIn(language, quota.paidUntil) })
    : fill(t.renew_failed_ended, { server: serverName(license) });
  await say(api, license.telegram_chat_id ?? update.user.id, `⚠️ ${text}`, [[panelButton(language, license)]]).catch(() => undefined);
};

/** How long before a paid plan ends without renewing its payer in Stars hears it. */
const ENDING_NOTICE = 3 * DAY;

/**
 * Plans that end within ENDING_NOTICE and don't renew (a week, a year in Stars, a stopped month): the account that
 * pays for the server in Stars and still holds it hears it three days before (`ending_noticed`) and again within the
 * last day (`ending_today`, the owner's call of 2026-12-18), once each per end, with the panel's button. A plan first
 * seen within its last day gets that notice only. Card payers and servers someone else took over hear nothing here.
 * The backend looks every hour.
 */
export const noticeEndings = async (billing: Billing) => {
  const api = billing.bot.api;
  if (!api) return 0;
  const now = billing.now();
  const soon = new Date(now.getTime() + ENDING_NOTICE);
  const ids = [...new Set((await billing.licenses.endingGrants(now, soon)).map((g) => g.license))];
  let sent = 0;
  for (const id of ids) {
    const license = await billing.licenses.get(id);
    if (!license || license.revoked_at || license.blocked_at || license.renews) continue;
    const payer = license.telegram_user_id;
    if (payer === undefined || license.telegram_chat_id === undefined) continue;
    const quota = await quotaFor(billing, license);
    if (!quota.active || !quota.paidUntil || quota.paidUntil > soon) continue;
    const end = quota.paidUntil.getTime();
    const last = end - now.getTime() <= DAY;
    const told = last ? license.ending_today : license.ending_noticed;
    if (told && told.getTime() === end) continue;
    if (!(await holds(billing, license, payer))) continue;
    await billing.licenses.update(license.id, last ? { ending_noticed: quota.paidUntil, ending_today: quota.paidUntil } : { ending_noticed: quota.paidUntil });
    const language = license.language ?? "en";
    const t = textsOf(language);
    const text = fill(last ? t.ending_today : t.ending, { server: serverName(license), date: dateIn(language, quota.paidUntil) });
    await say(api, license.telegram_chat_id, text, [[panelButton(language, license)]]).catch(() => undefined);
    sent++;
  }
  return sent;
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
    if (!(await paysInStars(billing, license, from.id))) continue;
    const take = billing.limits.panelLinks.take(license.id, now);
    if (!take.ok) continue;
    take.release();
    const link = await issueLink(billing, { tenant: `license:${license.id}`, role: "payer", issuer: "telegram" });
    buttons.push([{ text: serverName(license).slice(0, 64), url: link.url }]);
  }
  return buttons.length ? say(api, chat, t.panel_links, buttons) : say(api, chat, t.panel_none);
};
