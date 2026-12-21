import { z } from "zod";
import { type GrantRecord, type LicenseRecord, type PaymentRecord, windowsOf } from "../../infrastructure/billing/licenses";
import { type Billing, licenseName, quotaFor, serverName } from "../../entities/license/lib/billing";
import { INFINITY_DAYS, LICENSE_KINDS, infinityBudget, kindOf, periodOf, quotaOf } from "../../entities/license/lib/plans";
import { LicenseRefundFailure, MethodUnavailable, methodFor, refundLicense, refundPayment, stopRenewal } from "../billing/payments";
import { methodOf } from "../../entities/license/lib/methods";
import { allows, record } from "../../entities/admin/lib/admin";
import { type Context, type Route, body, error } from "./admin.http";
import { serversView } from "./insight.routes";
import { grantTrial, trialPressure } from "../../entities/license/lib/trial/trial";
import type { KnownServer } from "../../infrastructure/servers/servers";
import { DEFAULT_TIER, isTier, tiers } from "../../entities/license/lib/tiers";
import { applyLimits, limitsView, mergeLimits } from "../../entities/license/lib/server-limits";

const limitsSchema = z.object({ values: z.record(z.string().max(64), z.number().nullable()) });

const DAY = 86_400_000;

/** A self-hosted backend has no billing, so these pages and their API don't exist there. */
const hosted = (handle: (ctx: Context) => Promise<Response>) => async (ctx: Context) =>
  ctx.deps.billing.enabled ? handle(ctx) : error(404, "BILLING_OFF", "Billing is off on this self-hosted backend");

const iso = (date?: Date | null) => (date ? date.toISOString() : null);

const usd = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

/** A license as the owner's panel shows it: in dollars, unlike what operators see. */
/** Telegram ids are personal data: admins and owners see them, viewers don't need them. */
const seesPayers = (ctx: Context) => !!ctx.me && allows(ctx.me.role, "admin");

/** The license's server as the panel heads it: the newest one with a name, else the newest one. Never its MOTD. */
const headOf = (license: LicenseRecord, known: KnownServer[]) => {
  const own = known.filter((s) => s.tenant === `license:${license.id}`);
  const server = own.find((s) => s.name) ?? own[0];
  return server ? { name: server.name ?? null, address: server.address ?? null } : null;
};

const licenseView = async (billing: Billing, license: LicenseRecord, grants?: GrantRecord[], payers = true, known: KnownServer[] = []) => {
  const now = billing.now();
  const windows = grants ?? (await windowsOf(billing.licenses, license));
  const quota = quotaOf(windows, now);
  const open = windows.filter((g) => g.starts <= now && now < g.ends);
  // A license that never paid may still run on a budget an admin gave; the newest such grant stands in for a payment.
  const granted = windows.filter((g) => !g.payment && !g.trial).sort((a, b) => b.starts.getTime() - a.starts.getTime())[0];
  // Infinity granted before the plan was recorded (6.8 and older) is still Infinity: a hand-given budget of its size.
  const infinity = open.some((g) => !g.payment && g.budget >= infinityBudget());
  // What the open windows have spent a day on average since the oldest began, at least a day, for the panel's estimate.
  const since = Math.min(...open.map((g) => g.starts.getTime()));
  const spent = open.reduce((sum, g) => sum + g.spent, 0);
  return {
    id: license.id,
    name: licenseName(license, known),
    // The name an owner can edit; the panel shows the server's own name over it.
    own_name: license.name ?? null,
    server: headOf(license, known),
    created_at: iso(license.created_at),
    kind: kindOf(license),
    // A Solo license's player stays a pseudonym on the license; the panel says only whether and since when one has it.
    bound_at: kindOf(license) === "solo" ? iso(license.player_bound_at ?? (license.player ? license.created_at : null)) : null,
    released_at: iso(license.released_at),
    plan: license.plan ?? (infinity ? "infinity" : null),
    status: license.revoked_at ? "revoked" : license.blocked_at ? "blocked" : quota.active ? (open.every((g) => g.trial) ? "trial" : "active") : license.last_payment_at ? "expired" : "unpaid",
    // Since 7.0: the trial it runs or ran on, and whether that's another license's, a server it was recognised as.
    trial: license.trial_grant ? { shared: !windows.some((g) => g.id === license.trial_grant && g.license === license.id) } : null,
    paid_until: iso(quota.paidUntil),
    renews: license.renews && quota.active,
    budget: usd(open.reduce((sum, g) => sum + g.budget, 0)),
    spent: usd(open.reduce((sum, g) => sum + g.spent, 0)),
    used_percent: quota.usedPercent,
    // What may be spent now: a year's pool also stops at its 30 days' cap (since 7.0).
    remaining: usd(quota.remaining),
    daily_spend: spent > 0 ? usd(spent / Math.max(1, (now.getTime() - since) / DAY)) : null,
    resets_at: iso(quota.resetsAt),
    telegram_user_id: payers ? (license.telegram_user_id ?? null) : null,
    // Since 7.0: who pays by card, as Polar sent it; admins only, like Telegram ids.
    payer_email: payers ? (license.payer_email ?? null) : null,
    language: license.language ?? null,
    last_payment_at: iso(license.last_payment_at),
    granted_at: iso(granted?.starts),
    stopped_at: iso(license.stopped_at),
    blocked_at: iso(license.blocked_at),
    revoked_at: iso(license.revoked_at),
    // Since 7.0: where its subscription went when license.key was lost, by a card receipt or in the bot.
    moved_to: license.moved_to ?? null,
    moved_at: iso(license.moved_at),
    // Since 7.0 (TASK-11.2): a subscription a switch replaced that its provider didn't end; its renewals go back.
    unended_subscription: license.unended_subscription ? orderIdFor(license.unended_subscription, payers) : null,
  };
};

