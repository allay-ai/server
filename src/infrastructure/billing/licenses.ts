import { GrantModel, type LicenseDocument, LicenseModel, PaymentModel } from "../../entities/license/license.model";

export type LicenseRecord = LicenseDocument;

export interface GrantRecord {
  id: string;
  license: string;
  payment?: string;
  budget: number;
  spent: number;
  starts: Date;
  ends: Date;
  /** A trial budget (since 7.0); several licenses of one server may run on it. */
  trial?: boolean;
  /** Since 7.0: a year's pool spends at most this much per 30 days from `starts`; `period` is which 30 days `period_spent` counts. */
  cap?: number;
  period?: number;
  period_spent?: number;
  /** Since 7.0: the tier this window buys; absent is the default tier (`tiers.ts`). */
  tier?: string;
  /**
   * Since 7.0 (TASK-10.5): a switch's bonus, bought with what these payments' windows were still worth. Its `payment`
   * is the switch's own; a refund of either closes it.
   */
  bonus_from?: string[];
  /**
   * Since 7.0 (TASK-11.1): what a switch's bonus was bought with, in each old payment's currency, and the dollars each
   * part became. A later switch prices it again at its own plan's price in that currency, as it does a payment.
   */
  bonus_worth?: BonusWorth[];
  /**
   * Since 7.0 (TASK-10.6): a top-up, on the tier of the plan it was bought on, for 365 days. It's spent after the
   * plan's windows, only while a plan runs, and never extends the plan or counts toward a switch.
   */
  topup?: boolean;
}

/** One currency's part of a switch's bonus: the money, `XTR` for Stars or the card's currency, and the dollars it bought. */
export interface BonusWorth {
  currency: string;
  amount: number;
  usd: number;
}

export interface PaymentRecord {
  charge_id: string;
  license: string;
  plan: string;
  /** Since 7.0: `card`; absent means Stars. */
  method?: "card";
  stars: number;
  /** A card payment's amount in minor units, its currency, and the provider's subscription and customer. */
  amount?: number;
  currency?: string;
  subscription?: string;
  customer?: string;
  telegram_user_id?: number;
  at: Date;
  recurring: boolean;
  /** Since 7.0: a card subscription moved to another product; the difference it paid opened no window. */
  change?: boolean;
  /** Since 7.0 (TASK-10.5): a switch of plans; the payments whose open windows it closed. */
  switched_from?: string[];
  /** Since 7.0 (TASK-11.1): the first payment of the subscription a switch ended, whose late renewals go back. */
  ended_subscription?: string;
  /** Since 7.0 (TASK-10.6): a top-up, whose plan is `topup`; the dollars of budget it bought. */
  topup?: number;
  refunded_at?: Date;
}

