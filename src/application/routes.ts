import type { Server } from "bun";
import { observed } from "../infrastructure/telemetry/http";
import type { AllayDeps } from "../agent/allay";
import type { handleAdmin } from "../features/admin/admin.controller";
import type { handleAdminInit } from "../features/admin/init.controller";
import type { handleServer } from "../features/servers/server.controller";
import type { handleChatHistory } from "../features/chathistory/chathistory.controller";
import type { handleAsk } from "../features/ask/ask.controller";
import type { handleAskX } from "../features/askx/askx.controller";
import type { handleChat, handleRun, handleRunEvents, handleToolResult } from "../features/chat/chat.controller";
import type { handleLicense } from "../features/billing/license.controller";
import type { handleLicenseStars } from "../features/billing/stars.controller";
import type { handleHealth } from "../features/health/health.controller";
import type { handleTelegram } from "../features/telegram/telegram.controller";
import type { handlePolar } from "../features/billing/card/polar.controller";
import type { handlePay } from "../features/billing/pay.controller";
import type { handlePanel, handlePanelLink } from "../features/panel/panel.controller";
import type {
  handleWorkState, handleConsent, handleDeaths, handleExport, handleExportDownload, handleMemories, handleMemory, handlePrivacy, handleSession, handleState, handleUser,
} from "../features/users/users.controller";

interface Handlers {
  handleAsk: typeof handleAsk;
  handleAskX: typeof handleAskX;
  handleChat: typeof handleChat;
  handleToolResult: typeof handleToolResult;
  /** Since 6.31: reading a run on after a dropped connection, and cancelling it. */
  handleRun?: typeof handleRun;
  handleRunEvents?: typeof handleRunEvents;
  handleHealth: typeof handleHealth;
  handleUser: typeof handleUser;
  handleSession: typeof handleSession;
  handleConsent: typeof handleConsent;
  handleMemories: typeof handleMemories;
  handleMemory: typeof handleMemory;
  handleLicense: typeof handleLicense;
  /** Since 7.0 (TASK-10.12): the plugin's Stars invoice link. */
  handleLicenseStars?: typeof handleLicenseStars;
  handleTelegram: typeof handleTelegram;
  /** Since 7.0: Polar's webhook for card payments. */
  handlePolar?: typeof handlePolar;
  /** Since 7.0: the site's pay page by claim code. */
  handlePay?: typeof handlePay;
  handleAdminInit?: typeof handleAdminInit;
  /** Since 6.5; tests that don't touch it leave it out. */
  handlePrivacy?: typeof handlePrivacy;
  /** Since 6.7. */
  handleServer?: typeof handleServer;
  /** Since 6.34. */
  handleChatHistory?: typeof handleChatHistory;
  /** Since 6.9: what the plugin kept on disk before, and the player's copy by link. */
  handleDeaths?: typeof handleDeaths;
  handleState?: typeof handleState;
  /** Since 6.31. */
  handleWorkState?: typeof handleWorkState;
  handleExport?: typeof handleExport;
  handleExportDownload?: typeof handleExportDownload;
  handleAdmin?: typeof handleAdmin;
  /** Since 7.0: the server panel's API and the plugin's one-time link into it. */
  handlePanel?: typeof handlePanel;
  handlePanelLink?: typeof handlePanelLink;
  /** The panel's built pages, served at /admin. */
  adminPages?: (req: Request) => Promise<Response>;
  /** Since 7.0: the same build as the server panel, served at /panel. */
  panelPages?: (req: Request) => Promise<Response>;
  /** Since 7.0: an older plugin's pay link at /pay/<claim code>/, sent on into the server panel. */
  payLinks?: (req: Request) => Promise<Response>;
}

type Route = (req: Request, server: Server<undefined>) => Promise<Response>;

/** Headers every API answer carries: nothing sniffs its type, nothing frames it, and no page it's on learns where it came from. */
const API_HEADERS = { "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" };

const secured =
  (route: Route): Route =>
  async (req, server) => {
    const response = await route(req, server);
    for (const [name, value] of Object.entries(API_HEADERS)) if (!response.headers.has(name)) response.headers.set(name, value);
    return response;
  };

