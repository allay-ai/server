import { settings } from "../../../shared/infra/settings/settings";
import { tenantValues } from "../../../shared/infra/settings/overrides";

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

  /** Fixed caps, or a function that reads them for a key on every take, so a settings change or a license's own limit applies at once. */
  constructor(
    private readonly caps: Window[] | ((key: string) => { windows: Window[]; concurrent: number }),
    private readonly fixedConcurrent = Number.POSITIVE_INFINITY,
  ) {}

  take(key: string, now = Date.now()): Take {
    const { windows, concurrent } = typeof this.caps === "function" ? this.caps(key) : { windows: this.caps, concurrent: this.fixedConcurrent };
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
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** The tenant a limiter's key names: `license:<id>` or `self` at its start, before a server after a line break. */
const tenantOfKey = (key: string) => key.split("\n")[0];
/** A key that is a license's id alone. */
const ofLicense = (key: string) => `license:${key}`;
/** At most [max] takes in each [ms], nothing about how many at once. */
const every = (ms: number, max: number) => ({ windows: [{ ms, max }], concurrent: Number.POSITIVE_INFINITY });

/** BYOK on a backend with billing on: free, but no free proxy. Keyed by tenant, so a license's own limits apply. */
export const byokLimiter = () =>
  new Limiter((tenant) => ({
    windows: [
      { ms: MINUTE, max: tenantValues.get(tenant, "BYOK_PER_MINUTE") },
      { ms: DAY, max: tenantValues.get(tenant, "BYOK_PER_DAY") },
    ],
    concurrent: tenantValues.get(tenant, "BYOK_CONCURRENT"),
  }));
/** Every server with its own key together, under one key: free questions never take every slot from paying ones. */
export const byokTotalLimiter = () => new Limiter(() => ({ windows: [], concurrent: settings.get("BYOK_ACTIVE_RUNS") }));
/**
 * Questions a minute from one server on a license's money (since 7.0, TASK-16), keyed `<tenant>\n<server id>`: past it
 * a question is refused. How many run at once is the [Line]'s business, where the rest wait.
 */
export const hostedRateLimiter = () => new Limiter((key) => every(MINUTE, tenantValues.get(tenantOfKey(key), "HOSTED_PER_MINUTE")));
/** A license's writes to its players' data, servers, and export links, so no license fills the database alone. */
export const writesLimiter = () => new Limiter((tenant) => every(MINUTE, tenantValues.get(tenant, "PLAYER_WRITES_PER_MINUTE")));
/** Trial answers from every license together (since 7.0): a trial is charged after it runs, so this caps the overshoot. */
export const trialLimiter = () => new Limiter(() => ({ windows: [], concurrent: settings.get("TRIAL_CONCURRENT") }));
/** New licenses per client address (an IPv6 /64 counts as one), so nobody fills the database with them or farms trials. */
export const licenseLimiter = () => new Limiter(() => every(DAY, settings.get("LICENSES_PER_ADDRESS_DAY")));
/**
 * Moving a subscription by email and order number (since 7.0), keyed `license:<id>` or `address:<…>`: no guessing at
 * receipts. A license's own limit counts for its key only.
 */
export const transferLimiter = () => new Limiter((key) => every(HOUR, tenantValues.get(key, "TRANSFERS_PER_HOUR")));
/**
 * The same, per payer's email in a day (since TASK-11): fresh licenses and addresses don't multiply the tries at one
 * payer's receipts, whose invoice numbers count up from 1.
 */
export const transferEmailLimiter = () => new Limiter([{ ms: DAY, max: 10 }]);
/** Card checkouts and Stars invoice links per license id (since 7.0), together: each one is a call to Polar or Telegram. */
export const checkoutLimiter = () => new Limiter((id) => every(HOUR, tenantValues.get(ofLicense(id), "CHECKOUTS_PER_HOUR")));
/** Promo codes tried (since 7.0), keyed `license:<id>`, an address, or a Telegram account: codes aren't guessed one by one. */
export const promoLimiter = () => new Limiter((key) => every(HOUR, tenantValues.get(key, "PROMOS_PER_HOUR")));

/** Links into the server panel (since 7.0) per license id: each operator's /allay panel and the bot's /panel. */
export const panelLinkLimiter = () => new Limiter((id) => every(HOUR, tenantValues.get(ofLicense(id), "PANEL_LINKS_PER_HOUR")));
/** Requests to a payer to hand a server over in the bot (since 7.0) per license id, so nobody floods the payer. */
export const handoverLimiter = () => new Limiter((id) => every(DAY, tenantValues.get(ofLicense(id), "HANDOVERS_PER_DAY")));
/** New licenses from everyone together, a ceiling for a flood from many addresses. */
export const licenseTotalLimiter = () => new Limiter([{ ms: HOUR, max: 500 }]);

/** Places of one license's line: per server and in all, how many may wait per server, and for how long. */
export interface Places {
  server: number;
  license: number;
  queue: number;
  seconds: number;
}

/** A place in work, or why a question got none: the line was full, it waited too long, or it was cancelled. */
export type Entered = { ok: true; release: () => void } | { ok: false; reason: "full" | "timeout" | "cancelled" };

interface Waiter {
  server: string;
  settle: (entered: Entered) => void;
}

interface Queue {
  running: number;
  servers: Map<string, number>;
  waiting: Waiter[];
}

/**
 * Questions in work per server and per license on a license's money (since 7.0, TASK-16). A question that finds its
 * server's or its license's places taken waits its turn instead of being refused: first come, first in, though a
 * question of a server with a free place goes past one whose server has none. A line of one server holds at most
 * `queue` questions, and each waits at most `seconds`. It lives in memory, as the backend runs as one instance; a
 * restart drops it, and the plugins ask again.
 */
export class Line {
  private readonly queues = new Map<string, Queue>();

  /** [places] reads a license's places on every move, so a settings change or a license's own limit applies at once. */
  constructor(private readonly places: (license: string) => Places) {}

  /**
   * A place for a question of [server] on [license]: at once when there's one, else a wait. [waiting] hears the
   * question's place in its server's line, counting from 1, as soon as it starts to wait; [signal] takes it out.
   */
  enter(license: string, server: string, signal?: AbortSignal, waiting?: (position: number) => void): Promise<Entered> {
    if (signal?.aborted) return Promise.resolve({ ok: false, reason: "cancelled" });
    const queue: Queue = this.queues.get(license) ?? { running: 0, servers: new Map(), waiting: [] };
    this.queues.set(license, queue);
    const places = this.places(license);
    return new Promise<Entered>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => leave("cancelled");
      const waiter: Waiter = {
        server,
        settle: (entered) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(entered);
        },
      };
      const leave = (reason: "timeout" | "cancelled") => {
        const at = queue.waiting.indexOf(waiter);
        if (at < 0) return;
        queue.waiting.splice(at, 1);
        this.tidy(license, queue);
        waiter.settle({ ok: false, reason });
      };
      queue.waiting.push(waiter);
      this.pump(license, queue);
      const at = queue.waiting.indexOf(waiter);
      if (at < 0) return;
      const ahead = queue.waiting.filter((w) => w.server === server).length;
      if (ahead > places.queue) {
        queue.waiting.splice(at, 1);
        this.tidy(license, queue);
        waiter.settle({ ok: false, reason: "full" });
        return;
      }
      timer = setTimeout(() => leave("timeout"), places.seconds * 1000);
      signal?.addEventListener("abort", onAbort, { once: true });
      waiting?.(ahead);
    });
  }

  /** How many questions of [license] are in work and waiting now, for tests and the panel. */
  load(license: string) {
    const queue = this.queues.get(license);
    return { running: queue?.running ?? 0, waiting: queue?.waiting.length ?? 0 };
  }

  /** Lets in whoever waits and now fits: the first in line of each server with a free place, while the license has one. */
  private pump(license: string, queue: Queue) {
    const places = this.places(license);
    for (let i = 0; i < queue.waiting.length && queue.running < places.license; ) {
      const waiter = queue.waiting[i];
      if ((queue.servers.get(waiter.server) ?? 0) >= places.server) {
        i++;
        continue;
      }
      queue.waiting.splice(i, 1);
      queue.running++;
      queue.servers.set(waiter.server, (queue.servers.get(waiter.server) ?? 0) + 1);
      let released = false;
      waiter.settle({
        ok: true,
        release: () => {
          if (released) return;
          released = true;
          queue.running--;
          const left = (queue.servers.get(waiter.server) ?? 1) - 1;
          if (left > 0) queue.servers.set(waiter.server, left);
          else queue.servers.delete(waiter.server);
          this.pump(license, queue);
          this.tidy(license, queue);
        },
      });
    }
  }

  /** Forgets a license with nothing in work and nobody waiting. */
  private tidy(license: string, queue: Queue) {
    if (queue.running === 0 && queue.waiting.length === 0 && this.queues.get(license) === queue) this.queues.delete(license);
  }
}

/** The places of a license's line, from its own limits or the common ones. */
export const hostedLine = () =>
  new Line((license) => ({
    server: tenantValues.get(license, "HOSTED_CONCURRENT"),
    license: tenantValues.get(license, "HOSTED_CONCURRENT_LICENSE"),
    queue: tenantValues.get(license, "HOSTED_QUEUE"),
    seconds: tenantValues.get(license, "HOSTED_QUEUE_SECONDS"),
  }));
