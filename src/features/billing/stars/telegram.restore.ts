import type { LicenseRecord } from "../../../infrastructure/billing/licenses";
import { jsonError } from "../../../shared/lib/http";
import { logger } from "../../../shared/logging/logger";
import { type Billing, sha256 } from "../../../entities/license/lib/billing";
import { sells } from "../providers";

/**
 * Restoring Stars without a claim code (since 7.0, TASK-10.9). Plugins since 7.0 show no code, so the server panel's
 * “Restore in the bot” asks for a one-time link instead: `https://t.me/<bot>?start=<token>`, 32 random bytes,
 * 10 minutes, once, kept as SHA-256. It does what a claim code did in the bot: ties the new server to the account that
 * opens it and offers to move what that account paid in Stars for another server. Only a session with the full role
 * gets one (an operator, as the claim code it replaces). In memory, as the backend runs as one instance: a restart
 * only means asking again.
 */
const TTL = 10 * 60_000;
const tokens = new Map<string, { license: string; until: number }>();

/** A start parameter that is a restore token rather than a claim code (16 characters). */
export const RESTORE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

/** A new link into the bot for [license], or null when the bot isn't there. */
export const issueRestore = (billing: Billing, license: LicenseRecord) => {
  if (!billing.bot.username || !billing.bot.api) return null;
  const now = billing.now().getTime();
  for (const [key, value] of tokens) if (value.until <= now) tokens.delete(key);
  const token = random();
  tokens.set(sha256(token), { license: license.id, until: now + TTL });
  return { url: `https://t.me/${billing.bot.username}?start=${token}`, expires_at: new Date(now + TTL).toISOString() };
};

/** The license a restore token names, used up by reading; null when it's unknown or expired. */
export const takeRestore = (billing: Billing, token: string) => {
  const key = sha256(token);
  const found = tokens.get(key);
  tokens.delete(key);
  return found && found.until > billing.now().getTime() ? found.license : null;
};

/** POST /api/panel/billing/restore: the link, 30 an hour per license with the panel's links. */
export const restoreLink = (billing: Billing, license: LicenseRecord) => {
  if (!sells("stars")) return jsonError({ code: "STARS_OFF", message: "Stars aren't set up on this backend", statusCode: 409 });
  const take = billing.limits.panelLinks.take(license.id, billing.now().getTime());
  if (!take.ok) return jsonError({ code: "RATE_LIMITED", message: "Too many links; try again later", statusCode: 429, retry_after: take.retryAfter });
  take.release();
  const made = issueRestore(billing, license);
  if (!made) {
    return jsonError({ code: "STARS_OFF", message: "Stars aren't set up on this backend", statusCode: 409 });
  }
  logger.info(`License ${license.id}: a restore link into the bot`);
  return Response.json(made);
};
