import { jsonError } from "../../../shared/lib/http";
import { API_ERRORS, apierror } from "../../../shared/types/errors";
import type { Billing } from "./billing";

/**
 * A license's writes to its players' data, its servers, and export links on a hosted backend: a license, free ones
 * included, names any player and server it likes, so without a cap one could fill the database every license shares.
 * A self-hosted backend trusts its own plugins.
 */
export const writesRefusal = (billing: Billing, tenant: string): Response | undefined => {
  if (!billing.enabled) return undefined;
  const taken = billing.limits.writes.take(tenant);
  if (!taken.ok) return jsonError({ ...apierror(API_ERRORS.WRITES_LIMITED), retry_after: taken.retryAfter });
  taken.release();
  return undefined;
};