/**
 * A card payment's id is Polar's order id, which with the payer's email moves the subscription (card/transfer.ts):
 * viewers see its start only (TASK-11). A Stars charge id moves nothing.
 */
const orderIdFor = (id: string, payers: boolean, card = true) => (payers || !card ? id : `${id.slice(0, 8)}…`);

const paymentView = (payment: PaymentRecord, payers = true) => ({
  charge_id: orderIdFor(payment.charge_id, payers, methodOf(payment) === "card"),
  license: payment.license,
  plan: payment.plan,
  stars: payment.stars,
  // Since 7.0: `card` with its amount in cents and currency, or `stars`.
  method: methodOf(payment),
  amount: payment.amount ?? null,
  currency: payment.currency ?? null,
  telegram_user_id: payers ? payment.telegram_user_id : null,
  at: payment.at.toISOString(),
  recurring: payment.recurring,
  // Since 7.0: a subscription moved to another product, which paid a difference and opened no window.
  change: !!payment.change,
  refunded_at: iso(payment.refunded_at),
});

const RANGES = { "30d": 30, "90d": 90, "1y": 365 } as const;

/**
 * A euro in dollars for the revenue estimates, as the plans' prices were worked out (`.claude/rules/billing.md`). Card amounts
 * are what payers paid, VAT and Polar's fees inside, so the estimate is gross, unlike a Star's STAR_USD.
 */
export const EUR_USD = 1.15;

/** What one currency in minor units is worth in dollars, or null for a currency the estimates don't know. */
const centsInUsd = (cents: number, currency: string) => {
  const code = currency.toUpperCase();
  return code === "EUR" ? (cents / 100) * EUR_USD : code === "USD" ? cents / 100 : null;
};

/** Card payments by currency, in minor units: what was paid, what went back, and the rest. */
type CardSum = { currency: string; paid: number; refunded: number; net: number };

const cardSums = (payments: PaymentRecord[]): CardSum[] => {
  const sums = new Map<string, CardSum>();
  for (const payment of payments) {
    if (methodOf(payment) !== "card" || payment.amount === undefined || !payment.currency) continue;
    const currency = payment.currency.toUpperCase();
    const sum = sums.get(currency) ?? { currency, paid: 0, refunded: 0, net: 0 };
    sum.paid += payment.amount;
    if (payment.refunded_at) sum.refunded += payment.amount;
    sum.net = sum.paid - sum.refunded;
    sums.set(currency, sum);
  }
  return [...sums.values()].sort((a, b) => a.currency.localeCompare(b.currency));
};

const cardUsd = (sums: CardSum[]) => usd(sums.reduce((total, s) => total + (centsInUsd(s.net, s.currency) ?? 0), 0));

/** Unrefunded card money by currency, for the refund and delete answers and the audit log: [{ currency, amount }]. */
const cardOwed = (payments: PaymentRecord[]) => cardSums(payments.filter((p) => !p.refunded_at)).map((s) => ({ currency: s.currency, amount: s.paid }));

