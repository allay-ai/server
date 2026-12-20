import { z } from "zod";
import type { OfferRecord, PromoRecord, PromoUseRecord } from "../../infrastructure/billing/commerce";
import { OFFER_PREFIX, offerOpen } from "../billing/offers";
import { infinityBudget, kindOf, planOf } from "../../entities/license/lib/plans";
import { PROMO_CODE, codeOf, newCodes } from "../billing/promos";
import { DEFAULT_TIER, isTier, tiers } from "../../entities/license/lib/tiers";
import { plans } from "../../entities/license/lib/plans";
import { allows, record } from "../../entities/admin/lib/admin";
import { type Context, type Route, body, error } from "./admin.http";

/**
 * Personal offers and promo codes in the panel (since 7.0, TASK-9). Viewers read them; admins make, change, and
 * withdraw them; a budget as large as Infinity's stays an owner's to give, as on a license's page.
 */

const hosted = (handle: (ctx: Context) => Promise<Response>) => async (ctx: Context) =>
  ctx.deps.billing.enabled ? handle(ctx) : error(404, "BILLING_OFF", "Billing is off on this self-hosted backend");

const iso = (date?: Date | null) => (date ? date.toISOString() : null);

const names = z.record(z.string().regex(/^[a-z]{2}(-[a-z]{2})?$/), z.string().trim().min(1).max(48)).refine((n) => Object.keys(n).length <= 10);
const when = z.string().datetime({ offset: true }).transform((s) => new Date(s));

const offerSchema = z.object({
  tier: z.string().max(32).default(DEFAULT_TIER),
  days: z.number().int().min(1).max(366),
  usd: z.number().positive().max(1_000),
  cap: z.number().positive().max(1_000).optional(),
  renews: z.boolean().default(false),
  stars: z.number().int().min(1).max(10_000).optional(),
  eur: z.number().min(1).max(10_000).optional(),
  names: names.optional(),
  note: z.string().trim().max(500).optional(),
  expires_at: when.optional(),
});

const promoSchema = z.object({
  /** One code by name, or [count] codes of [prefix] and eight random characters. */
  code: z.string().trim().max(40).optional(),
  prefix: z.string().trim().max(12).optional(),
  count: z.number().int().min(1).max(1_000).default(1),
  kind: z.enum(["percent", "amount", "gift"]),
  percent: z.number().int().min(1).max(100).optional(),
  eur: z.number().min(0.01).max(10_000).optional(),
  stars: z.number().int().min(1).max(10_000).optional(),
  gift: z.object({ days: z.number().int().min(1).max(366), usd: z.number().positive().max(1_000), tier: z.string().max(32).optional() }).optional(),
  plans: z.array(z.string().max(40)).max(50).default([]),
  renewals: z.boolean().default(false),
  max_uses: z.number().int().min(1).max(1_000_000).optional(),
  per_license: z.number().int().min(1).max(100).default(1),
  starts_at: when.optional(),
  ends_at: when.optional(),
  note: z.string().trim().max(500).optional(),
});

const patchSchema = z.object({ disabled: z.boolean().optional(), note: z.string().trim().max(500).optional() });

const offerView = (offer: OfferRecord, now: Date) => ({
  id: offer.id,
  plan: `${OFFER_PREFIX}${offer.id}`,
  kind: offer.kind,
  tier: offer.tier ?? DEFAULT_TIER,
  days: offer.days,
  budget: offer.budget,
  cap: offer.cap ?? null,
  renews: offer.renews,
  stars: offer.stars ?? null,
  eur: offer.eur ?? null,
  names: offer.names ? Object.fromEntries(offer.names instanceof Map ? offer.names : Object.entries(offer.names)) : null,
  note: offer.note ?? null,
  open: offerOpen(offer, now),
  created_at: iso(offer.created_at),
  created_by: offer.created_by,
  expires_at: iso(offer.expires_at),
  withdrawn_at: iso(offer.withdrawn_at),
});

