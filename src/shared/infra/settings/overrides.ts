import { settings } from "./settings";
import type { SettingKey } from "./settings.definitions";

/**
 * Some numbers a tenant may have of its own (since 7.0, TASK-16): a license's limits an admin set on its page. They live
 * in memory, filled at start and on every save, so code that only knows a tenant (a player's memories, a run's steps)
 * reads them without a query. The backend runs as one instance, so this copy is the only one.
 */
const byTenant = new Map<string, Partial<Record<SettingKey, number>>>();

export const tenantValues = {
  /** [values] become [tenant]'s own; none, or an empty set, gives it the common ones again. */
  set(tenant: string, values?: Partial<Record<SettingKey, number>> | null) {
    if (values && Object.keys(values).length) byTenant.set(tenant, { ...values });
    else byTenant.delete(tenant);
  },
  /** [tenant]'s own value of [key], if it has one. */
  own(tenant: string | undefined, key: SettingKey): number | undefined {
    return tenant ? byTenant.get(tenant)?.[key] : undefined;
  },
  /** [key] for [tenant]: its own value, else the setting's. */
  get(tenant: string | undefined, key: SettingKey): number {
    return this.own(tenant, key) ?? (settings.get(key) as unknown as number);
  },
  /** For tests. */
  clear() {
    byTenant.clear();
  },
};
