import type { AllayDeps } from "../../../agent/allay";
import { logger } from "../../../shared/logging/logger";
import { settings } from "../../../shared/infra/settings/settings";
import { type PolarEvent, handlePolarEvent } from "./polar.events";
import { signedBy } from "./signature";

export const POLAR_WEBHOOK_PATH = "/api/polar/webhook";

/** Polar's payloads are a few kilobytes; anything far larger isn't Polar. */
const MAX_BODY = 1_000_000;

/**
 * POST /api/polar/webhook (since 7.0): Polar's events, accepted only when signed with POLAR_WEBHOOK_SECRET
 * (Standard Webhooks) within five minutes, each delivery once. Polar takes any 2xx as delivered and retries the
 * rest, so a payment that didn't reach the books answers 500 and comes again.
 */
export const handlePolar = (deps: AllayDeps) => async (req: Request): Promise<Response> => {
  const { billing } = deps;
  const secret = settings.get("POLAR_WEBHOOK_SECRET");
  if (req.method !== "POST" || !billing.enabled || !secret) return new Response(null, { status: 404 });
  const body = await req.text();
  if (body.length > MAX_BODY) return new Response(null, { status: 413 });
  if (!signedBy(secret, req.headers, body, billing.now())) return new Response(null, { status: 403 });
  const delivery = `polar:${req.headers.get("webhook-id")}`;
  if (await billing.webhooks.seen(delivery)) return Response.json({ ok: true }, { status: 202 });
  let event: PolarEvent;
  try {
    event = JSON.parse(body) as PolarEvent;
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!event || typeof event.type !== "string" || typeof event.data !== "object" || event.data === null) return new Response(null, { status: 400 });
  try {
    await handlePolarEvent(billing, event);
  } catch (error) {
    logger.error(`Polar event ${event.type} failed: ${String(error)}`);
    return new Response(null, { status: 500 });
  }
  await billing.webhooks.mark(delivery, billing.now());
  return Response.json({ ok: true }, { status: 202 });
};