/**
 * The HTTP routes, built from injected services so tests can serve them with fakes. Every route identifies its
 * caller (a plugin's license or token, or a panel session) except health, the Telegram webhook (its own secret), Polar's webhook (its signature),
 * license creation, a player's copy by link (the token is the key), the pay page's API (the claim code is the key), the panel's pages and sign-in, and the server panel's enter (a one-time token); `test/access.test.ts` walks this table to keep it so.
 */
export const routes = (deps: AllayDeps, h: Handlers): Record<string, Route> => {
  const api: Record<string, Route> = {
    "/api/health": h.handleHealth(deps),
    "/api/ask": h.handleAsk(deps),
    "/api/askx": h.handleAskX(deps),
    "/api/v2/chat": h.handleChat(deps),
    "/api/v2/chat/:runId/tools/:callId": h.handleToolResult(deps),
    ...(h.handleRun ? { "/api/v2/chat/:runId": h.handleRun(deps) } : {}),
    ...(h.handleRunEvents ? { "/api/v2/chat/:runId/events": h.handleRunEvents(deps) } : {}),
    "/api/v2/users/:userId": h.handleUser(deps),
    "/api/v2/users/:userId/session": h.handleSession(deps),
    "/api/v2/users/:userId/consent": h.handleConsent(deps),
    ...(h.handleServer ? { "/api/v2/server": h.handleServer(deps) } : {}),
    ...(h.handleChatHistory ? { "/api/v2/chat-history": h.handleChatHistory(deps) } : {}),
    ...(h.handlePrivacy ? { "/api/v2/users/:userId/privacy": h.handlePrivacy(deps) } : {}),
    ...(h.handleDeaths ? { "/api/v2/users/:userId/deaths": h.handleDeaths(deps) } : {}),
    ...(h.handleState ? { "/api/v2/users/:userId/state": h.handleState(deps) } : {}),
    // /agents is what plugin 6.35 calls the same thing.
    ...(h.handleWorkState ? { "/api/v2/users/:userId/workstate": h.handleWorkState(deps), "/api/v2/users/:userId/agents": h.handleWorkState(deps) } : {}),
    ...(h.handleExport ? { "/api/v2/users/:userId/export": h.handleExport(deps) } : {}),
    ...(h.handleExportDownload ? { "/api/v2/exports/:token": h.handleExportDownload(deps) } : {}),
    "/api/v2/users/:userId/memories": h.handleMemories(deps),
    "/api/v2/users/:userId/memories/:memoryId": h.handleMemory(deps),
    "/api/v2/license": h.handleLicense(deps),
    ...(h.handleLicenseStars ? { "/api/v2/license/stars": h.handleLicenseStars(deps) } : {}),
    "/api/telegram/webhook": h.handleTelegram(deps),
    ...(h.handlePolar ? { "/api/polar/webhook": h.handlePolar(deps) } : {}),
    ...(h.handlePay
      ? {
          "/api/v2/pay/:claim": h.handlePay(deps),
          "/api/v2/pay/:claim/checkout": h.handlePay(deps),
          "/api/v2/pay/:claim/release": h.handlePay(deps),
          "/api/v2/pay/:claim/transfer": h.handlePay(deps),
          // Since 7.0: a gift promo code.
          "/api/v2/pay/:claim/redeem": h.handlePay(deps),
        }
      : {}),
    ...(h.handleAdminInit ? { "/api/v2/admin/init": h.handleAdminInit(deps) } : {}),
    ...(h.handleAdmin ? { "/api/admin/*": h.handleAdmin(deps) } : {}),
    ...(h.handlePanelLink ? { "/api/v2/panel/link": h.handlePanelLink(deps) } : {}),
    ...(h.handlePanel ? { "/api/panel/*": h.handlePanel(deps) } : {}),
  };
  return {
    ...Object.fromEntries(Object.entries(api).map(([path, route]) => [path, observed(path, secured(route))])),
    ...(h.adminPages ? { "/admin": h.adminPages, "/admin/*": h.adminPages } : {}),
    ...(h.panelPages ? { "/panel": h.panelPages, "/panel/*": h.panelPages } : {}),
    ...(h.payLinks ? { "/pay": h.payLinks, "/pay/*": h.payLinks } : {}),
  };
};
