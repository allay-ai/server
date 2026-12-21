import { Schema, model } from "mongoose";

/**
 * What a server panel session may do (since 7.0, decision-2): `full` for `allay.admin`, `view` for `allay.panel.view`,
 * `payer` for whoever paid in Stars and opened it from the bot.
 */
export const PANEL_ROLES = ["full", "view", "payer"] as const;
export type PanelRole = (typeof PANEL_ROLES)[number];

/** A one-time link into a server's panel: whose tenant, which role, and who asked for it. */
export interface PanelLink {
  tenant: string;
  role: PanelRole;
  /** A player's pseudonym on the tenant, `console`, or `telegram`; never a name or an id. */
  issuer: string;
  expires_at: Date;
}

/** One-time links by the digest of their token: the database never holds a token that opens a panel. */
export interface PanelLinkStore {
  add(hash: string, link: PanelLink): Promise<void>;
  /** The link [hash] names while it's alive, used up by this read: a second read gets null. */
  take(hash: string, now: Date): Promise<PanelLink | null>;
}

interface LinkDoc extends PanelLink {
  hash: string;
}

const schema = new Schema<LinkDoc>({
  hash: { type: String, required: true, unique: true },
  tenant: { type: String, required: true },
  role: { type: String, required: true, enum: PANEL_ROLES },
  issuer: { type: String, required: true },
  expires_at: { type: Date, required: true },
});
// Only garbage collection: take checks expires_at itself.
schema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export const PanelLinkModel = model<LinkDoc>("PanelLink", schema, "panel_links");

const linkOf = (doc: Record<string, unknown>): PanelLink => ({
  tenant: doc.tenant as string,
  role: doc.role as PanelRole,
  issuer: doc.issuer as string,
  expires_at: doc.expires_at as Date,
});

export const mongoPanelLinks: PanelLinkStore = {
  async add(hash, link) {
    await PanelLinkModel.collection.insertOne({ hash, ...link });
  },
  async take(hash, now) {
    // One atomic read and delete: two tabs opening the same link at once get one session between them.
    const doc = await PanelLinkModel.collection.findOneAndDelete({ hash, expires_at: { $gt: now } });
    if (!doc) {
      void PanelLinkModel.collection.deleteOne({ hash, expires_at: { $lte: now } }).catch(() => {});
      return null;
    }
    return linkOf(doc);
  },
};

export const memoryPanelLinks = (): PanelLinkStore & { size(): number } => {
  const links = new Map<string, PanelLink>();
  return {
    size: () => links.size,
    async add(hash, link) {
      links.set(hash, { ...link });
    },
    async take(hash, now) {
      const link = links.get(hash);
      links.delete(hash);
      return link && link.expires_at > now ? link : null;
    },
  };
};