/** Licenses, their budget windows, and the payments that opened them. MongoDB, next to the memories. */
export interface LicenseStore {
  create(license: LicenseRecord): Promise<void>;
  get(id: string): Promise<LicenseRecord | null>;
  update(id: string, patch: Partial<LicenseRecord>): Promise<void>;
  /**
   * The license a claim code names while it lasts, or null when it's unknown or expired. Since 7.0 reading never uses
   * the code up: the site's pay page and the bot take the same code for its 24 hours, and a new /allay link replaces it.
   */
  byClaim(claimHash: string, now: Date): Promise<LicenseRecord | null>;
  /** Licenses whose card payer has this email (since 7.0), case aside: the first step of moving a subscription. */
  byPayerEmail(email: string): Promise<LicenseRecord[]>;
  /**
   * Moves what license [from] paid for to license [to] (since 7.0): its payments but refunded ones, and every budget
   * window but trials, so its subscription renews [to] from now on. The licenses themselves are the caller's to update.
   */
  transfer(from: string, to: string): Promise<void>;
  /** How many licenses a Telegram account moved in the bot since [from] (since 7.0). */
  movedBy(userId: number, from: Date): Promise<number>;
  /** The ids of the licenses whose subscription moved to [id] (since 7.0), for the admin panel. */
  movedFrom(id: string): Promise<string[]>;
  ofTelegram(userId: number): Promise<LicenseRecord[]>;
  /** Licenses with limits of their own (since 7.0, TASK-16), read once at start. */
  withLimits(): Promise<Array<Pick<LicenseRecord, "id" | "limits">>>;
  /** Licenses whose hand-over in the bot was asked for at [before] or earlier (since 7.0), at most 100. */
  handoversDue(before: Date): Promise<LicenseRecord[]>;
  /** The plans the subscriptions that renew now were bought for (since 7.0): a plan among them must stay known. */
  renewingPlans(): Promise<string[]>;
  grants(license: string): Promise<GrantRecord[]>;
  /** One budget window by id, whoever's it is: a license may run on a trial another license got. */
  grantById(id: string): Promise<GrantRecord | null>;
  /** Every trial budget that started since [from], for the trials' shared windows. */
  trialGrants(from: Date): Promise<GrantRecord[]>;
  /** Paid plans' windows (no trials, top-ups, or budgets given by hand) that end in [from, to), at most 500 (since 7.0). */
  endingGrants(from: Date, to: Date): Promise<GrantRecord[]>;
  /**
   * Records a payment with its windows; false when this charge was already counted. A charge recorded without its
   * windows (the backend failed between the two) gets them now, so Telegram's next delivery finishes the job.
   */
  pay(payment: PaymentRecord, grants: Array<Omit<GrantRecord, "id" | "spent" | "license" | "payment">>): Promise<boolean>;
  payment(chargeId: string): Promise<PaymentRecord | null>;
  /** The first payment of a card subscription (since 7.0), which says whose license it renews. */
  bySubscription(subscription: string): Promise<PaymentRecord | null>;
  /** Marks a payment refunded and closes the windows it opened. */
  refund(chargeId: string, at: Date): Promise<PaymentRecord | null>;
  /** Adds to what a window spent; [period] for a capped one, whose 30 days start counting again in a new period. */
  charge(grantId: string, usd: number, period?: number): Promise<void>;
  /** Newest first, for the admin panel; `search` matches the id or the name's start. */
  list(options: { search?: string; limit: number; skip: number }): Promise<{ licenses: LicenseRecord[]; total: number }>;
  /** Newest first. */
  payments(options: { license?: string; from?: Date; before?: Date; limit: number }): Promise<PaymentRecord[]>;
  /** A budget window an admin gave by hand, or a trial, without a payment. */
  grant(license: string, window: Pick<GrantRecord, "budget" | "starts" | "ends" | "trial" | "cap" | "tier" | "topup">): Promise<GrantRecord>;
  moveEnd(grantId: string, ends: Date): Promise<void>;
  /** How many licenses stopped renewal since a time. */
  stoppedSince(from: Date): Promise<number>;
  /** Deletes a license and its budget windows; its payments stay as the record of money that moved. */
  remove(id: string): Promise<boolean>;
  /**
   * Ties a Solo license to [player] unless it has one: true when the license is that player's now, false when another
   * player has it. Atomic, so two first questions at once can't both win.
   */
  bind(id: string, player: string, at: Date): Promise<boolean>;
}

const id = () => crypto.randomUUID().replace(/-/g, "");

/** A license's budget windows: its own, and the trial it shares with a server it was recognised as (since 7.0). */
export const windowsOf = async (store: LicenseStore, license: Pick<LicenseRecord, "id" | "trial_grant">): Promise<GrantRecord[]> => {
  const own = await store.grants(license.id);
  if (!license.trial_grant || own.some((g) => g.id === license.trial_grant)) return own;
  const shared = await store.grantById(license.trial_grant);
  return shared ? [...own, shared] : own;
};

const grantRecord = (g: GrantRecord): GrantRecord => ({
  id: g.id,
  license: g.license,
  payment: g.payment,
  budget: g.budget,
  spent: g.spent,
  starts: g.starts,
  ends: g.ends,
  ...(g.trial ? { trial: true } : {}),
  ...(g.tier ? { tier: g.tier } : {}),
  ...(g.bonus_from?.length ? { bonus_from: [...g.bonus_from] } : {}),
  ...(g.bonus_worth?.length ? { bonus_worth: g.bonus_worth.map((w) => ({ currency: w.currency, amount: w.amount, usd: w.usd })) } : {}),
  ...(g.topup ? { topup: true } : {}),
  ...(g.cap !== undefined && g.cap !== null ? { cap: g.cap, period: g.period ?? 0, period_spent: g.period_spent ?? 0 } : {}),
});