/** “7.00 EUR, 25.00 EUR” for the audit log, which keeps plain text. */
const cardText = (owed: Array<{ currency: string; amount: number }>) => owed.map((o) => `${(o.amount / 100).toFixed(2)} ${o.currency}`).join(", ");

/** Payments over a range, by week or month, with what the licenses' runs cost us. */
const revenue = async (ctx: Context, range: keyof typeof RANGES, by: "week" | "month") => {
  const { billing } = ctx.deps;
  const now = billing.now();
  const from = new Date(now.getTime() - RANGES[range] * DAY);
  const payments = await billing.licenses.payments({ from, limit: 100_000 });
  const starUsd = ctx.admin.settings.get("STAR_USD");
  const keyOf = (at: Date) => {
    if (by === "month") return at.toISOString().slice(0, 7);
    // Weeks start on Monday, in UTC.
    const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    return day.toISOString().slice(0, 10);
  };
  const periods = new Map<string, { period: string; stars: number; refunded: number; payments: number; renewals: number; refunds: number; list: PaymentRecord[] }>();
  const seen = new Set<string>();
  // Oldest first, so a license's first payment in the range counts as new.
  for (const payment of [...payments].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const key = keyOf(payment.at);
    const period = periods.get(key) ?? { period: key, stars: 0, refunded: 0, payments: 0, renewals: 0, refunds: 0, list: [] };
    period.payments++;
    period.list.push(payment);
    period.stars += payment.stars;
    // A change of product pays a difference within the period, never a new one.
    if (payment.recurring && !payment.change && seen.has(payment.license)) period.renewals++;
    if (payment.refunded_at) {
      period.refunds++;
      period.refunded += payment.stars;
    }
    seen.add(payment.license);
    periods.set(key, period);
  }
  // Since 7.0 `usd` counts card payments too; `stars_usd` and `card_usd` split it, and `card` holds the amounts by currency.
  const series = [...periods.values()]
    .sort((a, b) => a.period.localeCompare(b.period))
    .map(({ list, ...p }) => {
      const card = cardSums(list);
      const starsUsd = usd((p.stars - p.refunded) * starUsd);
      return { ...p, card, stars_usd: starsUsd, card_usd: cardUsd(card), usd: usd(starsUsd + cardUsd(card)) };
    });
  const stars = payments.reduce((sum, p) => sum + p.stars, 0);
  const refunded = payments.filter((p) => p.refunded_at).reduce((sum, p) => sum + p.stars, 0);
  const card = cardSums(payments);
  const starsUsd = usd((stars - refunded) * starUsd);
  const servers = ctx.deps.runs ? await ctx.deps.runs.servers({ limit: 100_000 }) : [];
  return {
    range,
    by,
    star_usd: starUsd,
    eur_usd: EUR_USD,
    series,
    totals: {
      payments: payments.length,
      stars,
      refunded,
      net_stars: stars - refunded,
      card,
      stars_usd: starsUsd,
      card_usd: cardUsd(card),
      usd: usd(starsUsd + cardUsd(card)),
      renewals: series.reduce((sum, p) => sum + p.renewals, 0),
      refunds: series.reduce((sum, p) => sum + p.refunds, 0),
      cancellations: await billing.licenses.stoppedSince(from),
      // What runs on licenses have cost since they started; the panel compares it with revenue.
      license_cost: usd(servers.filter((s) => s.payer === "license").reduce((sum, s) => sum + s.cost, 0)),
    },
  };
};

const licenseOr404 = async (ctx: Context) => {
  const license = await ctx.deps.billing.licenses.get(ctx.params.id);
  return license ?? null;
};

/** A revoked license is history: nothing changes it any more. */
const revoked = () => error(409, "REVOKED", "This license is revoked");