const promoView = (promo: PromoRecord, now: Date) => {
  const discounts = promo.discounts ? Object.fromEntries(promo.discounts instanceof Map ? promo.discounts : Object.entries(promo.discounts)) : {};
  return {
    code: promo.code,
    batch: promo.batch ?? null,
    kind: promo.kind,
    percent: promo.percent ?? null,
    eur: promo.eur ?? null,
    stars: promo.stars ?? null,
    gift: promo.gift ? { days: promo.gift.days, budget: promo.gift.budget, tier: promo.gift.tier ?? DEFAULT_TIER } : null,
    plans: promo.plans,
    renewals: promo.renewals,
    max_uses: promo.max_uses ?? null,
    per_license: promo.per_license,
    uses: promo.uses,
    starts_at: iso(promo.starts_at),
    ends_at: iso(promo.ends_at),
    disabled_at: iso(promo.disabled_at),
    state: promo.disabled_at ? "disabled" : promo.starts_at && promo.starts_at > now ? "scheduled" : promo.ends_at && promo.ends_at <= now ? "expired" : promo.max_uses !== undefined && promo.uses >= promo.max_uses ? "used_up" : "active",
    // Whether Polar holds its discount yet, by mode; never the ids.
    polar: { live: !!discounts.live, sandbox: !!discounts.sandbox },
    note: promo.note ?? null,
    created_at: iso(promo.created_at),
    created_by: promo.created_by,
  };
};

const useView = (use: PromoUseRecord) => ({ license: use.license, at: iso(use.at), method: use.method, plan: use.plan ?? null });

const offerId = () => {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  return [...crypto.getRandomValues(new Uint8Array(10))].map((b) => alphabet[b % alphabet.length]).join("");
};

