import { ConfigError, deprecations, loadConfig } from "../features/settings/config";
import { settings } from "../features/settings/settings";
import { DEPRECATED } from "../features/settings/settings.definitions";
import { productionVault } from "../infrastructure/settings/secrets";
import { configureLog, logger } from "../shared/logging/logger";

/**
 * The first thing every command does (since 6.37): reads allay.toml and its profile into the settings and sets up the
 * log. A file that doesn't hold stops the process here, before anything connects, with the key at fault and never a value.
 */
export const loadStartup = (env: Record<string, string | undefined> = process.env) => {
  let warnings: string[] = [];
  try {
    const config = loadConfig(env);
    settings.useConfig(config);
    warnings = config.warnings;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    logger.fatal(`The settings don't hold: ${error.message}`);
    process.exit(1);
  }
  configureLog(settings.startup("LOG_LEVEL"), settings.startup("LOG_FORMAT"));
  const { origin, profile } = settings.origin;
  if (origin) logger.info(`Settings from ${origin}${profile ? `, profile ${profile}` : ""}`);
  for (const warning of [...warnings, ...deprecations(env, DEPRECATED)]) logger.warn(warning);
};

/** The vault for stored secrets and players' data: SECRETS_KEY (secrets.key), or the key file. */
export const startupVault = () => productionVault({ key: settings.startup("SECRETS_KEY"), file: settings.startup("SECRETS_KEY_FILE") });
