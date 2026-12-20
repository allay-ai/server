import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import { logger } from "../../shared/logging/logger";
import type { Billing } from "../../entities/license/lib/billing";
import { renewing } from "./payments";
import { kindOf } from "../../entities/license/lib/plans";
import { releaseAt } from "./solo";

/** Why a license's subscription can't move to another one; the card's and the bot's ways share these. */
export class MoveRefused extends Error {
  constructor(
    readonly code: "SAME_LICENSE" | "KIND_DIFFERS" | "LICENSE_BLOCKED" | "ALREADY_RENEWING" | "RELEASE_WAIT",
    /** For `RELEASE_WAIT`: when the Solo license may go to another player again. */
    readonly until?: Date,
  ) {
    super(code);
  }
}

/**
 * Moves what [from] paid for to [to] (since 7.0), when its license.key was lost: the payments but refunded ones, the
 * paid windows, the subscription, and the card payer's email. The old license is revoked, so its key and claim code
 * stop working, and `moved_to` sends its subscription's renewals to the new one: a Stars renewal keeps naming the old
 * license, since Telegram never changes an invoice's payload. Both ways in share it: a card receipt on the pay page
 * (`card/transfer.ts`) and the paying Telegram account in the bot. [by] is that account, for its limit.
 *
 * A Solo license's player is part of what it serves: a move hands it to whoever asks first on the new one, so it waits
 * for SOLO_RELEASE_DAYS like any hand-over, and starts that clock again.
 */
export const moveLicense = async (billing: Billing, from: LicenseRecord, to: LicenseRecord, by?: { telegram: number }) => {
  if (from.id === to.id) throw new MoveRefused("SAME_LICENSE");
  if (to.blocked_at || to.revoked_at || from.blocked_at || from.revoked_at) throw new MoveRefused("LICENSE_BLOCKED");
  // A server's subscription can't serve one player's game, nor the other way round.
  if (kindOf(from) !== kindOf(to)) throw new MoveRefused("KIND_DIFFERS");
  if (await renewing(billing, to)) throw new MoveRefused("ALREADY_RENEWING");
  const now = billing.now();
  const handsOver = kindOf(from) === "solo" && !!from.player;
  const next = handsOver ? releaseAt(from) : null;
  if (next && next > now) throw new MoveRefused("RELEASE_WAIT", next);
  await billing.licenses.transfer(from.id, to.id);
  await billing.licenses.update(to.id, {
    ...(from.plan ? { plan: from.plan } : {}),
    renews: from.renews,
    ...(from.subscription_charge_id ? { subscription_charge_id: from.subscription_charge_id } : {}),
    ...(from.last_payment_at ? { last_payment_at: from.last_payment_at } : {}),
    ...(from.stopped_at ? { stopped_at: from.stopped_at } : {}),
    ...(from.payer_email ? { payer_email: from.payer_email } : {}),
    ...(from.unended_subscription ? { unended_subscription: from.unended_subscription } : {}),
    ...(handsOver ? { released_at: now } : from.released_at ? { released_at: from.released_at } : {}),
  });
  await billing.licenses.update(from.id, {
    revoked_at: now,
    renews: false,
    subscription_charge_id: undefined,
    payer_email: undefined,
    unended_subscription: undefined,
    claim_hash: undefined,
    claim_expires: undefined,
    moved_to: to.id,
    moved_at: now,
    ...(by ? { moved_by: by.telegram } : {}),
  });
  logger.info(`License ${from.id}'s subscription moved to license ${to.id}; the old key no longer works`);
  return { from: from.id };
};
