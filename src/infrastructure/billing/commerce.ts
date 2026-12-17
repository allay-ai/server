import {
  OfferModel, type OfferDocument, PolarProductModel, PromoModel, type PromoDocument, PromoUseModel, type PromoUseDocument,
} from "../../entities/commerce/commerce.model";

export type OfferRecord = OfferDocument;
export type PromoRecord = PromoDocument;
export type PromoUseRecord = PromoUseDocument;

/**
 * Personal offers, promo codes with their uses, and the Polar products the backend made (since 6.37). MongoDB, next to
 * the licenses; tests and local runs use the in-memory one.
 */
export interface CommerceStore {
  offer(id: string): Promise<OfferRecord | null>;
  /** A license's offers, newest first, withdrawn ones too. */
  offers(license: string): Promise<OfferRecord[]>;
  createOffer(offer: OfferRecord): Promise<void>;
  updateOffer(id: string, patch: Partial<OfferRecord>): Promise<void>;
  /** Deletes a license's offers and promo uses with it. */
  forget(license: string): Promise<void>;

  promo(code: string): Promise<PromoRecord | null>;
  /** Newest first; `search` matches a code's start or a batch. */
  promos(options: { search?: string; limit: number; skip: number }): Promise<{ promos: PromoRecord[]; total: number }>;
  /** Adds codes; false when one of them exists already, and then none is added. */
  createPromos(promos: PromoRecord[]): Promise<boolean>;
  updatePromo(code: string, patch: Partial<PromoRecord>): Promise<void>;
  /**
   * Counts one use of a code: once per charge, however often a provider delivers it, and never past [max] in all. False
   * when this charge counted already or the code is used up.
   */
  use(use: PromoUseRecord, max?: number): Promise<boolean>;
  /** How often [license] used [code]. */
  usedBy(code: string, license: string): Promise<number>;
  uses(code: string, limit: number): Promise<PromoUseRecord[]>;

