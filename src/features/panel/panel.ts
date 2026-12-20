import type { LicenseRecord } from "../../infrastructure/billing/licenses";
import type { PanelLink, PanelRole } from "../../infrastructure/admin/panel-links";
import { type Billing, sha256 } from "../../entities/license/lib/billing";
import { settings } from "../../shared/infra/settings/settings";

/**
 * The server panel (since 7.0, TASK-2): a hosted license's own view of its server on allay.chat, without accounts or
 * passwords. The plugin (`/allay panel`) or the bot asks for a one-time link, `PANEL_URL` + `enter#<token>`; the
 * site's enter page trades the token for a session cookie at `POST /api/panel/enter`. The token rides after # so it
 * never reaches a server's log or a Referer, lives 10 minutes, works once, and only its digest is kept.
 */

/** How long a link may wait to be opened. */
export const LINK_TTL = 10 * 60_000;
/** A session ends after a day without a request (decision-2)… */
export const PANEL_IDLE = 86_400;
/** …and a week after the link was opened, however busy. */
export const PANEL_MAX = 7 * 86_400;
export const PANEL_COOKIE = "allay_panel";
/** The token's shape: 32 random bytes, base64url. */
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The name a server panel session and its audit entries carry: `panel:` and who opened the link (a player's pseudonym,
 * `console`, `telegram`, or since TASK-10.7 `claim` for the code of /allay link). An admin's name can't hold a colon, so the two never meet.
 */
export const actorOf = (issuer: string) => `panel:${issuer}`;
export const issuerOf = (username: string) => username.slice("panel:".length);

const random = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");

/** The license behind a tenant, while it may have a panel: it exists and is neither blocked nor revoked (moved). */
export const panelLicense = async (billing: Billing, tenant: string): Promise<LicenseRecord | null> => {
  if (!tenant.startsWith("license:")) return null;
  const license = await billing.licenses.get(tenant.slice("license:".length));
  return license && !license.blocked_at && !license.revoked_at ? license : null;
};

/** A new one-time link into [tenant]'s panel with [role]. */
export const issueLink = async (billing: Billing, link: Omit<PanelLink, "expires_at">) => {
  const token = random(32);
  const expires = new Date(billing.now().getTime() + LINK_TTL);
  await billing.panel.add(sha256(token), { ...link, expires_at: expires });
  return { url: `${settings.get("PANEL_URL")}enter#${token}`, expires_at: expires.toISOString() };
};

/** What each role may do; `payer` sees what it paid for, and only `full` changes the server's things. */
export const mayChange = (role?: PanelRole) => role === "full";

/**
 * Who may see the server's players, bans, usage, sessions, and journal (since 7.0, TASK-2.4): the server's own operators,
 * `full` and `view`. A payer from the bot sees what it paid for and never the players (the owner, 2026-12-18).
 */
export const mayRead = (role?: PanelRole) => role === "full" || role === "view";

/**
 * Who may pay, switch, top up, move a subscription, or hand a Solo license on in the cabinet (since 7.0, TASK-10.7):
 * `full` and `payer`. A read-only session only reads (the owner, 2026-12-18).
 */
export const mayPay = (role?: PanelRole) => role === "full" || role === "payer";
