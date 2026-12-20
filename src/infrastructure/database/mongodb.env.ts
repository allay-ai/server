import { settings } from "../../shared/infra/settings/settings";
import { fail } from "../../shared/lib/error";

/**
 * Where MongoDB lives: MONGODB_URI (database.uri), with MONGODB_PASSWORD (database.password) put in when the address
 * names a user without one, so allay.toml can hold the address and the password stay in the environment (since 7.0).
 */
export const mongoUri = () => {
  const uri = settings.startup("MONGODB_URI") || fail("MONGODB_URI (database.uri) is not set")();
  const password = settings.startup("MONGODB_PASSWORD");
  if (!password) return uri;
  const url = new URL(uri);
  if (url.password) return uri;
  if (!url.username) fail("MONGODB_PASSWORD is set, but MONGODB_URI names no user")();
  url.password = encodeURIComponent(password);
  return url.toString();
};

export const mongoDatabase = () => settings.startup("MONGODB_DATABASE") || fail("MONGODB_DATABASE (database.name) is not set")();
