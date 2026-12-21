import { DEFINITIONS, type NumberSetting, type SettingKey } from "../../../shared/infra/settings/settings.definitions";
import { parseValue } from "../../../shared/infra/settings/settings";
import { tenantValues } from "../../../shared/infra/settings/overrides";
import type { LicenseRecord, LicenseStore } from "../../../infrastructure/billing/licenses";
import { licenseTenant } from "./caller";

/**
 * A server's limits an admin may set for one license (since 7.0, TASK-16), by group as the license's page shows them.
 * Each one's default is its setting (allay.toml, the environment, the panel); a license's own value counts for every
 * server of its network. The backend's own ceilings (MAX_ACTIVE_RUNS, BYOK_ACTIVE_RUNS, the trials' windows,
 * LICENSES_PER_ADDRESS_DAY) stay common: they guard allay.chat, not a server.
 */
export const SERVER_LIMITS = {
  questions: ["HOSTED_PER_MINUTE", "HOSTED_CONCURRENT", "HOSTED_CONCURRENT_LICENSE", "HOSTED_QUEUE", "HOSTED_QUEUE_SECONDS"],
  byok: ["BYOK_PER_MINUTE", "BYOK_PER_DAY", "BYOK_CONCURRENT"],
  players: ["PLAYER_WRITES_PER_MINUTE", "MEMORY_MAX", "DEATHS_MAX", "MAX_PLAYERS_PER_LICENSE", "MAX_SERVERS_PER_LICENSE", "CHAT_LINES_PER_MINUTE"],
  agent: ["MAX_AGENT_STEPS", "MAX_TASK_STEPS"],
  money: ["TOPUP_LIMIT_30_DAYS", "CHECKOUTS_PER_HOUR", "PROMOS_PER_HOUR", "TRANSFERS_PER_HOUR"],
  access: ["PANEL_LINKS_PER_HOUR", "HANDOVERS_PER_DAY"],
} as const satisfies Record<string, readonly SettingKey[]>;

export type LimitGroup = keyof typeof SERVER_LIMITS;
export type ServerLimit = (typeof SERVER_LIMITS)[LimitGroup][number];

export const LIMIT_KEYS: ServerLimit[] = Object.values(SERVER_LIMITS).flat();

export const isServerLimit = (key: string): key is ServerLimit => (LIMIT_KEYS as string[]).includes(key);

const definitionOf = (key: ServerLimit) => DEFINITIONS[key] as NumberSetting;

/** [license]'s value of [key]: its own, else the common one. */
export const limitOf = (license: Pick<LicenseRecord, "id">, key: ServerLimit) => tenantValues.get(licenseTenant(license.id), key);

/** What a license's page shows: each limit, its group, its own value or null, and the common one it falls back to. */
export const limitsView = (license: Pick<LicenseRecord, "id" | "limits">) =>
  (Object.entries(SERVER_LIMITS) as Array<[LimitGroup, readonly ServerLimit[]]>).flatMap(([group, keys]) =>
    keys.map((key) => {
      const definition = definitionOf(key);
      const own = license.limits?.[key];
      return {
        key,
        group,
        type: definition.type,
        min: definition.min,
        max: definition.max,
        description: definition.description,
        value: own ?? null,
        default: tenantValues.get(undefined, key),
      };
    }),
  );

export type LimitsCheck = { ok: true; limits: Record<string, number>; changes: Array<{ field: string; old: string; new: string }> } | { ok: false; errors: Record<string, string> };

/**
 * [values] laid over [license]'s own limits: a number sets one, null gives the common value back. Every value is checked
 * against its setting's bounds, and an unknown key is refused.
 */
export const mergeLimits = (license: Pick<LicenseRecord, "limits">, values: Record<string, unknown>): LimitsCheck => {
  const errors: Record<string, string> = {};
  const next: Record<string, number> = { ...(license.limits ?? {}) };
  const changes: Array<{ field: string; old: string; new: string }> = [];
  for (const [key, raw] of Object.entries(values)) {
    if (!isServerLimit(key)) {
      errors[key] = "not a server's limit";
      continue;
    }
    const parsed = parseValue(definitionOf(key), raw);
    if (!parsed.ok) {
      errors[key] = parsed.error;
      continue;
    }
    const before = next[key];
    const after = parsed.value as number | undefined;
    if (after === undefined) delete next[key];
    else next[key] = after;
    if (before !== after) changes.push({ field: key, old: before === undefined ? "default" : String(before), new: after === undefined ? "default" : String(after) });
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, limits: next, changes };
};

/** Puts [license]'s own limits where the code reads them; on a save and for every license that has some at start. */
export const applyLimits = (license: Pick<LicenseRecord, "id" | "limits">) => tenantValues.set(licenseTenant(license.id), license.limits);

/** At start: every license with limits of its own, from the store. */
export const loadLimits = async (licenses: Pick<LicenseStore, "withLimits">) => {
  for (const license of await licenses.withLimits()) applyLimits(license);
};
