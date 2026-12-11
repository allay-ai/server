import { PRINT_DAYS, type PrintDocument, PrintModel } from "../../entities/trial/print.model";

export type PrintRecord = PrintDocument;

/** Fingerprints of servers that had a trial. Reads skip expired ones; the TTL index only collects them. */
export interface PrintStore {
  add(print: PrintRecord): Promise<void>;
  /** The newest fingerprint from this address hash, if any. */
  byAddress(address: string, now: Date): Promise<PrintRecord | null>;
  /** Every fingerprint with a name or a MOTD, for scoring. */
  scored(now: Date): Promise<PrintRecord[]>;
  /** A license's own fingerprints, for its page in the panel. */
  of(license: string, now: Date): Promise<PrintRecord[]>;
  /** Goes with the license. */
  remove(license: string): Promise<number>;
}

const since = (now: Date) => new Date(now.getTime() - PRINT_DAYS * 86_400_000);

const PROJECTION = { _id: 0 };

export const mongoPrints: PrintStore = {
  async add(print) {
    await PrintModel.create(print);
  },
  async byAddress(address, now) {
    return PrintModel.findOne({ address, at: { $gt: since(now) } }, PROJECTION).sort({ at: -1 }).lean<PrintRecord>();
  },
  async scored(now) {
    return PrintModel.find({ at: { $gt: since(now) }, $or: [{ name: { $exists: true } }, { motd: { $exists: true } }] }, PROJECTION)
      .sort({ at: -1 })
      .lean<PrintRecord[]>();
  },
  async of(license, now) {
    return PrintModel.find({ license, at: { $gt: since(now) } }, PROJECTION).sort({ at: -1 }).lean<PrintRecord[]>();
  },
  async remove(license) {
    return (await PrintModel.deleteMany({ license })).deletedCount;
  },
};

/** For tests and local runs without MongoDB. */
export const memoryPrints = (): PrintStore & { all: PrintRecord[] } => {
  const all: PrintRecord[] = [];
  const live = (now: Date) => all.filter((p) => p.at > since(now)).sort((a, b) => b.at.getTime() - a.at.getTime());
  return {
    all,
    async add(print) {
      all.push({ ...print });
    },
    async byAddress(address, now) {
      const found = live(now).find((p) => p.address === address);
      return found ? { ...found } : null;
    },
    async scored(now) {
      return live(now)
        .filter((p) => p.name || p.motd)
        .map((p) => ({ ...p }));
    },
    async of(license, now) {
      return live(now)
        .filter((p) => p.license === license)
        .map((p) => ({ ...p }));
    },
    async remove(license) {
      let removed = 0;
      for (let i = all.length - 1; i >= 0; i--) {
        if (all[i].license !== license) continue;
        all.splice(i, 1);
        removed++;
      }
      return removed;
    },
  };
};
