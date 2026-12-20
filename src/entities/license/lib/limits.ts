import { settings } from "../../../shared/infra/settings/settings";

/** A cap per key: at most `max` takes in each fixed window of `ms`. */
export interface Window {
  ms: number;
  max: number;
}

export type Take = { ok: true; release: () => void } | { ok: false; retryAfter: number };

/**
 * Counts questions per server in memory, which is enough while the backend runs as one instance.
 * Fixed windows rather than sliding ones: a burst at a boundary gets at most twice the cap.
 */
export class Limiter {
  private readonly counts = new Map<string, Array<{ start: number; count: number }>>();
  private readonly running = new Map<string, number>();

  /** Fixed caps, or a function that reads them on every take so a settings change applies at once. */
  constructor(
    private readonly caps: Window[] | (() => { windows: Window[]; concurrent: number }),
    private readonly fixedConcurrent = Number.POSITIVE_INFINITY,
  ) {}

  take(key: string, now = Date.now()): Take {
    const { windows, concurrent } = typeof this.caps === "function" ? this.caps() : { windows: this.caps, concurrent: this.fixedConcurrent };
    if (this.counts.size > 10_000) this.prune(windows, now);
    const counters = (this.counts.get(key) ?? windows.map(() => ({ start: now, count: 0 }))).map((c, i) =>
      now - c.start >= (windows[i]?.ms ?? 0) ? { start: now, count: 0 } : c,
    );
    for (const [i, window] of windows.entries()) {
      if (counters[i].count >= window.max) {
        this.counts.set(key, counters);
        return { ok: false, retryAfter: Math.max(1, Math.ceil((counters[i].start + window.ms - now) / 1000)) };
      }
    }
    const running = this.running.get(key) ?? 0;
    // Busy now, not over a quota: the server can ask again in a few seconds.
    if (running >= concurrent) return { ok: false, retryAfter: 5 };
    for (const c of counters) c.count++;
    this.counts.set(key, counters);
    this.running.set(key, running + 1);
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        const left = (this.running.get(key) ?? 1) - 1;
        if (left > 0) this.running.set(key, left);
        else this.running.delete(key);
      },
    };
  }

  /** Forgets keys whose windows all ended and that run nothing: every client address would stay otherwise. */
  private prune(windows: Window[], now: number) {
    for (const [key, counters] of this.counts) {
      if (!this.running.has(key) && counters.every((c, i) => now - c.start >= (windows[i]?.ms ?? 0))) this.counts.delete(key);
    }
  }
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** BYOK on a backend with billing on: free, but no free proxy. */
export const byokLimiter = () =>
  new Limiter(() => ({
    windows: [
      { ms: MINUTE, max: settings.get("BYOK_PER_MINUTE") },
      { ms: DAY, max: settings.get("BYOK_PER_DAY") },
    ],
    concurrent: settings.get("BYOK_CONCURRENT"),
  }));
/** Every server with its own key together, under one key: free questions never take every slot from paying ones. */
export const byokTotalLimiter = () => new Limiter(() => ({ windows: [], concurrent: settings.get("BYOK_ACTIVE_RUNS") }));
/**
 * Subscriptions pay per dollar; these only keep one license from taking every slot at once. A network (BungeeCord,
 * Velocity) runs one license on several servers, so each server gets HOSTED_CONCURRENT and the license as a whole
 * HOSTED_CONCURRENT_LICENSE (since 7.0; 4 per license before).
 */
export const hostedLimiter = () => new Limiter(() => ({ windows: [], concurrent: settings.get("HOSTED_CONCURRENT") }));
export const hostedLicenseLimiter = () => new Limiter(() => ({ windows: [], concurrent: settings.get("HOSTED_CONCURRENT_LICENSE") }));
/** A license's writes to its players' data, servers, and export links, so no license fills the database alone. */
export const writesLimiter = () => new Limiter(() => ({ windows: [{ ms: MINUTE, max: settings.get("PLAYER_WRITES_PER_MINUTE") }], concurrent: Number.POSITIVE_INFINITY }));
/** Trial answers from every license together (since 7.0): a trial is charged after it runs, so this caps the overshoot. */
export const trialLimiter = () => new Limiter(() => ({ windows: [], concurrent: settings.get("TRIAL_CONCURRENT") }));
/** New licenses per client address (an IPv6 /64 counts as one), so nobody fills the database with them or farms trials. */
export const licenseLimiter = () =>
  new Limiter(() => ({ windows: [{ ms: 86_400_000, max: settings.get("LICENSES_PER_ADDRESS_DAY") }], concurrent: Number.POSITIVE_INFINITY }));
/** Moving a subscription by email and order number (since 7.0), per license and per address: no guessing at receipts. */
export const transferLimiter = () => new Limiter([{ ms: 3_600_000, max: 5 }]);
/**
 * The same, per payer's email in a day (since TASK-11): fresh licenses and addresses don't multiply the tries at one
 * payer's receipts, whose invoice numbers count up from 1.
 */
export const transferEmailLimiter = () => new Limiter([{ ms: 86_400_000, max: 10 }]);
/** Card checkouts and Stars invoice links per license (since 7.0), 20 an hour together: each one is a call to Polar or Telegram. */
export const checkoutLimiter = () => new Limiter([{ ms: 3_600_000, max: 20 }]);
/** Promo codes tried (since 7.0), per license, per address, and per Telegram account: codes aren't guessed one by one. */
export const promoLimiter = () => new Limiter([{ ms: 3_600_000, max: 20 }]);

/** Links into the server panel (since 7.0): each operator's /allay panel and the bot's /panel, 30 an hour per license. */
export const panelLinkLimiter = () => new Limiter([{ ms: 3_600_000, max: 30 }]);
/** Requests to a payer to hand a server over in the bot (since 7.0), 3 a day per license, so nobody floods the payer. */
export const handoverLimiter = () => new Limiter([{ ms: 86_400_000, max: 3 }]);
/** New licenses from everyone together, a ceiling for a flood from many addresses. */
export const licenseTotalLimiter = () => new Limiter([{ ms: 3_600_000, max: 500 }]);
