import { timingSafeEqual } from "node:crypto";
import type { KnownServer } from "../../infrastructure/servers/servers";
import { type GrantRecord, type LicenseRecord, type LicenseStore, windowsOf } from "../../infrastructure/billing/licenses";
import type { TelegramApi } from "../telegram/telegram.client";
import { logger } from "../../shared/logging/logger";
import { API_ERRORS, ApiFailure, apierror } from "../../shared/types/errors";
import type { Net } from "./byok";
import { Limiter, byokLimiter, byokTotalLimiter, hostedLimiter, licenseLimiter, licenseTotalLimiter, trialLimiter, writesLimiter } from "./limits";
import type { Trials } from "./trial/trial";
import type { PaymentMethod } from "./methods";
import { type LicenseKind, type Quota, allocate, kindOf, quotaOf } from "./plans";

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
  /** Per tenant, except the totals: `byokTotal`, `licensesTotal`, and `trial` count everyone under the key "all". */
  limits: { byok: Limiter; byokTotal: Limiter; hosted: Limiter; licenses: Limiter; licensesTotal: Limiter; writes: Limiter; trial: Limiter };
  /** Servers' fingerprints for trials (since 6.37). */
  trials: Trials;
  /** Card payments (since 6.37), when the card provider is set up; Stars go through `bot.api`. */
  card?: PaymentMethod;
  now: () => Date;
}

export const newLimits = () => ({
  byok: byokLimiter(),
  byokTotal: byokTotalLimiter(),
  hosted: hostedLimiter(),
  licenses: licenseLimiter(),
  licensesTotal: licenseTotalLimiter(),
  writes: writesLimiter(),
  trial: trialLimiter(),
});

export const selfHosted = () => ["1", "true", "yes"].includes((process.env.SELFHOSTED || "").toLowerCase());

export const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

const random = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");

const CLAIM_TTL = 24 * 3_600_000;

export interface Claim {
  claim_code: string;
  pay_url: string;
  claim_expires_at: string;
}

const newClaim = async (billing: Billing, licenseId: string): Promise<Claim> => {
  const code = random(12);
  const expires = new Date(billing.now().getTime() + CLAIM_TTL);
  await billing.licenses.update(licenseId, { claim_hash: sha256(code), claim_expires: expires });
  return { claim_code: code, pay_url: `https://t.me/${billing.bot.username}?start=${code}`, claim_expires_at: expires.toISOString() };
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
  const quota = quotaOf(windows, billing.now());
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
    // Since 6.37: `active` while the license runs on a trial alone, `ended` once it's over with nothing paid, else null.
    trial: trialOf(license, windows, billing.now()),
  };
};

/**
 * Where a license stands with its trial (since 6.37): running on it alone, over (spent or past its end) with nothing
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

/** Charges what a run cost to the license's open windows, a shared trial among them. */
export const charge = async (billing: Billing, license: Pick<LicenseRecord, "id" | "trial_grant">, usd: number) => {
  try {
    const grants = await windowsOf(billing.licenses, license);
    for (const part of allocate(grants, usd, billing.now())) await billing.licenses.charge(part.grant, part.usd, part.period);
  } catch (error) {
    logger.error(`Couldn't charge license ${license.id} $${usd}: ${String(error)}`);
  }
};
