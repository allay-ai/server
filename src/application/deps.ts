import { lookup } from "node:dns/promises";
import type { AllayDeps } from "../agent/allay";
import { newLimits, selfHosted } from "../entities/license/lib/billing";
import { bridge } from "../agent/chat.bridge";
import { LiveRuns } from "../agent/chat.live";
import { githubCatalog } from "../infrastructure/schematics/catalog";
import { mongoLicenses } from "../infrastructure/billing/licenses";
import { mongoPrints } from "../infrastructure/billing/prints";
import { mongoWebhooks } from "../infrastructure/billing/webhooks";
import { mongoCommerce } from "../infrastructure/billing/commerce";
import { polarFromSettings } from "../infrastructure/polar/polar.client";
import { polarMethod } from "../features/billing/card/polar.method";
import { trialsWith } from "../entities/license/lib/trial/trial";
import { mongoDatabase, mongoUri } from "../infrastructure/database/mongodb.env";
import { mongoHistory } from "../infrastructure/history/history";
import { tracing } from "../infrastructure/observability/tracing";
import { mongoMemories } from "../infrastructure/memory/memory";
import { mongoDeaths } from "../infrastructure/playerdata/deaths";
import { mongoStates } from "../infrastructure/playerdata/state";
import { mongoWorkStates } from "../infrastructure/playerdata/workstate";
import { mongoChatHistory } from "../infrastructure/chathistory/chathistory";
import { mongoExports } from "../infrastructure/playerdata/exports";
import { mongoConsents } from "../infrastructure/privacy/consents";
import { mongoBans } from "../infrastructure/privacy/bans";
import { mongoPlayers } from "../infrastructure/privacy/players";
import { mongoServers } from "../infrastructure/servers/servers";
import { openrouterModels } from "../infrastructure/providers/openrouter/openrouter.client";
import { settings } from "../shared/infra/settings/settings";
import { LoginLimiter, SetupCodes, envAdminOf } from "../entities/admin/lib/admin";
import { mongoAccounts } from "../infrastructure/admin/accounts";
import { mongoAudit } from "../infrastructure/admin/audit";
import { mongoSessions } from "../infrastructure/admin/sessions";
import { mongoPanelLinks } from "../infrastructure/admin/panel-links";
import { mongoRuns } from "../infrastructure/runs/runs";
import { mongoTraces } from "../infrastructure/observability/traces";
import type { Pseudonyms } from "../infrastructure/privacy/pseudonyms";

const admins = () =>
  (settings.get("TELEGRAM_ADMIN_IDS") ?? "")
    .split(",")
    .map((id) => Number(id.trim()))
    .filter((id) => Number.isInteger(id) && id > 0);

/**
 * The real services; tests build their own with a mock model, in-memory stores, and a fake network.
 * Built once the stored settings are loaded, since tracing reads them at start.
 */
export const productionDeps = (pseudonyms: Pseudonyms, trialKey: Buffer): AllayDeps => {
  const mastra = tracing(mongoUri(), mongoDatabase());
  return {
    models: openrouterModels,
    history: mongoHistory(),
    memories: mongoMemories,
    deaths: mongoDeaths,
    states: mongoStates,
    workstates: mongoWorkStates,
    chats: mongoChatHistory(pseudonyms),
    exports: mongoExports(),
    consents: mongoConsents,
    bans: mongoBans,
    bridge,
    live: new LiveRuns(),
    schematics: githubCatalog(),
    runs: mongoRuns,
    pseudonyms,
    players: mongoPlayers,
    servers: mongoServers,
    traces: mastra ? mongoTraces : undefined,
    get perplexity() {
      const apiKey = settings.get("PERPLEXITY_API_KEY");
      return apiKey ? { apiKey } : undefined;
    },
    mastra,
    billing: {
      enabled: !selfHosted(),
      licenses: mongoLicenses,
      net: {
        // No redirects: a public provider must not bounce the backend's checks to a private address.
        fetch: (url, init) => fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) }),
        resolve: async (host) => (await lookup(host, { all: true })).map((a) => a.address),
      },
      bot: {
        get admins() {
          return admins();
        },
      },
      limits: newLimits(),
      trials: trialsWith(trialKey, mongoPrints),
      // Read on each use, so a token saved in the panel sells by card from the next request (since 7.0).
      get polar() {
        return polarFromSettings(this.net.fetch);
      },
      get card() {
        const api = this.polar;
        return api ? polarMethod(api) : undefined;
      },
      webhooks: mongoWebhooks,
      commerce: mongoCommerce,
      panel: mongoPanelLinks,
      now: () => new Date(),
    },
    admin: {
      accounts: mongoAccounts,
      sessions: mongoSessions(),
      audit: mongoAudit,
      settings,
      setup: new SetupCodes(),
      recovery: new SetupCodes(),
      envAdmin: envAdminOf({
        ADMIN_USERNAME: settings.startup("ADMIN_USERNAME"),
        ADMIN_PASSWORD: settings.startup("ADMIN_PASSWORD"),
        ADMIN_PASSWORD_HASH: settings.startup("ADMIN_PASSWORD_HASH"),
      }),
      selfHosted: selfHosted(),
      limiter: new LoginLimiter(),
      panelLimiter: new LoginLimiter(),
      traces: mastra ? mongoTraces : undefined,
      now: () => new Date(),
    },
  };
};
