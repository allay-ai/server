import { serve } from "bun";
import { needsSetup } from "../entities/admin/lib/admin";
import { handleAdmin } from "../features/admin/admin.controller";
import { adminPages, panelPages } from "../features/admin/admin.pages";
import { handleAdminInit, panelUrl } from "../features/admin/init.controller";
import { handleServer } from "../features/servers/server.controller";
import { handleChatHistory } from "../features/chathistory/chathistory.controller";
import { handleAsk } from "../features/ask/ask.controller";
import { handleAskX } from "../features/askx/askx.controller";
import { handleChat, handleRun, handleRunEvents, handleToolResult } from "../features/chat/chat.controller";
import { handleLicense } from "../features/billing/license.controller";
import { handleLicenseStars } from "../features/billing/stars.controller";
import { handleHealth } from "../features/health/health.controller";
import { handleTelegram, startTelegram, watchTelegram } from "../features/telegram/telegram.controller";
import { finishHandovers, noticeEndings } from "../features/telegram/telegram.bot";
import { handlePolar } from "../features/billing/card/polar.controller";
import { handlePay } from "../features/billing/pay.controller";
import { handlePanel, handlePanelLink } from "../features/panel/panel.controller";
import { payLinks } from "../features/panel/panel.pay";
import {
  handleWorkState, handleConsent, handleDeaths, handleExport, handleExportDownload, handleMemories, handleMemory, handlePrivacy, handleSession, handleState, handleUser,
} from "../features/users/users.controller";
import { logger } from "../shared/logging/logger";
import { connect as mongoConnect, disconnect as mongoDisconnect } from "../infrastructure/database/mongodb.client";
import { settings } from "../shared/infra/settings/settings";
import { DATA_KEY_LABEL, useDataKey } from "../shared/infra/crypto/data";
import { mongoSettings } from "../shared/infra/settings/store";
import { prepareDatabase } from "../infrastructure/database/migrations";
import { PSEUDONYM_LABEL, pseudonymsWith } from "../infrastructure/privacy/pseudonyms";
import { mongoRuns } from "../infrastructure/runs/runs";
import { selfHosted } from "../entities/license/lib/billing";
import { TRIAL_ADDRESS_LABEL } from "../entities/license/lib/trial/trial";
import { productionDeps } from "./deps";
import { routes } from "./routes";
import { loadStartup, startupVault } from "./startup";
import { providerProblems } from "../features/billing/providers";
import { planOf } from "../entities/license/lib/plans";
import { loadLimits } from "../entities/license/lib/server-limits";
import { isOfferPlan } from "../features/billing/offers";
import { guardAborts } from "./aborts";
import mongoose from "mongoose";
import { startTelemetry } from "../infrastructure/telemetry/telemetry";
import { watchGauges, watchMongo, watchProcess } from "./gauges";

guardAborts();
logger.info("Allay Server is starting...");
loadStartup();
// Before anything else, so the first run and the first MongoDB command are counted.
const telemetry = startTelemetry({ version: process.env.APP_VERSION || "dev", selfHosted: selfHosted() });

await mongoConnect({ monitorCommands: telemetry.metrics });
if (telemetry.metrics) {
  watchMongo(mongoose.connection);
  watchProcess();
}
const vault = startupVault();
await settings.attach(mongoSettings, vault);
const pseudonyms = pseudonymsWith(await vault.derive(PSEUDONYM_LABEL));
// Players' memories, sessions, deaths, state, and traces are sealed with a key of their own, derived from the vault's.
useDataKey(await vault.derive(DATA_KEY_LABEL));
await prepareDatabase();
// Trials keep servers' addresses as HMACs under a key of their own.
const deps = productionDeps(pseudonyms, await vault.derive(TRIAL_ADDRESS_LABEL));
if (telemetry.metrics) watchGauges({ servers: deps.servers, licenses: deps.billing.enabled ? deps.billing.licenses : undefined });

