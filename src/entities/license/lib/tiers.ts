import type { GrantRecord } from "../../../infrastructure/billing/licenses";
import { settings } from "../../../shared/infra/settings/settings";
import { DEFAULT_TIER, leftIn, usable } from "./plans";

/**
 * Tiers (since 7.0, decision-9): which models a plan buys. Basic runs on the backend's own models (OPENROUTER_API_MODEL,
 * SEARCH_MODEL, OPENROUTER_REASONING_EFFORT), Advanced on a stronger one (TIER_ADVANCED_*), and allay.toml may declare
 * more under `[tiers.<id>]`. A plan names its tier, a budget window keeps it, and a question goes to the best tier
 * that still has money; trials, budgets an admin gives, and everything bought before 7.0 are the default tier's.
 */

export const BUILT_IN_TIERS = ["basic", "advanced"] as const;
export { DEFAULT_TIER };

export type Reasoning = "unset" | "low" | "medium" | "high";

export interface Tier {
  id: string;
  /** Higher is better: a question goes to the highest-ranked tier with money left. */
  rank: number;
  /** The tier's models; what's absent is the backend's own. */
  model?: string;
  searchModel?: string;
  /** `unset` sends no reasoning at all; absent takes OPENROUTER_REASONING_EFFORT. */
  reasoning?: Reasoning;
  /** Its names by language, `en` at least. */
  names: Record<string, string>;
  custom: boolean;
}

/** What a run on a tier needs: the models, without the names. */
export type TierModels = Pick<Tier, "id" | "model" | "searchModel" | "reasoning">;

type Tree = Record<string, unknown>;
const table = (value: unknown): Tree => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Tree) : {});
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const REASONING = ["unset", "low", "medium", "high"];
const reasoningOf = (value: unknown) => (typeof value === "string" && REASONING.includes(value) ? (value as Reasoning) : undefined);
const names = (raw: Tree, stock: string) => ({ en: stock, ...(table(raw.name) as Record<string, string>) });

/** Every tier the backend knows, the best last. The config's check at start has made sure of the shapes. */
export const tiers = (): Tier[] => {
  const section = settings.section("tiers");
  const advancedReasoning = settings.get("TIER_ADVANCED_REASONING");
  const own = Object.entries(section)
    .filter(([id]) => !(BUILT_IN_TIERS as readonly string[]).includes(id))
    .map(([id, value]): Tier => {
      const raw = table(value);
      return {
        id,
        rank: typeof raw.rank === "number" ? raw.rank : Number(raw.rank),
        model: text(raw.model),
        searchModel: text(raw.search_model),
        reasoning: reasoningOf(raw.reasoning),
        names: names(raw, id),
        custom: true,
      };
    });
  return [
    { id: "basic", rank: 0, names: names(table(section.basic), "Basic"), custom: false },
    {
      id: "advanced",
      rank: 10,
      model: settings.get("TIER_ADVANCED_MODEL"),
      searchModel: settings.get("TIER_ADVANCED_SEARCH_MODEL") || undefined,
      reasoning: advancedReasoning === "inherit" ? undefined : reasoningOf(advancedReasoning),
      names: names(table(section.advanced), "Advanced"),
      custom: false,
    },
    ...own,
  ].sort((a, b) => a.rank - b.rank);
};

/** A tier by id; one nobody declares any more (taken out of allay.toml) runs as the default. */
export const tierOf = (id: string | undefined): Tier => {
  const all = tiers();
  return all.find((tier) => tier.id === (id ?? DEFAULT_TIER)) ?? all.find((tier) => tier.id === DEFAULT_TIER)!;
};

export const isTier = (id: string) => tiers().some((tier) => tier.id === id);

/** A tier's name in [language]: its own, else English. */
export const tierName = (tier: Pick<Tier, "id" | "names">, language: string) => tier.names[language] ?? tier.names.en ?? tier.id;

/** The tier a budget window buys: none is the default's. */
export const tierOfGrant = (grant: Pick<GrantRecord, "tier">) => grant.tier ?? DEFAULT_TIER;

/**
 * The tier a question runs on now: the best one among the open windows that still have money, or the default when
 * none has (the caller has refused such a question already).
 */
export const runningTier = (grants: GrantRecord[], now: Date): Tier => {
  const all = tiers();
  const rank = (id: string) => all.find((tier) => tier.id === id)?.rank ?? 0;
  const funded = usable(grants, now).filter((g) => leftIn(g, now) > 0).map(tierOfGrant);
  const best = funded.sort((a, b) => rank(b) - rank(a))[0];
  return tierOf(best);
};

export const modelsOf = (tier: Tier): TierModels => ({
  id: tier.id,
  ...(tier.model ? { model: tier.model } : {}),
  ...(tier.searchModel ? { searchModel: tier.searchModel } : {}),
  ...(tier.reasoning ? { reasoning: tier.reasoning } : {}),
});
