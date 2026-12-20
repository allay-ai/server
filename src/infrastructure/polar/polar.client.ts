import { settings } from "../../shared/infra/settings/settings";

/**
 * Polar's API (since 7.0): Polar sells card subscriptions as the merchant of record. The backend makes checkouts,
 * stops subscriptions, refunds orders, and reads orders, with an organization access token.
 */
export interface PolarApi {
  call<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T>;
}

/** Polar refused a call: its status and error type, never the token or the body we sent. */
export class PolarFailure extends Error {
  constructor(
    readonly status: number,
    readonly type?: string,
  ) {
    super(`Polar answered ${status}${type ? ` ${type}` : ""}`);
  }
}

export const POLAR_API = "https://api.polar.sh";
/**
 * The API version every call pins (Polar-Version). Without it Polar answers with its Current version, which changes
 * each quarter; the webhook endpoints pin the same one (api_version), and test/fixtures/polar/ are its payloads.
 * Polar removes a version about nine months after it appears: 2026-10 goes in early April 2027.
 */
export const POLAR_VERSION = "2026-10";
export const POLAR_SANDBOX_API = "https://sandbox-api.polar.sh";

export const polarApi = (token: string, sandbox: boolean, fetcher: (url: string, init?: RequestInit) => Promise<Response>): PolarApi => ({
  async call<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) {
    const response = await fetcher(`${sandbox ? POLAR_SANDBOX_API : POLAR_API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Polar-Version": POLAR_VERSION, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const parsed = (await response.json().catch(() => undefined)) as { error?: unknown; type?: unknown } | undefined;
    if (!response.ok) {
      const type = typeof parsed?.error === "string" ? parsed.error : typeof parsed?.type === "string" ? parsed.type : undefined;
      throw new PolarFailure(response.status, type?.slice(0, 80));
    }
    return parsed as T;
  },
});

/** Whether Polar takes test money: POLAR_MODE (payments.polar.mode), or POLAR_SANDBOX before 7.0. */
export const sandbox = () => settings.get("POLAR_MODE") === "sandbox";

/** Polar as the settings set it up: nothing without POLAR_ACCESS_TOKEN, so nothing is sold by card. */
export const polarFromSettings = (fetcher: (url: string, init?: RequestInit) => Promise<Response>): PolarApi | undefined => {
  const token = settings.get("POLAR_ACCESS_TOKEN");
  return token ? polarApi(token, sandbox(), fetcher) : undefined;
};

/**
 * Polar's customer portal, where a payer signs in with a code sent to their email and cancels a subscription or
 * reads receipts. A plain link on purpose: only the payer's mailbox opens it. Null without POLAR_ORGANIZATION.
 */
export const portalUrl = () => {
  const organization = settings.get("POLAR_ORGANIZATION");
  return organization ? `https://${sandbox() ? "sandbox." : ""}polar.sh/${organization}/portal` : null;
};
