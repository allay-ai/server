import { settings } from "../../shared/infra/settings/settings";

/**
 * The ways of paying (since 7.0), each with its settings under `[payments.<id>]` in allay.toml and its part of a plan
 * under `[plans.<plan>.<id>]` (PLAN_PARTS). A plan is sold by the providers whose part it has. A new provider is a
 * module for its API, its PLAN_PARTS entry, and a line here; nothing else learns of it.
 */
export interface Provider {
  id: string;
  /** Whether its keys are set, so it could sell at all. */
  configured(): boolean;
}

export const PROVIDERS: Provider[] = [
  { id: "stars", configured: () => !!settings.get("TELEGRAM_BOT_TOKEN") },
  { id: "polar", configured: () => !!settings.get("POLAR_ACCESS_TOKEN") },
];

export type ProviderId = "stars" | "polar";

/** PAYMENT_PROVIDERS as a list; undefined when it's empty, which means every provider with its keys, as before 7.0. */
export const chosenProviders = (): string[] | undefined => {
  const raw = settings.get("PAYMENT_PROVIDERS")?.trim();
  if (!raw) return undefined;
  if (raw === "none") return [];
  return raw.split(",").map((id) => id.trim()).filter(Boolean);
};

/**
 * Whether PAYMENT_PROVIDERS lets [id] sell plans (nothing chosen lets every one); the caller checks it's set up, by its
 * bot or its API. Leaving one out stops new sales only: subscriptions it renews already, refunds, and its webhook go on.
 */
export const sells = (id: ProviderId) => chosenProviders()?.includes(id) ?? true;

/** What's wrong with PAYMENT_PROVIDERS for the log at start: unknown ids, and chosen ones without their keys. */
export const providerProblems = (): string[] => {
  const chosen = chosenProviders() ?? [];
  return chosen.flatMap((id) => {
    const provider = PROVIDERS.find((p) => p.id === id);
    if (!provider) return [`PAYMENT_PROVIDERS names ${id}, which isn't a way of paying (${PROVIDERS.map((p) => p.id).join(", ")})`];
    return provider.configured() ? [] : [`PAYMENT_PROVIDERS names ${id}, but its keys aren't set, so it sells nothing`];
  });
};