export const commerceRoutes: Route[] = [
  {
    method: "GET",
    path: "/licenses/:id/offers",
    access: "viewer",
    handle: hosted(async (ctx) => {
      const license = await ctx.deps.billing.licenses.get(ctx.params.id);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      const now = ctx.deps.billing.now();
      return Response.json({ offers: (await ctx.deps.billing.commerce.offers(license.id)).map((o) => offerView(o, now)) });
    }),
  },
  {
    method: "POST",
    path: "/licenses/:id/offers",
    access: "admin",
    handle: hosted(async (ctx) => {
      const { billing } = ctx.deps;
      const license = await billing.licenses.get(ctx.params.id);
      if (!license) return error(404, "NOT_FOUND", "No such license");
      if (license.revoked_at) return error(409, "REVOKED", "This license is revoked");
      const input = offerSchema.safeParse(await body(ctx.req));
      if (!input.success) return error(400, "BAD_REQUEST", "Give days (1–366), usd (up to 1000), and a price in Stars or euros");
      const o = input.data;
      if (o.stars === undefined && o.eur === undefined) return error(400, "NO_PRICE", "Give a price in Stars, in euros, or both");
      if (!isTier(o.tier)) return error(400, "UNKNOWN_TIER", "No such tier");
      // Telegram renews every 30 days and Polar a month or a year; any other period sells once.
      if (o.renews && o.days !== 30 && o.days !== 365) return error(400, "RENEWS_PERIOD", "Only 30 or 365 days renew");
      if (o.cap !== undefined && o.cap >= o.usd) return error(400, "BAD_CAP", "A cap is less than the budget");
      if (o.usd >= infinityBudget() && !allows(ctx.me!.role, "owner")) return error(403, "FORBIDDEN", "Only an owner gives a budget as large as Infinity's");
      const now = billing.now();
      if (o.expires_at && o.expires_at <= now) return error(400, "BAD_DATES", "It expires in the future");
      const offer: OfferRecord = {
        id: offerId(),
        license: license.id,
        kind: kindOf(license),
        ...(o.tier !== DEFAULT_TIER ? { tier: o.tier } : {}),
        days: o.days,
        budget: o.usd,
        ...(o.cap !== undefined ? { cap: o.cap } : {}),
        renews: o.renews,
        ...(o.stars !== undefined ? { stars: o.stars } : {}),
        ...(o.eur !== undefined ? { eur: o.eur } : {}),
        ...(o.names ? { names: o.names } : {}),
        ...(o.note ? { note: o.note } : {}),
        created_at: now,
        created_by: ctx.me!.username,
        ...(o.expires_at ? { expires_at: o.expires_at } : {}),
      };
      await billing.commerce.createOffer(offer);
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "offer.create",
        target: license.id,
        changes: [{ field: "offer", old: "", new: `${offer.id}: ${o.tier}, ${o.days} days, $${o.usd}, ${[o.stars !== undefined ? `${o.stars} Stars` : "", o.eur !== undefined ? `€${o.eur}` : ""].filter(Boolean).join(" or ")}${o.renews ? ", renews" : ""}` }],
        ip: ctx.ip,
      });
      return Response.json({ offer: offerView(offer, now) });
    }),
  },
  {
    // What an offer sold renews and reads as before; withdrawn, it sells no more.
    method: "POST",
    path: "/licenses/:id/offers/:offer/withdraw",
    access: "admin",
    handle: hosted(async (ctx) => {
      const { billing } = ctx.deps;
      const offer = await billing.commerce.offer(ctx.params.offer);
      if (!offer || offer.license !== ctx.params.id) return error(404, "NOT_FOUND", "No such offer");
      const now = billing.now();
      if (!offer.withdrawn_at) {
        await billing.commerce.updateOffer(offer.id, { withdrawn_at: now });
        await record(ctx.admin, { actor: ctx.me!.username, action: "offer.withdraw", target: offer.license, changes: [{ field: "offer", old: offer.id, new: "withdrawn" }], ip: ctx.ip });
      }
      return Response.json({ offer: offerView((await billing.commerce.offer(offer.id))!, now) });
    }),
  },
  {
    method: "GET",
    path: "/promos",
    access: "viewer",
    handle: hosted(async (ctx) => {
      const search = ctx.url.searchParams.get("search")?.trim().slice(0, 40) || undefined;
      const page = Math.max(0, Number(ctx.url.searchParams.get("page")) || 0);
      const limit = 50;
      const found = await ctx.deps.billing.commerce.promos({ search: search ? codeOf(search) : undefined, limit, skip: page * limit });
      const now = ctx.deps.billing.now();
      return Response.json({
        promos: found.promos.map((p) => promoView(p, now)),
        total: found.total,
        page,
        limit,
        // What the form offers: the tiers a gift may run on, and the plans on sale a code may lower.
        tiers: tiers().map((tier) => ({ id: tier.id, name: tier.names.en ?? tier.id })),
        plans: [...plans("server"), ...plans("solo")].map((plan) => ({ id: plan.id, kind: plan.kind, tier: plan.tier })),
      });
    }),
  },
  {
    method: "POST",
    path: "/promos",
    access: "admin",
    handle: hosted(async (ctx) => {
      const { billing } = ctx.deps;
      const input = promoSchema.safeParse(await body(ctx.req));
      if (!input.success) return error(400, "BAD_REQUEST", "Check the code's kind, value, and limits");
      const p = input.data;
      if (p.kind === "percent" && p.percent === undefined) return error(400, "NO_VALUE", "Give the percent off");
      if (p.kind === "amount" && p.eur === undefined && p.stars === undefined) return error(400, "NO_VALUE", "Give euros or Stars off");
      if (p.kind === "gift" && !p.gift) return error(400, "NO_VALUE", "Give the gift's days and budget");
      if (p.kind === "gift" && p.gift?.tier && !isTier(p.gift.tier)) return error(400, "UNKNOWN_TIER", "No such tier");
      if (p.kind === "gift" && p.gift!.usd >= infinityBudget() && !allows(ctx.me!.role, "owner")) return error(403, "FORBIDDEN", "Only an owner gives a budget as large as Infinity's");
      const unknown = p.plans.filter((id) => !planOf(id));
      if (unknown.length) return error(400, "UNKNOWN_PLAN", `No such plan: ${unknown.join(", ")}`);
      if (p.starts_at && p.ends_at && p.ends_at <= p.starts_at) return error(400, "BAD_DATES", "It ends after it starts");
      let codes: string[];
      if (p.code !== undefined) {
        const code = codeOf(p.code);
        if (!PROMO_CODE.test(code) || p.count !== 1) return error(400, "BAD_CODE", "A code is 3–32 letters and digits, and names one code");
        codes = [code];
      } else {
        const prefix = codeOf(p.prefix ?? "");
        if (prefix && !/^[A-Z0-9]{1,12}$/.test(prefix)) return error(400, "BAD_CODE", "A prefix is up to 12 letters and digits");
        codes = newCodes(prefix, p.count);
      }
      const now = billing.now();
      const batch = codes.length > 1 ? `${now.toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}` : undefined;
      const promos: PromoRecord[] = codes.map((code) => ({
        code,
        ...(batch ? { batch } : {}),
        kind: p.kind,
        ...(p.kind === "percent" ? { percent: p.percent } : {}),
        ...(p.kind === "amount" && p.eur !== undefined ? { eur: p.eur } : {}),
        ...(p.kind === "amount" && p.stars !== undefined ? { stars: p.stars } : {}),
        ...(p.kind === "gift" ? { gift: { days: p.gift!.days, budget: p.gift!.usd, ...(p.gift!.tier && p.gift!.tier !== DEFAULT_TIER ? { tier: p.gift!.tier } : {}) } } : {}),
        plans: p.kind === "gift" ? [] : p.plans,
        renewals: p.kind !== "gift" && p.renewals,
        ...(p.max_uses !== undefined ? { max_uses: p.max_uses } : {}),
        per_license: p.per_license,
        uses: 0,
        ...(p.starts_at ? { starts_at: p.starts_at } : {}),
        ...(p.ends_at ? { ends_at: p.ends_at } : {}),
        ...(p.note ? { note: p.note } : {}),
        created_at: now,
        created_by: ctx.me!.username,
      }));
      if (!(await billing.commerce.createPromos(promos))) return error(409, "CODE_TAKEN", "This code exists already");
      const value = p.kind === "percent" ? `${p.percent}% off` : p.kind === "amount" ? [p.eur !== undefined ? `€${p.eur}` : "", p.stars !== undefined ? `${p.stars} Stars` : ""].filter(Boolean).join(" or ") + " off" : `${p.gift!.days} days, $${p.gift!.usd}`;
      // The audit log names a single code, never a batch's: those are handed out one by one.
      await record(ctx.admin, {
        actor: ctx.me!.username,
        action: "promo.create",
        target: batch ?? codes[0]!,
        changes: [{ field: "promo", old: "", new: `${codes.length > 1 ? `${codes.length} codes` : "a code"}: ${value}` }],
        ip: ctx.ip,
      });
      return Response.json({ promos: promos.map((x) => promoView(x, now)), batch: batch ?? null });
    }),
  },
  {
    method: "GET",
    path: "/promos/:code",
    access: "viewer",
    handle: hosted(async (ctx) => {
      const { billing } = ctx.deps;
      const promo = await billing.commerce.promo(codeOf(ctx.params.code));
      if (!promo) return error(404, "NOT_FOUND", "No such code");
      return Response.json({ promo: promoView(promo, billing.now()), uses: (await billing.commerce.uses(promo.code, 200)).map(useView) });
    }),
  },
  {
    method: "PATCH",
    path: "/promos/:code",
    access: "admin",
    handle: hosted(async (ctx) => {
      const { billing } = ctx.deps;
      const promo = await billing.commerce.promo(codeOf(ctx.params.code));
      if (!promo) return error(404, "NOT_FOUND", "No such code");
      const input = patchSchema.safeParse(await body(ctx.req));
      if (!input.success) return error(400, "BAD_REQUEST", "disabled is true or false");
      const now = billing.now();
      const patch: Partial<PromoRecord> = {};
      const changes: { field: string; old: string; new: string }[] = [];
      if (input.data.disabled !== undefined && input.data.disabled !== !!promo.disabled_at) {
        // A card's renewals Polar already discounts keep their price: what a payer was promised stays.
        patch.disabled_at = input.data.disabled ? now : undefined;
        changes.push({ field: "disabled", old: promo.disabled_at ? "yes" : "no", new: input.data.disabled ? "yes" : "no" });
      }
      if (input.data.note !== undefined && input.data.note !== (promo.note ?? "")) {
        patch.note = input.data.note || undefined;
        changes.push({ field: "note", old: promo.note ?? "", new: input.data.note });
      }
      if (changes.length) {
        await billing.commerce.updatePromo(promo.code, patch);
        await record(ctx.admin, { actor: ctx.me!.username, action: "promo.edit", target: promo.code, changes, ip: ctx.ip });
      }
      return Response.json({ promo: promoView((await billing.commerce.promo(promo.code))!, now) });
    }),
  },
];
