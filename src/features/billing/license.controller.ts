import type { Server } from "bun";
import { z } from "zod";
import type { AllayDeps } from "../../agent/allay";
import { jsonError } from "../../shared/lib/http";
import { API_ERRORS, ApiFailure, apierror } from "../../shared/types/errors";
import { LOADERS, SIDES } from "../../agent/agent.types";
import { createLicense, payable, refreshClaim, verifyLicense } from "../../entities/license/lib/billing";
import { accountOf, countryOf, licenseView } from "./account";
import { soloOn } from "../../entities/license/lib/plans";
import { clientAddress, rateKey } from "../../shared/lib/address";
import { settings } from "../../shared/infra/settings/settings";
import { trustOf } from "../../shared/infra/settings/trust";
import { licenseTenant } from "../../entities/license/lib/caller";

// loader and side since 6.12: a license made in a player's own game is Solo while SOLO_PLANS is on.
const bodySchema = z
  .object({
    name: z.string().max(200).optional(),
    loader: z.enum(LOADERS).optional().catch(undefined),
    side: z.enum(SIDES).optional().catch(undefined),
    // Since 7.0: server.properties' max-players, for recognising a server that never registered.
    max_players: z.number().int().min(0).max(1_000_000).optional().catch(undefined),
  })
  .catch({});

/** The MOTD the plugin sends, without formatting codes, in one line. */
const nameOf = (name?: string) => name?.replace(/§./g, "").replace(/\s+/g, " ").trim().slice(0, 64) || undefined;

/**
 * POST /api/v2/license makes a license, or a fresh claim code for the one in `Authorization`; GET answers its status.
 * A new license is free: it identifies a server, and pays only once someone pays for it. With billing off both say
 * so, and the plugin needs neither.
 */
export const handleLicense = (deps: AllayDeps) => async (req: Request, server?: Server<undefined>): Promise<Response> => {
  const { billing } = deps;
  if (req.method !== "GET" && req.method !== "POST") return jsonError(apierror(API_ERRORS.METHOD_NOT_SUPPORTED));
  if (!billing.enabled) return Response.json({ billing: false });
  const header = req.headers.get("Authorization");

  if (req.method === "GET") {
    if (!header) return jsonError(apierror(API_ERRORS.LICENSE_REQUIRED));
    const license = await verifyLicense(billing, header);
    if (license instanceof ApiFailure) return jsonError(license.toApiError());
    // Since 7.0: `?country=` from the plugin's GeoIP picks the ways to pay; it's used for this answer only.
    const country = countryOf(new URL(req.url).searchParams.get("country"));
    return Response.json(licenseView(await accountOf(billing, license, { country })));
  }

  if (!payable(billing)) return jsonError(apierror(API_ERRORS.BILLING_UNAVAILABLE));
  const body = bodySchema.parse(await req.json().catch(() => ({})));
  const name = nameOf(body.name);
  if (header) {
    const license = await verifyLicense(billing, header);
    if (license instanceof ApiFailure) return jsonError(license.toApiError());
    // A name a server registered beats what /allay link sends, which older plugins take from the MOTD.
    const registered = (await deps.servers?.list(licenseTenant(license.id)))?.find((s) => s.name)?.name;
    if (body.max_players !== undefined && body.max_players !== license.max_players) await billing.licenses.update(license.id, { max_players: body.max_players });
    return Response.json(await refreshClaim(billing, license, registered ?? name));
  }
  // Behind a proxy the peer is the proxy, so the client's own address comes from it, and only from a trusted one.
  const now = billing.now().getTime();
  const take = billing.limits.licenses.take(rateKey(clientAddress(req, server, trustOf(settings))), now);
  if (!take.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), retry_after: take.retryAfter });
  take.release();
  const total = billing.limits.licensesTotal.take("all", now);
  if (!total.ok) return jsonError({ ...apierror(API_ERRORS.RATE_LIMITED), retry_after: total.retryAfter });
  total.release();
  const solo = soloOn() && (body.side === "integrated" || body.side === "client");
  return Response.json(await createLicense(billing, name, solo ? "solo" : "server", body.max_players));
};
