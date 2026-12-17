import { createHmac, timingSafeEqual } from "node:crypto";

/** How far a delivery's timestamp may be from our clock, as Standard Webhooks advises: older ones are replays. */
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/**
 * The keys a `whsec_…` secret may stand for. Standard Webhooks reads the part after `whsec_` as base64; Polar's
 * endpoints made before 2026-09-08 sign with the UTF-8 bytes of the whole string instead. The dashboard says which,
 * so both are tried, as Polar's SDKs do.
 */
const keysOf = (secret: string) => {
  const keys = [Buffer.from(secret, "utf8")];
  if (secret.startsWith("whsec_")) {
    const decoded = Buffer.from(secret.slice(6), "base64");
    if (decoded.length) keys.unshift(decoded);
  }
  return keys;
};

/**
 * Whether a delivery is signed with [secret] (Standard Webhooks): `webhook-signature` holds one or more
 * `v1,<base64 HMAC-SHA256>` of `<webhook-id>.<webhook-timestamp>.<body>`, and the timestamp is recent.
 */
export const signedBy = (secret: string, headers: Headers, body: string, now: Date) => {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  if (!id || !timestamp || !signatures || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return false;
  const given = signatures
    .split(" ")
    .filter((s) => s.startsWith("v1,"))
    .map((s) => Buffer.from(s.slice(3), "base64"));
  return keysOf(secret).some((key) => {
    const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
    return given.some((g) => g.length === expected.length && timingSafeEqual(g, expected));
  });
};

/** Signs a delivery the way Polar does, for tests and fixtures. */
export const signWebhook = (secret: string, id: string, timestamp: number, body: string) =>
  `v1,${createHmac("sha256", keysOf(secret)[0]).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