// Infinity takes no numbers: its budget is PLAN_INFINITY_BUDGET for INFINITY_DAYS.
/** A date as people read it in the audit log: “23 October 2027”, in UTC like the budget's windows. */
const day = (at: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(at);

// What every license holder, or the listed ones, gets through the bot: a breach notice (GDPR art. 33(2)) or news.
const notifySchema = z.object({ text: z.string().trim().min(1).max(3_000), licenses: z.array(z.string().min(1).max(64)).max(1_000).optional() });

/** Telegram takes about 30 messages a second from a bot; this stays well under it. */
export const NOTIFY_GAP_MS = 50;

/** How long Telegram asks to wait after a 429, from its description (“retry after 5”); a second when it doesn't say. */
const retryAfter = (failure: unknown) => Number(/retry after (\d+)/i.exec(String(failure))?.[1] ?? 1) * 1_000;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Since 7.0 a hand-given budget may run on a tier above Basic.
const grantSchema = z.union([
  z.object({ plan: z.literal("infinity"), tier: z.string().max(32).optional() }),
  z.object({ usd: z.number().positive().max(1_000), days: z.number().int().min(1).max(366), tier: z.string().max(32).optional() }),
]);
const extendSchema = z.object({ days: z.number().int().min(1).max(366) });
const deleteSchema = z.object({ force: z.boolean().optional() });
// The license's own name for the panel, and the language the bot writes in: Telegram's code, like ru or pt-br.
// Since 6.12 the kind too: a Solo license answers one player.
const editSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    language: z.string().trim().regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i).nullable().optional(),
    kind: z.enum(LICENSE_KINDS).optional(),
  })
  .refine((v) => v.name !== undefined || v.language !== undefined || v.kind !== undefined);