export const mongoLicenses: LicenseStore = {
  async create(license) {
    await LicenseModel.create(license);
  },
  async get(licenseId) {
    return LicenseModel.findOne({ id: licenseId }).lean<LicenseRecord>();
  },
  async update(licenseId, patch) {
    // Mongoose drops undefined from $set, so a field set to undefined (unblock, resume, revoke) is unset instead.
    const entries = Object.entries(patch);
    const set = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
    const unset = Object.fromEntries(entries.filter(([, value]) => value === undefined).map(([key]) => [key, 1]));
    await LicenseModel.updateOne({ id: licenseId }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
  },
  async byClaim(claimHash, now) {
    return LicenseModel.findOne({ claim_hash: claimHash, claim_expires: { $gt: now } }, { _id: 0, __v: 0 }).lean<LicenseRecord>();
  },
  async withLimits() {
    return LicenseModel.find({ limits: { $exists: true } }, { _id: 0, id: 1, limits: 1 }).lean<Array<Pick<LicenseRecord, "id" | "limits">>>();
  },
  async byPayerEmail(email) {
    const exact = email.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return LicenseModel.find({ payer_email: { $regex: `^${exact}$`, $options: "i" } }, { _id: 0, __v: 0 }).limit(20).lean<LicenseRecord[]>();
  },
  async transfer(from, to) {
    await PaymentModel.updateMany({ license: from, refunded_at: { $exists: false } }, { $set: { license: to } });
    await GrantModel.updateMany({ license: from, trial: { $ne: true } }, { $set: { license: to } });
  },
  async movedBy(userId, from) {
    return LicenseModel.countDocuments({ moved_by: userId, moved_at: { $gte: from } });
  },
  async movedFrom(id) {
    return (await LicenseModel.find({ moved_to: id }, { id: 1 }).sort({ moved_at: 1 }).limit(100).lean<Array<{ id: string }>>()).map((l) => l.id);
  },
  async renewingPlans() {
    const charges = await LicenseModel.distinct("subscription_charge_id", { renews: true, subscription_charge_id: { $exists: true } });
    return charges.length ? ((await PaymentModel.distinct("plan", { charge_id: { $in: charges } })) as string[]) : [];
  },
  async ofTelegram(userId) {
    return LicenseModel.find({ telegram_user_id: userId }).sort({ created_at: 1 }).lean<LicenseRecord[]>();
  },
  async handoversDue(before) {
    return LicenseModel.find({ "handover.at": { $lte: before } }, { _id: 0, __v: 0 }).sort({ "handover.at": 1 }).limit(100).lean<LicenseRecord[]>();
  },
  async grants(license) {
    return (await GrantModel.find({ license }).lean<GrantRecord[]>()).map(grantRecord);
  },
  async grantById(grantId) {
    const grant = await GrantModel.findOne({ id: grantId }).lean<GrantRecord>();
    return grant ? grantRecord(grant) : null;
  },
  async trialGrants(from) {
    return (await GrantModel.find({ trial: true, starts: { $gte: from } }).lean<GrantRecord[]>()).map(grantRecord);
  },
  async endingGrants(from, to) {
    const query = { ends: { $gte: from, $lt: to }, payment: { $exists: true }, trial: { $ne: true }, topup: { $ne: true } };
    return (await GrantModel.find(query).sort({ ends: 1 }).limit(500).lean<GrantRecord[]>()).map(grantRecord);
  },
  async pay(payment, grants) {
    try {
      await PaymentModel.create({ ...payment, granted: false });
    } catch (error) {
      // The unique charge id: Telegram delivered this payment twice.
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    // One delivery claims the grants, even when two arrive at once; one that failed halfway lets the next try again.
    const claimed = await PaymentModel.findOneAndUpdate(
      { charge_id: payment.charge_id, granted: { $ne: true }, refunded_at: { $exists: false } },
      { $set: { granted: true } },
    ).lean<PaymentRecord>();
    // A payment from before 6.36 has no mark, only its grants.
    if (!claimed || (await GrantModel.exists({ payment: payment.charge_id }))) return false;
    try {
      await GrantModel.insertMany(grants.map((g) => ({ ...g, id: id(), license: payment.license, payment: payment.charge_id, spent: 0 })));
    } catch (error) {
      await PaymentModel.updateOne({ charge_id: payment.charge_id }, { $set: { granted: false } });
      throw error;
    }
    return true;
  },
  async payment(chargeId) {
    return PaymentModel.findOne({ charge_id: chargeId }).lean<PaymentRecord>();
  },
  async bySubscription(subscription) {
    return PaymentModel.findOne({ subscription }, { _id: 0, __v: 0 }).sort({ at: 1 }).lean<PaymentRecord>();
  },
  async refund(chargeId, at) {
    const payment = await PaymentModel.findOneAndUpdate(
      { charge_id: chargeId, refunded_at: { $exists: false } },
      { $set: { refunded_at: at } },
      { returnDocument: "after" },
    ).lean<PaymentRecord>();
    // A switch's bonus that this payment's worth bought goes with it.
    if (payment) await GrantModel.deleteMany({ $or: [{ payment: chargeId }, { bonus_from: chargeId }] });
    return payment;
  },
  async charge(grantId, usd, period) {
    if (period === undefined) return void (await GrantModel.updateOne({ id: grantId }, { $inc: { spent: usd } }));
    // One update, so two charges at once never lose each other: a new period starts its count from this charge.
    await GrantModel.updateOne({ id: grantId }, [
      {
        $set: {
          spent: { $add: ["$spent", usd] },
          // The same 30 days add up, newer ones start over, and a late charge for earlier ones leaves the count alone.
          period_spent: {
            $switch: {
              branches: [
                { case: { $eq: [{ $ifNull: ["$period", 0] }, period] }, then: { $add: [{ $ifNull: ["$period_spent", 0] }, usd] } },
                { case: { $lt: [{ $ifNull: ["$period", 0] }, period] }, then: usd },
              ],
              default: { $ifNull: ["$period_spent", 0] },
            },
          },
          period: { $max: [{ $ifNull: ["$period", 0] }, period] },
        },
      },
    ], { updatePipeline: true });
  },
  async list({ search, limit, skip }) {
    const filter = search ? { $or: [{ id: search }, { name: { $regex: `^${search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, $options: "i" } }] } : {};
    const [licenses, total] = await Promise.all([
      LicenseModel.find(filter, { _id: 0, __v: 0 }).sort({ created_at: -1 }).skip(skip).limit(limit).lean<LicenseRecord[]>(),
      LicenseModel.countDocuments(filter),
    ]);
    return { licenses, total };
  },
  async payments({ license, from, before, limit }) {
    const at = { ...(from ? { $gte: from } : {}), ...(before ? { $lt: before } : {}) };
    return PaymentModel.find({ ...(license ? { license } : {}), ...(from || before ? { at } : {}) }, { _id: 0, __v: 0 })
      .sort({ at: -1 })
      .limit(limit)
      .lean<PaymentRecord[]>();
  },
  async grant(license, window) {
    const grant: GrantRecord = grantRecord({ ...window, id: id(), license, spent: 0 });
    await GrantModel.create(grant);
    return grant;
  },
  async moveEnd(grantId, ends) {
    await GrantModel.updateOne({ id: grantId }, { $set: { ends } });
  },
  async stoppedSince(from) {
    return LicenseModel.countDocuments({ stopped_at: { $gte: from } });
  },
  async remove(licenseId) {
    const { deletedCount } = await LicenseModel.deleteOne({ id: licenseId });
    await GrantModel.deleteMany({ license: licenseId });
    return deletedCount > 0;
  },
  async bind(licenseId, player, at) {
    const bound = await LicenseModel.findOneAndUpdate(
      { id: licenseId, $or: [{ player: { $exists: false } }, { player }] },
      { $set: { player } },
      { returnDocument: "before" },
    ).lean<LicenseRecord>();
    if (!bound) return false;
    if (!bound.player) await LicenseModel.updateOne({ id: licenseId }, { $set: { player_bound_at: at } });
    return true;
  },
};

/** For tests and local runs without MongoDB. */
export const memoryLicenses = (): LicenseStore => {
  const licenses = new Map<string, LicenseRecord>();
  const grants: GrantRecord[] = [];
  const payments = new Map<string, PaymentRecord>();
  return {
    async create(license) {
      licenses.set(license.id, { ...license });
    },
    async get(licenseId) {
      const license = licenses.get(licenseId);
      return license ? { ...license } : null;
    },
    async update(licenseId, patch) {
      const license = licenses.get(licenseId);
      if (license) licenses.set(licenseId, { ...license, ...patch });
    },
    async byClaim(claimHash, now) {
      const license = [...licenses.values()].find((l) => l.claim_hash === claimHash && l.claim_expires && l.claim_expires > now);
      return license ? { ...license } : null;
    },
    async withLimits() {
      return [...licenses.values()].filter((l) => l.limits).map((l) => ({ id: l.id, limits: { ...l.limits } }));
    },
    async byPayerEmail(email) {
      const wanted = email.trim().toLowerCase();
      return [...licenses.values()].filter((l) => l.payer_email?.toLowerCase() === wanted).map((l) => ({ ...l }));
    },
    async transfer(from, to) {
      for (const payment of payments.values()) if (payment.license === from && !payment.refunded_at) payment.license = to;
      for (const grant of grants) if (grant.license === from && !grant.trial) grant.license = to;
    },
    async movedBy(userId, from) {
      return [...licenses.values()].filter((l) => l.moved_by === userId && l.moved_at && l.moved_at >= from).length;
    },
    async movedFrom(id) {
      return [...licenses.values()].filter((l) => l.moved_to === id).sort((a, b) => (a.moved_at?.getTime() ?? 0) - (b.moved_at?.getTime() ?? 0)).map((l) => l.id);
    },
    async renewingPlans() {
      const charges = new Set([...licenses.values()].filter((l) => l.renews && l.subscription_charge_id).map((l) => l.subscription_charge_id));
      return [...new Set([...payments.values()].filter((p) => charges.has(p.charge_id)).map((p) => p.plan))];
    },
    async ofTelegram(userId) {
      return [...licenses.values()].filter((l) => l.telegram_user_id === userId).map((l) => ({ ...l }));
    },
    async handoversDue(before) {
      return [...licenses.values()].filter((l) => l.handover && l.handover.at <= before).map((l) => ({ ...l }));
    },
    async grants(license) {
      return grants.filter((g) => g.license === license).map((g) => ({ ...g }));
    },
    async grantById(grantId) {
      const grant = grants.find((g) => g.id === grantId);
      return grant ? { ...grant } : null;
    },
    async trialGrants(from) {
      return grants.filter((g) => g.trial && g.starts >= from).map((g) => ({ ...g }));
    },
    async endingGrants(from, to) {
      return grants
        .filter((g) => g.payment && !g.trial && !g.topup && g.ends >= from && g.ends < to)
        .sort((a, b) => a.ends.getTime() - b.ends.getTime())
        .slice(0, 500)
        .map((g) => ({ ...g }));
    },
    async pay(payment, windows) {
      const known = payments.get(payment.charge_id);
      // A payment counts once, the ones that open no window too (a card subscription's change of product).
      if (known) return false;
      payments.set(payment.charge_id, { ...payment });
      for (const w of windows) grants.push({ ...w, id: id(), license: payment.license, payment: payment.charge_id, spent: 0 });
      return true;
    },
    async payment(chargeId) {
      const payment = payments.get(chargeId);
      return payment ? { ...payment } : null;
    },
    async bySubscription(subscription) {
      const first = [...payments.values()].filter((p) => p.subscription === subscription).sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      return first ? { ...first } : null;
    },
    async refund(chargeId, at) {
      const payment = payments.get(chargeId);
      if (!payment || payment.refunded_at) return null;
      payment.refunded_at = at;
      for (let i = grants.length - 1; i >= 0; i--) if (grants[i].payment === chargeId || grants[i].bonus_from?.includes(chargeId)) grants.splice(i, 1);
      return { ...payment };
    },
    async charge(grantId, usd, period) {
      const grant = grants.find((g) => g.id === grantId);
      if (!grant) return;
      grant.spent += usd;
      if (period === undefined) return;
      const current = grant.period ?? 0;
      if (current === period) grant.period_spent = (grant.period_spent ?? 0) + usd;
      else if (current < period) grant.period_spent = usd;
      grant.period = Math.max(current, period);
    },
    async list({ search, limit, skip }) {
      const found = [...licenses.values()]
        .filter((l) => !search || l.id === search || l.name?.toLowerCase().startsWith(search.toLowerCase()))
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
      return { licenses: found.slice(skip, skip + limit).map((l) => ({ ...l })), total: found.length };
    },
    async payments({ license, from, before, limit }) {
      return [...payments.values()]
        .filter((p) => (!license || p.license === license) && (!from || p.at >= from) && (!before || p.at < before))
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, limit)
        .map((p) => ({ ...p }));
    },
    async grant(license, window) {
      const grant: GrantRecord = grantRecord({ ...window, id: id(), license, spent: 0 });
      grants.push(grant);
      return { ...grant };
    },
    async moveEnd(grantId, ends) {
      const grant = grants.find((g) => g.id === grantId);
      if (grant) grant.ends = ends;
    },
    async stoppedSince(from) {
      return [...licenses.values()].filter((l) => l.stopped_at && l.stopped_at >= from).length;
    },
    async remove(licenseId) {
      for (let i = grants.length - 1; i >= 0; i--) if (grants[i].license === licenseId) grants.splice(i, 1);
      return licenses.delete(licenseId);
    },
    async bind(licenseId, player, at) {
      const license = licenses.get(licenseId);
      if (!license) return false;
      if (license.player) return license.player === player;
      licenses.set(licenseId, { ...license, player, player_bound_at: at });
      return true;
    },
  };
};