// Days past RUN_DAYS keep how many played, not who; once at start and then daily.
const prune = () => mongoRuns.prune(new Date()).catch((error) => logger.warn(`Couldn't prune old statistics: ${String(error)}`));
void prune();
setInterval(prune, 86_400_000).unref();

if (deps.billing.enabled) {
  for (const problem of providerProblems()) logger.warn(problem);
  // Licenses' own limits (since 7.0, TASK-16) live in memory from here on; a save in the panel updates them.
  await loadLimits(deps.billing.licenses);
  // A plan someone's subscription renews must stay in allay.toml: a renewal for an unknown plan would go back as a refund.
  // Personal offers live in MongoDB and are never deleted while their license is, so only the file's plans can go.
  const lost = (await deps.billing.licenses.renewingPlans()).filter((id) => !isOfferPlan(id) && !planOf(id));
  if (lost.length) {
    logger.fatal(`Subscriptions renew plans allay.toml no longer has: ${lost.join(", ")}. Put them back with sale = false to stop selling them`);
    process.exit(1);
  }
}

if (selfHosted() && (settings.get("PLUGIN_TOKEN")?.trim().length ?? 0) < 24) {
  logger.warn("PLUGIN_TOKEN is not set (or shorter than 24 characters): this self-hosted backend answers no plugin until it is");
}

const server = serve({
  port: settings.startup("PORT"),
  // In a container the port must listen on every interface; compose publishes it on 127.0.0.1 only.
  hostname: settings.startup("HOST"),
  // Questions are 2000 characters, tool results a few dozen kilobytes; nothing needs Bun's 128 MB default.
  maxRequestBodySize: 2 * 1024 * 1024,
  routes: routes(deps, {
    handleAsk, handleAskX, handleChat, handleToolResult, handleRun, handleRunEvents, handleHealth, handleUser, handleSession, handleConsent, handleMemories, handleMemory, handlePrivacy, handleServer, handleChatHistory,
    handleDeaths, handleState, handleWorkState, handleExport, handleExportDownload,
    handleLicense, handleLicenseStars, handleTelegram, handlePolar, handlePay, handleAdminInit, handleAdmin, handlePanel, handlePanelLink, adminPages: adminPages(), panelPages: panelPages(), payLinks: payLinks(),
  }),
  error: (error: Error) => {
    logger.error("Server error:", error);
    return Response.json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } }, { status: 500 });
  },
});

logger.info(deps.billing.enabled ? "Billing is on: servers pay with a subscription or bring their own key" : "Billing is off (SELFHOSTED): everyone runs on this backend's key");
await startTelegram(deps.billing).catch((error) => logger.error(`The Telegram bot didn't start: ${String(error)}`));
watchTelegram(deps.billing);
// Hand-overs a payer didn't answer in HANDOVER_DAYS go through (TASK-10.11), and payers in Stars hear that a plan
// ends soon (TASK-10.9); hourly is close enough for days.
if (deps.billing.enabled) {
  const hourly = async () => {
    await finishHandovers(deps.billing).catch((error) => logger.warn(`Couldn't finish hand-overs: ${String(error)}`));
    await noticeEndings(deps.billing).catch((error) => logger.warn(`Couldn't tell payers their plans end: ${String(error)}`));
  };
  setInterval(hourly, 3_600_000).unref();
}

// A hosted backend has no /allay init: its first admin comes from a code only the operator sees, in this log.
if (deps.admin && !deps.admin.selfHosted && (await needsSetup(deps.admin))) {
  const { code } = deps.admin.setup.issue(null);
  logger.info(`No admin yet: open ${panelUrl(settings.get("PUBLIC_URL"))}/setup and enter the setup code ${code}`);
}

const shutdown = (signal: string) => async () => {
  logger.info(`Graceful shutdown: received ${signal}, closing connections...`);
  server.stop();
  await telemetry.shutdown();
  await mongoDisconnect();
  logger.info("All connections closed");
  process.exitCode = 0;
};

process.on("SIGINT", shutdown("SIGINT"));
process.on("SIGTERM", shutdown("SIGTERM"));
