import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import type { Pseudonyms } from "../../infrastructure/privacy/pseudonyms";
import { logger } from "../../shared/logging/logger";
import { API_ERRORS, ApiFailure, apierror } from "../../shared/types/errors";
import type { Caller } from "../../entities/license/lib/caller";
import type { Billing } from "../../entities/license/lib/billing";
import { kindOf } from "../../entities/license/lib/plans";
import { settings } from "../../shared/infra/settings/settings";

/**
 * A Solo license serves one player: the first who asks takes it, and anyone else gets `SOLO_PLAYER_TAKEN` before
 * anything runs or costs. The license keeps that player by pseudonym only. The payer hands it to another player in
 * the bot, an admin in the panel. A server's license and a self-hosted backend pass through.
 */
export const soloRefusal = async (billing: Billing, pseudonyms: Pseudonyms, caller: Caller, userId: string): Promise<ApiFailure | undefined> => {
  const license = caller.license;
  if (!billing.enabled || !license || kindOf(license) !== "solo") return undefined;
  const player = pseudonyms.of(caller.tenant, userId);
  if (license.player === player) return undefined;
  if (license.player || !(await billing.licenses.bind(license.id, player, billing.now()))) return new ApiFailure(apierror(API_ERRORS.SOLO_PLAYER_TAKEN));
  logger.info(`Solo license ${license.id} now belongs to its first player`);
  return undefined;
};

/** When the payer may hand a Solo license on again: SOLO_RELEASE_DAYS after the last time, or now. */
export const releaseAt = (license: Pick<LicenseRecord, "released_at">) => {
  const days = settings.get("SOLO_RELEASE_DAYS");
  return license.released_at ? new Date(license.released_at.getTime() + days * 86_400_000) : null;
};

/**
 * The payer hands a Solo license to another player: the next who asks takes it. Once every SOLO_RELEASE_DAYS, so one
 * Solo license doesn't serve a whole server in turns; the panel may do it any time. The bot and, since 7.0, the
 * site's pay page by claim code.
 */
export const releaseSolo = async (billing: Billing, license: LicenseRecord): Promise<{ kind: "released" | "free" } | { kind: "wait"; until: Date }> => {
  if (kindOf(license) !== "solo" || !license.player) return { kind: "free" };
  const next = releaseAt(license);
  if (next && next > billing.now()) return { kind: "wait", until: next };
  await billing.licenses.update(license.id, { player: undefined, player_bound_at: undefined, released_at: billing.now() });
  logger.info(`Solo license ${license.id} handed to its next player`);
  return { kind: "released" };
};
