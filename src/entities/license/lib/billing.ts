import { timingSafeEqual } from "node:crypto";
import type { KnownServer } from "../../../infrastructure/servers/servers";
import { type GrantRecord, type LicenseRecord, type LicenseStore, type PaymentRecord, windowsOf } from "../../../infrastructure/billing/licenses";
import type { PanelLinkStore } from "../../../infrastructure/admin/panel-links";
import type { TelegramApi } from "../../../infrastructure/telegram/telegram.client";
import { logger } from "../../../shared/logging/logger";
import { API_ERRORS, ApiFailure, apierror } from "../../../shared/types/errors";
import type { Net } from "./byok";
import {
  Limiter, type Line, byokLimiter, byokTotalLimiter, checkoutLimiter, hostedLine, hostedRateLimiter, licenseLimiter, licenseTotalLimiter, promoLimiter, panelLinkLimiter, transferEmailLimiter, transferLimiter,
  trialLimiter, writesLimiter, handoverLimiter,
} from "./limits";
import type { Trials } from "./trial/trial";
import type { PaymentMethod } from "./methods";
import type { PolarApi } from "../../../infrastructure/polar/polar.client";
import { portalUrl } from "../../../infrastructure/polar/polar.client";
import type { WebhookLog } from "../../../infrastructure/billing/webhooks";
import type { CommerceStore } from "../../../infrastructure/billing/commerce";
import { type LicenseKind, type Quota, allocate, kindOf, quotaOf } from "./plans";
import { settings } from "../../../shared/infra/settings/settings";

/** Everything billing needs; production builds it from the environment, tests from fakes. */
export interface Billing {
  /** Off on self-hosted backends (SELFHOSTED=1): everyone runs on the backend's key, nobody needs a license. */
  enabled: boolean;
  licenses: LicenseStore;
  net: Net;
  /** The Telegram bot that takes payments; its username is known once it has started, and nothing is set without a bot. */
  bot: {
    username?: string;
    api?: TelegramApi;
    /** What Telegram must send in X-Telegram-Bot-Api-Secret-Token with every webhook call. */
    secret?: string;
    /** Telegram user ids allowed to /refund. */
    admins: number[];
  };
  /**
   * Per tenant, except the totals: `byokTotal`, `licensesTotal`, and `trial` count everyone under the key "all";
   * `hostedRate` counts a license's server (`<tenant>\n<server id>`); `transfers` a license and an address.
   */
  limits: {
    byok: Limiter;
    byokTotal: Limiter;
    hostedRate: Limiter;
    /** Since 7.0 (TASK-16): places in work per server and per license, and the line for them, keyed by tenant. */
    line: Line;
    licenses: Limiter;
    licensesTotal: Limiter;
    writes: Limiter;
    trial: Limiter;
    transfers: Limiter;
    /** Moves tried per payer's email, as a SHA-256 of it (since TASK-11). */
    transferEmails: Limiter;
    checkouts: Limiter;
    /** Promo codes tried (since 7.0), per license, address, or Telegram account. */
    promos: Limiter;
    /** Links into the server panel handed out (since 7.0), per license. */
    panelLinks: Limiter;
    /** Requests to hand a server over in the bot (since 7.0), per license. */
    handovers: Limiter;
  };
  /** Servers' fingerprints for trials (since 7.0). */
  trials: Trials;
  /** Card payments (since 7.0), when the card provider is set up; Stars go through `bot.api`. */
  card?: PaymentMethod;
  /** Polar's API behind the card (since 7.0), for checkouts; absent without POLAR_ACCESS_TOKEN. */
  polar?: PolarApi;
  /** Webhook deliveries already handled, so a redelivery does nothing twice. */
  webhooks: WebhookLog;
  /** Personal offers, promo codes, and the Polar products the backend made (since 7.0). */
  commerce: CommerceStore;
  /** One-time links into a server's panel (since 7.0), from the plugin and the bot. */
  panel: PanelLinkStore;
  now: () => Date;
}