  /** A Polar product the backend made, by its key. */
  product(key: string): Promise<string | null>;
  saveProduct(key: string, product: string, plan: string, at: Date): Promise<void>;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const mongoCommerce: CommerceStore = {
  async offer(id) {
    return OfferModel.findOne({ id }, { _id: 0 }).lean<OfferRecord>();
  },
  async offers(license) {
    return OfferModel.find({ license }, { _id: 0 }).sort({ created_at: -1 }).limit(100).lean<OfferRecord[]>();
  },
  async createOffer(offer) {
    await OfferModel.create(offer);
  },
  async updateOffer(id, patch) {
    await OfferModel.updateOne({ id }, { $set: patch });
  },
  async forget(license) {
    await OfferModel.deleteMany({ license });
    await PromoUseModel.deleteMany({ license });
  },
  async promo(code) {
    return PromoModel.findOne({ code }, { _id: 0 }).lean<PromoRecord>();
  },
  async promos({ search, limit, skip }) {
    const filter = search ? { $or: [{ code: { $regex: `^${escape(search.toUpperCase())}` } }, { batch: search }] } : {};
    const [promos, total] = await Promise.all([
      PromoModel.find(filter, { _id: 0 }).sort({ created_at: -1, code: 1 }).skip(skip).limit(limit).lean<PromoRecord[]>(),
      PromoModel.countDocuments(filter),
    ]);
    return { promos, total };
  },
  async createPromos(promos) {
    if (await PromoModel.exists({ code: { $in: promos.map((p) => p.code) } })) return false;
    try {
      await PromoModel.insertMany(promos, { ordered: true });
      return true;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      // Someone made one of the codes at the same moment: take back what went in, so a batch is whole or nothing.
      await PromoModel.deleteMany({ code: { $in: promos.map((p) => p.code) }, created_at: promos[0]!.created_at, created_by: promos[0]!.created_by });
      return false;
    }
  },
  async updatePromo(code, patch) {
    const entries = Object.entries(patch);
    const set = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
    const unset = Object.fromEntries(entries.filter(([, value]) => value === undefined).map(([key]) => [key, 1]));
    await PromoModel.updateOne({ code }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
  },
  async use(use, max) {
    const taken = await PromoModel.findOneAndUpdate(
      { code: use.code, ...(max !== undefined ? { uses: { $lt: max } } : {}) },
      { $inc: { uses: 1 } },
    ).lean<PromoRecord>();
    if (!taken) return false;
    try {
      await PromoUseModel.create(use);
      return true;
    } catch (error) {
      // This charge counted already: give the use back.
      await PromoModel.updateOne({ code: use.code }, { $inc: { uses: -1 } });
      if ((error as { code?: number }).code === 11000) return false;
      throw error;
    }
  },
  async usedBy(code, license) {
    return PromoUseModel.countDocuments({ code, license });
  },
  async uses(code, limit) {
    return PromoUseModel.find({ code }, { _id: 0 }).sort({ at: -1 }).limit(limit).lean<PromoUseRecord[]>();
  },
  async product(key) {
    return (await PolarProductModel.findOne({ key }).lean<{ product: string }>())?.product ?? null;
  },
  async saveProduct(key, product, plan, at) {
    await PolarProductModel.updateOne({ key }, { $setOnInsert: { key, product, plan, at } }, { upsert: true });
  },
};

/** For tests and local runs without MongoDB. */
export const memoryCommerce = (): CommerceStore => {
  const offers = new Map<string, OfferRecord>();
  const promos = new Map<string, PromoRecord>();
  const uses: PromoUseRecord[] = [];
  const products = new Map<string, string>();
  const copy = <T>(value: T): T => structuredClone(value);
  return {
    async offer(id) {
      const offer = offers.get(id);
      return offer ? copy(offer) : null;
    },
    async offers(license) {
      return [...offers.values()].filter((o) => o.license === license).sort((a, b) => b.created_at.getTime() - a.created_at.getTime()).map(copy);
    },
    async createOffer(offer) {
      offers.set(offer.id, copy(offer));
    },
    async updateOffer(id, patch) {
      const offer = offers.get(id);
      if (offer) offers.set(id, { ...offer, ...copy(patch) });
    },
    async forget(license) {
      for (const [id, offer] of offers) if (offer.license === license) offers.delete(id);
      for (let i = uses.length - 1; i >= 0; i--) if (uses[i]!.license === license) uses.splice(i, 1);
    },
    async promo(code) {
      const promo = promos.get(code);
      return promo ? copy(promo) : null;
    },
    async promos({ search, limit, skip }) {
      const found = [...promos.values()]
        .filter((p) => !search || p.code.startsWith(search.toUpperCase()) || p.batch === search)
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || a.code.localeCompare(b.code));
      return { promos: found.slice(skip, skip + limit).map(copy), total: found.length };
    },
    async createPromos(list) {
      if (list.some((p) => promos.has(p.code))) return false;
      for (const promo of list) promos.set(promo.code, copy(promo));
      return true;
    },
    async updatePromo(code, patch) {
      const promo = promos.get(code);
      if (!promo) return;
      const next = { ...promo, ...copy(patch) };
      for (const [key, value] of Object.entries(patch)) if (value === undefined) delete (next as Record<string, unknown>)[key];
      promos.set(code, next);
    },
    async use(use, max) {
      const promo = promos.get(use.code);
      if (!promo || (max !== undefined && promo.uses >= max)) return false;
      if (uses.some((u) => u.code === use.code && u.charge_id === use.charge_id)) return false;
      promo.uses += 1;
      uses.push(copy(use));
      return true;
    },
    async usedBy(code, license) {
      return uses.filter((u) => u.code === code && u.license === license).length;
    },
    async uses(code, limit) {
      return uses.filter((u) => u.code === code).sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit).map(copy);
    },
    async product(key) {
      return products.get(key) ?? null;
    },
    async saveProduct(key, product) {
      if (!products.has(key)) products.set(key, product);
    },
  };
};