export const billingRoutes: Route[] = [
  {
    method: "GET",
    path: "/billing/revenue",
    access: "viewer",
    handle: hosted(async (ctx) => {
      const range = (ctx.url.searchParams.get("range") ?? "90d") as keyof typeof RANGES;
      const by = ctx.url.searchParams.get("by") === "month" ? "month" : "week";
      if (!(range in RANGES)) return error(400, "BAD_REQUEST", `range is one of ${Object.keys(RANGES).join(", ")}`);
      return Response.json(await revenue(ctx, range, by));
    }),
  },
  {
    method: "GET",
    path: "/licenses",
    access: "viewer",
    handle: hosted(async (ctx) => {
      const { deps, url } = ctx;
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
      const page = Math.max(0, Number(url.searchParams.get("page")) || 0);
      const search = url.searchParams.get("search")?.trim().slice(0, 64) || undefined;
      const { licenses, total } = await deps.billing.licenses.list({ search, limit, skip: page * limit });
      const known = (await deps.servers?.list()) ?? [];
      return Response.json({ total, page, limit, licenses: await Promise.all(licenses.map((l) => licenseView(deps.billing, l, undefined, seesPayers(ctx), known))) });
    }),
  },
  {
    method: "GET",
    path: "/licenses/:id",
    access: "viewer",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      const { billing } = ctx.deps;
      const grants = await windowsOf(billing.licenses, license);
      const [payments, servers, prints, movedFrom] = await Promise.all([
        billing.licenses.payments({ license: license.id, limit: 200 }),
        ctx.deps.runs?.servers({ server: `license:${license.id}`, limit: 100 }) ?? [],
        // What trials keep about the license's servers, for admins: the license's copy of it (since 7.0).
        seesPayers(ctx) ? billing.trials.prints.of(license.id, billing.now()) : [],
        // The licenses whose subscription moved here (since 7.0).
        billing.licenses.movedFrom(license.id),
      ]);
      const cards = new Set(payments.filter((p) => methodOf(p) === "card").map((p) => p.charge_id));
      return Response.json({
        license: { ...(await licenseView(billing, license, grants, seesPayers(ctx), (await ctx.deps.servers?.list(`license:${license.id}`)) ?? [])), moved_from: movedFrom },
        grants: grants
          .sort((a, b) => a.starts.getTime() - b.starts.getTime())
          .map((g) => ({
            id: g.id,
            payment: g.payment ? orderIdFor(g.payment, seesPayers(ctx), cards.has(g.payment)) : null,
            budget: usd(g.budget),
            spent: usd(g.spent),
            starts: iso(g.starts),
            ends: iso(g.ends),
            trial: !!g.trial,
            topup: !!g.topup,
            shared: g.license !== license.id,
            tier: g.tier ?? DEFAULT_TIER,
            // A year's pool (7.0): at most `cap` per 30 days from its start, `cap_spent` in the current 30 days.
            cap: g.cap !== undefined ? usd(g.cap) : null,
            cap_spent: g.cap !== undefined ? usd(periodOf(g, ctx.deps.billing.now()) === (g.period ?? 0) ? (g.period_spent ?? 0) : 0) : null,
          })),
        prints: prints.map((p) => ({
          at: iso(p.at),
          name: p.name ?? null,
          motd: p.motd ?? null,
          max_players: p.max_players ?? null,
          address: !!p.address,
          shared: p.grant !== license.trial_grant ? null : !grants.some((g) => g.id === p.grant && g.license === license.id),
        })),
        payments: payments.map((p) => paymentView(p, seesPayers(ctx))),
        servers: await serversView(ctx, servers, `license:${license.id}`),
        // The tiers a hand-given budget or an offer may run on (since 7.0).
        tiers: tiers().map((tier) => ({ id: tier.id, name: tier.names.en ?? tier.id })),
      });
    }),
  },
  {
    method: "PATCH",
    path: "/licenses/:id",
    access: "owner",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      const input = editSchema.safeParse(await body(ctx.req));
      if (!input.success) return error(400, "BAD_REQUEST", "Give a name (1–64 characters), a language code like ru or null to clear it, or a kind: server or solo");
      const patch: Partial<LicenseRecord> = {};
      const changes: Array<{ field: string; old: string; new: string }> = [];
      if (input.data.name !== undefined && input.data.name !== license.name) {
        patch.name = input.data.name;
        changes.push({ field: "name", old: license.name ?? "", new: input.data.name });
      }
      if (input.data.language !== undefined) {
        const language = input.data.language?.toLowerCase() ?? undefined;
        if (language !== license.language) {
          patch.language = language;
          changes.push({ field: "language", old: license.language ?? "", new: language ?? "" });
        }
      }
      if (input.data.kind !== undefined && input.data.kind !== kindOf(license)) {
        // Either way the license starts over without a player: a Solo one takes the next who asks.
        Object.assign(patch, { kind: input.data.kind === "solo" ? "solo" : undefined, player: undefined, player_bound_at: undefined });
        changes.push({ field: "kind", old: kindOf(license), new: input.data.kind });
      }
      if (changes.length) {
        await ctx.deps.billing.licenses.update(license.id, patch);
        await record(ctx.admin, { actor: ctx.me!.username, action: "license.edit", target: license.id, changes, ip: ctx.ip });
      }
      const known = (await ctx.deps.servers?.list(`license:${license.id}`)) ?? [];
      return Response.json({ license: await licenseView(ctx.deps.billing, (await ctx.deps.billing.licenses.get(license.id))!, undefined, seesPayers(ctx), known) });
    }),
  },
  {
    // Since 7.0 (TASK-16): the license's own limits next to the common ones; every role reads them.
    method: "GET",
    path: "/licenses/:id/limits",
    access: "viewer",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      return Response.json({ limits: limitsView(license) });
    }),
  },
  {
    // A number sets the license's own limit, null gives the common one back. It applies from the next question.
    method: "PUT",
    path: "/licenses/:id/limits",
    access: "admin",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      const input = limitsSchema.safeParse(await body(ctx.req));
      if (!input.success) return error(400, "BAD_REQUEST", "Send { values: { KEY: number or null } }");
      const merged = mergeLimits(license, input.data.values);
      if (!merged.ok) return error(400, "INVALID", "Some values are out of bounds", { errors: merged.errors });
      if (merged.changes.length) {
        const limits = Object.keys(merged.limits).length ? merged.limits : undefined;
        await ctx.deps.billing.licenses.update(license.id, { limits });
        applyLimits({ id: license.id, limits });
        await record(ctx.admin, { actor: ctx.me!.username, action: "license.limits", target: license.id, changes: merged.changes, ip: ctx.ip });
      }
      return Response.json({ limits: limitsView((await ctx.deps.billing.licenses.get(license.id)) ?? license), changed: merged.changes.map((c) => c.field) });
    }),
  },
  {
    method: "POST",
    path: "/licenses/:id/release",
    access: "admin",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      if (license.revoked_at) return revoked();
      if (kindOf(license) !== "solo") return error(409, "NOT_SOLO", "Only a Solo license belongs to one player");
      // The panel isn't held to SOLO_RELEASE_DAYS, and doesn't move the payer's own next chance.
      if (license.player) {
        await ctx.deps.billing.licenses.update(license.id, { player: undefined, player_bound_at: undefined });
        await record(ctx.admin, { actor: ctx.me!.username, action: "license.release", target: license.id, changes: [], ip: ctx.ip });
      }
      const known = (await ctx.deps.servers?.list(`license:${license.id}`)) ?? [];
      return Response.json({ license: await licenseView(ctx.deps.billing, (await ctx.deps.billing.licenses.get(license.id))!, undefined, seesPayers(ctx), known) });
    }),
  },
  {
    method: "POST",
    path: "/licenses/:id/grant",
    access: "admin",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      if (license.revoked_at) return revoked();
      const input = grantSchema.safeParse(await body(ctx.req));
      if (!input.success) return error(400, "BAD_REQUEST", "Give usd (up to 1000) and days (1–366), or plan infinity");
      const infinity = "plan" in input.data;
      const tier = input.data.tier ?? DEFAULT_TIER;
      if (!isTier(tier)) return error(400, "UNKNOWN_TIER", "No such tier");
      // Infinity's budget is the owner's to give, by name or by numbers.
      const asLarge = "plan" in input.data || input.data.usd >= infinityBudget();
      if (asLarge && !allows(ctx.me!.role, "owner")) return error(403, "FORBIDDEN", "Only an owner grants Infinity or a budget as large");
      const usd = "plan" in input.data ? infinityBudget() : input.data.usd;
      const days = "plan" in input.data ? INFINITY_DAYS : input.data.days;
      const now = ctx.deps.billing.now();
      // The budget is there at once and lasts the given days, or to the end of what's paid, whichever is later.
      const quota = await quotaFor(ctx.deps.billing, license);
      const ends = new Date(Math.max(now.getTime() + days * DAY, quota.active && quota.paidUntil ? quota.paidUntil.getTime() : 0));
      const grant = await ctx.deps.billing.licenses.grant(license.id, { budget: usd, starts: now, ends, ...(tier !== DEFAULT_TIER ? { tier } : {}) });
      if (infinity) await ctx.deps.billing.licenses.update(license.id, { plan: "infinity" });
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "license.grant",
        target: license.id,
        changes: [
          ...(infinity ? [{ field: "plan", old: license.plan ?? "", new: "infinity" }] : []),
          { field: "budget", old: "", new: `+$${usd} until ${day(ends)}${tier !== DEFAULT_TIER ? ` on ${tier}` : ""}` },
        ],
        ip: ctx.ip,
      });
      return Response.json({ grant: { ...grant, starts: iso(grant.starts), ends: iso(grant.ends) } });
    }),
  },
  {
    method: "GET",
    path: "/billing/trial",
    access: "viewer",
    handle: hosted(async (ctx) => Response.json(await trialPressure(ctx.deps.billing))),
  },
  {
    // A trial of its own for a server scoring took for another: no scoring, but it counts against the shared windows.
    method: "POST",
    path: "/licenses/:id/trial",
    access: "admin",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      if (license.revoked_at) return revoked();
      const grant = await grantTrial(ctx.deps.billing, license);
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "license.trial",
        target: license.id,
        changes: [{ field: "trial", old: license.trial_grant ? "yes" : "no", new: `$${usd(grant.budget)} until ${day(grant.ends)}` }],
        ip: ctx.ip,
      });
      return Response.json({ grant: { ...grant, starts: iso(grant.starts), ends: iso(grant.ends) } });
    }),
  },
  {
    method: "POST",
    path: "/licenses/:id/extend",
    access: "admin",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      if (license.revoked_at) return revoked();
      const input = extendSchema.safeParse(await body(ctx.req));
      if (!input.success) return error(400, "BAD_REQUEST", "Give days (1–366)");
      const now = ctx.deps.billing.now();
      const grants = await ctx.deps.billing.licenses.grants(license.id);
      // A top-up's year isn't the plan's end (TASK-10.6).
      const last = grants.filter((g) => g.ends > now && !g.topup).sort((a, b) => b.ends.getTime() - a.ends.getTime())[0];
      if (!last) return error(409, "NOT_ACTIVE", "Nothing is paid now; grant a budget instead");
      const ends = new Date(last.ends.getTime() + input.data.days * DAY);
      await ctx.deps.billing.licenses.moveEnd(last.id, ends);
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "license.extend",
        target: license.id,
        changes: [{ field: "paid_until", old: last.ends.toISOString(), new: ends.toISOString() }],
        ip: ctx.ip,
      });
      return Response.json({ paid_until: ends.toISOString() });
    }),
  },
  ...(["block", "unblock"] as const).map(
    (action): Route => ({
      method: "POST",
      path: `/licenses/:id/${action}`,
      access: "admin",
      handle: hosted(async (ctx) => {
        const license = await licenseOr404(ctx);
        if (!license) return error(404, "NOT_FOUND", "No such license");
        if (license.revoked_at) return revoked();
        const at = action === "block" ? ctx.deps.billing.now() : undefined;
        await ctx.deps.billing.licenses.update(license.id, { blocked_at: at });
        // A blocked server can't ask, so its subscription must not charge for it; unblocking leaves it to the payer.
        const stopping = !!at && license.renews;
        if (stopping) await stopRenewal(ctx.deps.billing, license);
        // A block closes the server's panel at once, and unblocking doesn't bring old sessions back.
        if (at) await ctx.admin.sessions.removeTenant(`license:${license.id}`);
        await record(ctx.admin, {
          actor: ctx.me!.username,
          action: `license.${action}`,
          target: license.id,
          changes: [
            { field: "blocked", old: license.blocked_at ? "yes" : "no", new: at ? "yes" : "no" },
            ...(stopping ? [{ field: "renews", old: "yes", new: "no" }] : []),
          ],
          ip: ctx.ip,
        });
        const known = (await ctx.deps.servers?.list(`license:${license.id}`)) ?? [];
        return Response.json({ license: await licenseView(ctx.deps.billing, (await ctx.deps.billing.licenses.get(license.id))!, undefined, true, known) });
      }),
    }),
  ),
  {
    // Owners only: the text goes to every license's claimed Telegram chat, or the listed licenses' only, one by one.
    method: "POST",
    path: "/licenses/notify",
    access: "owner",
    handle: hosted(async (ctx) => {
      const input = notifySchema.safeParse(await body(ctx.req));
      if (!input.success) return error(400, "BAD_REQUEST", "Write the text, up to 3000 characters, and optionally the licenses' ids");
      const { billing } = ctx.deps;
      const api = billing.bot.api;
      if (!api) return error(503, "BOT_OFF", "The bot isn't running, so it can't write to anyone");
      const wanted = input.data.licenses ? new Set(input.data.licenses) : null;
      const licenses = [];
      for (let skip = 0; ; skip += 200) {
        const page = (await billing.licenses.list({ limit: 200, skip })).licenses;
        licenses.push(...page.filter((l) => !wanted || wanted.has(l.id)));
        if (page.length < 200) break;
      }
      let sent = 0;
      let failed = 0;
      let unclaimed = 0;
      for (const license of licenses) {
        const chat = license.telegram_chat_id ?? license.telegram_user_id;
        if (!chat) {
          unclaimed++;
          continue;
        }
        const send = () => api.call("sendMessage", { chat_id: chat, text: input.data.text, disable_web_page_preview: true });
        try {
          await send().catch(async (failure) => {
            // Too many at once: wait as long as Telegram says, then once more.
            if (!/too many requests|429/i.test(String(failure))) throw failure;
            await pause(retryAfter(failure));
            await send();
          });
          sent++;
        } catch {
          failed++;
        }
        await pause(NOTIFY_GAP_MS);
      }
      // The count, never the text: it may describe a breach in more detail than the log should keep.
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "licenses.notify",
        target: wanted ? `${wanted.size} licenses` : "every license",
        changes: [
          { field: "sent", old: "", new: String(sent) },
          { field: "failed", old: "", new: String(failed) },
          { field: "unclaimed", old: "", new: String(unclaimed) },
        ],
        ip: ctx.ip,
      });
      return Response.json({ sent, failed, unclaimed });
    }),
  },
  {
    method: "POST",
    path: "/licenses/:id/refund",
    access: "admin",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      if (license.revoked_at) return revoked();
      const { billing } = ctx.deps;
      const paid = await billing.licenses.payments({ license: license.id, limit: 100_000 });
      if (!paid.length) return error(409, "NOT_PAID", "Nobody paid for this license, so there's nothing to refund");
      // Every way it was paid must be able to give the money back, or the license would stay half refunded.
      const missing = paid.find((p) => !p.refunded_at && !methodFor(billing, methodOf(p)));
      if (missing) return error(503, methodOf(missing) === "stars" ? "BOT_OFF" : "CARD_OFF", new MethodUnavailable(methodOf(missing)).message);
      // What goes back by card, counted before: refundLicense returns only the Stars.
      const card = cardOwed(paid);
      const done = await refundLicense(billing, license).catch((failure) => failure as Error);
      if (done instanceof LicenseRefundFailure) {
        return error(502, "PROVIDER_FAILED", `Refunded ${done.refunded} payments, ${done.left} left; the license stays until all are back. The provider: ${done.message}`);
      }
      if (done instanceof Error) throw done;
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "license.refund",
        target: license.id,
        changes: [
          { field: "stars", old: String(done.stars), new: "refunded" },
          ...(card.length ? [{ field: "card", old: cardText(card), new: "refunded" }] : []),
          { field: "revoked", old: "no", new: "yes" },
        ],
        ip: ctx.ip,
      });
      return Response.json({ revoked: true, stars: done.stars, card, payments: done.payments });
    }),
  },
  {
    method: "DELETE",
    path: "/licenses/:id",
    access: "admin",
    handle: hosted(async (ctx) => {
      const license = await licenseOr404(ctx);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      const input = deleteSchema.safeParse((await body(ctx.req)) ?? {});
      if (!input.success) return error(400, "BAD_REQUEST", "force is true or false");
      const { billing } = ctx.deps;
      const unrefunded = (await billing.licenses.payments({ license: license.id, limit: 1_000 })).filter((p) => !p.refunded_at);
      const stars = unrefunded.reduce((sum, p) => sum + p.stars, 0);
      const card = cardOwed(unrefunded);
      // Someone paid and hasn't got the money back: refund first, or an owner deletes it anyway and owns the consequences.
      if (unrefunded.length && !input.data.force) {
        return error(409, "PAID", "Someone paid for this license; refund it first, or delete it anyway", { stars, card, payments: unrefunded.length });
      }
      if (unrefunded.length && !allows(ctx.me!.role, "owner")) return error(403, "FORBIDDEN", "Only an owner can delete a paid license without a refund");
      // Telegram would go on charging for a license that's gone; a renewal that still comes is refunded by the bot.
      if (license.renews) await stopRenewal(billing, license);
      await billing.licenses.remove(license.id);
      applyLimits({ id: license.id });
      await ctx.admin.sessions.removeTenant(`license:${license.id}`);
      // The servers' fingerprints go with it; a trial another license shares is gone for it too.
      await billing.trials.prints.remove(license.id);
      // Its personal offers and the uses of promo codes go too (since 7.0).
      await billing.commerce.forget(license.id);
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "license.delete",
        target: license.id,
        changes: [
          { field: "name", old: serverName(license), new: "" },
          ...(unrefunded.length
            ? [{ field: "unrefunded", old: [stars ? `${stars} Stars` : "", cardText(card)].filter(Boolean).join(", ") + ` in ${unrefunded.length} payments`, new: "kept by us" }]
            : []),
        ],
        ip: ctx.ip,
      });
      return Response.json({ deleted: true, forced: unrefunded.length > 0 });
    }),
  },
  {
    method: "GET",
    path: "/payments",
    access: "viewer",
    handle: hosted(async (ctx) => {
      const { deps, url } = ctx;
      const before = url.searchParams.get("before");
      const payments = await deps.billing.licenses.payments({
        license: url.searchParams.get("license") ?? undefined,
        before: before ? new Date(before) : undefined,
        limit: Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100)),
      });
      return Response.json({ payments: payments.map((p) => paymentView(p, seesPayers(ctx))) });
    }),
  },
  {
    method: "POST",
    path: "/payments/:id/refund",
    access: "admin",
    handle: hosted(async (ctx) => {
      const done = await refundPayment(ctx.deps.billing, ctx.params.id).catch((failure) => failure as Error);
      if (done instanceof MethodUnavailable) return error(503, done.method === "stars" ? "BOT_OFF" : "CARD_OFF", done.message);
      if (done instanceof Error) return error(502, "PROVIDER_FAILED", done.message);
      if (!done) return error(404, "NOT_FOUND", "No such payment, or it's refunded already");
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "payment.refund",
        target: ctx.params.id,
        changes: [
          methodOf(done.payment) === "card"
            ? { field: "card", old: cardText(cardSums([done.payment]).map((s) => ({ currency: s.currency, amount: s.paid }))), new: "refunded" }
            : { field: "stars", old: String(done.payment.stars), new: "refunded" },
        ],
        ip: ctx.ip,
      });
      // A card payment answers its amount too (since 7.0); Stars answer as before.
      return Response.json({ refunded: true, stars: done.payment.stars, ...(methodOf(done.payment) === "card" ? { amount: done.payment.amount ?? null, currency: done.payment.currency ?? null } : {}) });
    }),
  },
];