export const newLimits = () => ({
  byok: byokLimiter(),
  byokTotal: byokTotalLimiter(),
  hostedRate: hostedRateLimiter(),
  line: hostedLine(),
  licenses: licenseLimiter(),
  licensesTotal: licenseTotalLimiter(),
  writes: writesLimiter(),
  trial: trialLimiter(),
  transfers: transferLimiter(),
  transferEmails: transferEmailLimiter(),
  checkouts: checkoutLimiter(),
  promos: promoLimiter(),
  panelLinks: panelLinkLimiter(),
  handovers: handoverLimiter(),
});

/** SELFHOSTED (server.selfhosted): billing off, every plugin with PLUGIN_TOKEN on this backend's key. */
export const selfHosted = () => settings.startup("SELFHOSTED");

export const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

const random = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");

const CLAIM_TTL = 24 * 3_600_000;

export interface Claim {
  claim_code: string;
  pay_url: string;
  claim_expires_at: string;
}

/** The bot's link for a claim code, where Stars are paid; null without the bot. */
export const botUrl = (billing: Billing, code: string) => (billing.bot.username ? `https://t.me/${billing.bot.username}?start=${code}` : null);

/** Since 7.0 /allay link opens the site's pay page (PAY_URL), which offers a card and Stars; PAY_ON_SITE off keeps the bot. */
const onSite = () => settings.get("PAY_ON_SITE");

/** Whether /allay link has somewhere to send: the site needs the bot or the card, the bot itself. */
export const payable = (billing: Billing) => !!billing.bot.username || (onSite() && !!billing.polar);

/**
 * A new claim code for [licenseId], which replaces the one before. It lasts 24 hours and is never used up by reading:
 * the plugin shows it to operators only, and whoever holds it may pay, take the server over in the bot, or move a
 * subscription onto it with the payer's email and order number.
 */
const newClaim = async (billing: Billing, licenseId: string): Promise<Claim> => {
  const code = random(12);
  const expires = new Date(billing.now().getTime() + CLAIM_TTL);
  await billing.licenses.update(licenseId, { claim_hash: sha256(code), claim_expires: expires });
  const url = onSite() ? `${settings.get("PAY_URL")}${code}/` : botUrl(billing, code);
  return { claim_code: code, pay_url: url ?? "", claim_expires_at: expires.toISOString() };
};

/** A new license: `<id>.<secret>`, where only the secret's digest is kept. A Solo one serves one player. */
export const createLicense = async (billing: Billing, name?: string, kind: LicenseKind = "server", maxPlayers?: number): Promise<{ license: string; license_id: string } & Claim> => {
  const id = random(9).replace(/[-_]/g, "x");
  const secret = random(32);
  await billing.licenses.create({
    id,
    secret_hash: sha256(secret),
    name,
    created_at: billing.now(),
    renews: false,
    ...(kind === "solo" ? { kind } : {}),
    ...(maxPlayers !== undefined ? { max_players: maxPlayers } : {}),
  });
  logger.info(`${kind === "solo" ? "Solo license" : "License"} ${id} created`);
  return { license: `${id}.${secret}`, license_id: id, ...(await newClaim(billing, id)) };
};

export const refreshClaim = async (billing: Billing, license: LicenseRecord, name?: string) => {
  if (name && name !== license.name) await billing.licenses.update(license.id, { name });
  return { license_id: license.id, ...(await newClaim(billing, license.id)) };
};

/** How the bot names a server: the name the plugin sent, or the license id. */
export const serverName = (license: LicenseRecord) => license.name || license.id;

/**
 * How the panel names a license: the name its owner gave a server behind it (`server.name` in the plugin's config),
 * the newest such, rather than the MOTD /allay link sent; the stored name or the id only when no server has one.
 */
export const licenseName = (license: LicenseRecord, known: Array<Pick<KnownServer, "tenant" | "name">>) =>
  known.find((s) => s.tenant === `license:${license.id}` && s.name)?.name ?? serverName(license);

/** The license an `Authorization: Bearer <id>.<secret>` header names, or why not. */
export const verifyLicense = async (billing: Billing, header: string | null): Promise<LicenseRecord | ApiFailure> => {
  const match = header?.match(/^Bearer\s+([A-Za-z0-9]+)\.([A-Za-z0-9_-]+)\s*$/);
  if (!match) return new ApiFailure(apierror(header ? API_ERRORS.LICENSE_INVALID : API_ERRORS.LICENSE_REQUIRED));
  const license = await billing.licenses.get(match[1]);
  const given = Buffer.from(sha256(match[2]));
  const kept = Buffer.from(license?.secret_hash ?? "0".repeat(64));
  // Compare even when the id is unknown, so timing doesn't tell which ids exist.
  // A revoked key reads as unknown, which the plugin already answers with “delete license.key and /allay link”.
  if (!timingSafeEqual(given, kept) || !license || license.revoked_at) return new ApiFailure(apierror(API_ERRORS.LICENSE_INVALID));
  return license;
};

export const quotaFor = async (billing: Billing, license: LicenseRecord): Promise<Quota> =>
  quotaOf(await windowsOf(billing.licenses, license), billing.now());

/** The status `GET /api/v2/license` answers and the bot shows. */
export const statusOf = async (billing: Billing, license: LicenseRecord) => {
  const windows = await windowsOf(billing.licenses, license);
  const subscription = license.subscription_charge_id ? await billing.licenses.payment(license.subscription_charge_id) : null;
  return statusFrom(license, windows, quotaOf(windows, billing.now()), subscription, billing.now());
};

/** The status from what's read already: the account (`account.ts`) reads the windows once for everything it answers. */
export const statusFrom = (license: LicenseRecord, windows: GrantRecord[], quota: Quota, subscription: PaymentRecord | null, now: Date) => {
  // Since 7.0: a card subscription stops in Polar's customer portal, which the payer opens with a code by email.
  const manage = subscription?.method === "card" ? portalUrl() : null;
  return {
    billing: true,
    license_id: license.id,
    // Since 6.12: a Solo license answers one player, and says whether one has it yet.
    kind: kindOf(license),
    ...(kindOf(license) === "solo" ? { bound: license.player !== undefined } : {}),
    linked: license.telegram_user_id !== undefined,
    active: quota.active && !license.blocked_at,
    plan: license.plan ?? null,
    paid_until: quota.paidUntil?.toISOString() ?? null,
    renews: license.renews && quota.active,
    quota: { used_percent: quota.usedPercent, resets_at: quota.resetsAt?.toISOString() ?? null },
    last_payment_at: license.last_payment_at?.toISOString() ?? null,
    // Since 7.0: `active` while the license runs on a trial alone, `ended` once it's over with nothing paid, else null.
    trial: trialOf(license, windows, now),
    ...(manage ? { manage_url: manage } : {}),
  };
};

/**
 * Where a license stands with its trial (since 7.0): running on it alone, over (spent or past its end) with nothing
 * paid, or null when it never had one or pays or paid by other means.
 */
export const trialOf = (license: Pick<LicenseRecord, "trial_grant" | "last_payment_at">, grants: GrantRecord[], now: Date): "active" | "ended" | null => {
  if (!license.trial_grant || license.last_payment_at || grants.some((g) => !g.trial)) return null;
  const trial = grants.find((g) => g.id === license.trial_grant);
  return trial && trial.starts <= now && now < trial.ends && trial.spent < trial.budget ? "active" : "ended";
};

/** Why a license can't ask now, or nothing when it can. A trial that's over is a limit used up, marked `trial`. */
export const refusal = (quota: Quota, trial: "active" | "ended" | null = null): ApiFailure | undefined => {
  if (trial === "ended") return new ApiFailure({ ...apierror(API_ERRORS.QUOTA_EXCEEDED), trial: true });
  if (!quota.active) return new ApiFailure(apierror(API_ERRORS.SUBSCRIPTION_INACTIVE));
  if (quota.remaining <= 0) {
    return new ApiFailure({ ...apierror(API_ERRORS.QUOTA_EXCEEDED), ...(quota.resetsAt ? { resets_at: quota.resetsAt.toISOString() } : {}) });
  }
  return undefined;
};

/** Charges what a run cost to the license's open windows, a shared trial among them; a run on a [tier] to that tier's (since 7.0). */
export const charge = async (billing: Billing, license: Pick<LicenseRecord, "id" | "trial_grant">, usd: number, tier?: string) => {
  try {
    const grants = await windowsOf(billing.licenses, license);
    for (const part of allocate(grants, usd, billing.now(), tier)) await billing.licenses.charge(part.grant, part.usd, part.period);
  } catch (error) {
    logger.error(`Couldn't charge license ${license.id} $${usd}: ${String(error)}`);
  }
};
