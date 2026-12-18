import { Schema, model } from "mongoose";
import { PANEL_ROLES, type PanelRole } from "./panel-links";

/** Who a panel session belongs to; the account itself is read on every request, so a new role applies at once. */
export interface AdminSession {
  username: string;
  created_at: string;
  /** A server panel's session (since 7.0): the tenant it shows and its role; an admin's session has neither. */
  tenant?: string;
  role?: PanelRole;
  /** When it ends unless it's used again; never past `until`. */
  expires_at: string;
}

/** What a server panel's session adds to an admin's: whose it is, what it may do, and the latest it may last. */
export interface PanelFields {
  tenant: string;
  role: PanelRole;
  until: Date;
}

/**
 * Panel sessions by a random id; only the id's digest is stored, so the database never holds a usable cookie. The
 * admin panel's and the server panel's live together in `admin_sessions` but never stand in for each other: `touch`
 * finds one kind only.
 */
export interface SessionStore {
  create(username: string, ttlSeconds: number, panel?: PanelFields): Promise<string>;
  /** The session, its lifetime renewed up to its `until`, or null; [panel] says which kind to look for. */
  touch(id: string, ttlSeconds: number, panel?: boolean): Promise<AdminSession | null>;
  remove(id: string): Promise<void>;
  /** Signs an account out everywhere: after a new password, a new role, or deletion. */
  removeAll(username: string): Promise<void>;
  /** Ends every server panel session of [tenant]: “Sign out everywhere”, a block, a deletion. Says how many. */
  removeTenant(tenant: string): Promise<number>;
  /** The live server panel sessions of [tenant], newest first, [current] (a cookie's id) marked (since 7.0). */
  ofTenant(tenant: string, current?: string): Promise<Array<AdminSession & { current: boolean }>>;
}

const digest = (id: string) => new Bun.CryptoHasher("sha256").update(id).digest("hex");
const newId = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

interface SessionDoc {
  hash: string;
  username: string;
  created_at: Date;
  expires_at: Date;
  tenant?: string;
  role?: PanelRole;
  until?: Date;
}

const schema = new Schema<SessionDoc>({
  hash: { type: String, required: true, unique: true },
  username: { type: String, required: true, index: true },
  created_at: { type: Date, required: true },
  expires_at: { type: Date, required: true },
  tenant: { type: String, index: { sparse: true } },
  role: { type: String, enum: PANEL_ROLES },
  until: Date,
});
// Only garbage collection: the monitor runs about once a minute, so touch checks expires_at itself.
schema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

export const AdminSessionModel = model<SessionDoc>("AdminSession", schema, "admin_sessions");

/** The renewed end: [ttl] from now, but never past the session's `until`. */
const renewed = (at: number, ttl: number, until?: Date) => new Date(Math.min(at + ttl * 1000, until?.getTime() ?? Number.POSITIVE_INFINITY));

const viewOf = (doc: Pick<SessionDoc, "username" | "created_at" | "tenant" | "role">, expires: Date): AdminSession => ({
  username: doc.username,
  created_at: doc.created_at.toISOString(),
  ...(doc.tenant ? { tenant: doc.tenant, role: doc.role } : {}),
  expires_at: expires.toISOString(),
});

/** Panel sessions in MongoDB, exact to the second: an expired one never renews, and a touch that meets it deletes it. */
export const mongoSessions = (now: () => number = Date.now): SessionStore => {
  const sessions = () => AdminSessionModel.collection;
  return {
    async create(username, ttl, panel) {
      const id = newId();
      const at = new Date(now());
      await sessions().insertOne({
        hash: digest(id),
        username,
        created_at: at,
        expires_at: renewed(at.getTime(), ttl, panel?.until),
        ...(panel ? { tenant: panel.tenant, role: panel.role, until: panel.until } : {}),
      });
      return id;
    },
    async touch(id, ttl, panel = false) {
      const hash = digest(id);
      const at = now();
      const fresh = new Date(at + ttl * 1000);
      const doc = await sessions().findOneAndUpdate(
        { hash, expires_at: { $gt: new Date(at) }, tenant: { $exists: panel } },
        [{ $set: { expires_at: { $min: [fresh, { $ifNull: ["$until", fresh] }] } } }],
      );
      if (!doc) {
        void sessions().deleteOne({ hash, expires_at: { $lte: new Date(at) } }).catch(() => {});
        return null;
      }
      return viewOf(doc as unknown as SessionDoc, renewed(at, ttl, doc.until as Date | undefined));
    },
    async remove(id) {
      await sessions().deleteOne({ hash: digest(id) });
    },
    async removeAll(username) {
      await sessions().deleteMany({ username });
    },
    async removeTenant(tenant) {
      return (await sessions().deleteMany({ tenant })).deletedCount;
    },
    async ofTenant(tenant, current) {
      const docs = await sessions().find<SessionDoc>({ tenant, expires_at: { $gt: new Date(now()) } }).sort({ created_at: -1 }).limit(100).toArray();
      const mine = current ? digest(current) : undefined;
      return docs.map((doc) => ({ ...viewOf(doc, doc.expires_at), current: doc.hash === mine }));
    },
  };
};

/** For tests: same rules, by the same clock. */
export const memorySessions = (now: () => number = Date.now): SessionStore => {
  const sessions = new Map<string, Omit<SessionDoc, "hash">>();
  return {
    async create(username, ttl, panel) {
      const id = newId();
      sessions.set(digest(id), {
        username,
        created_at: new Date(now()),
        expires_at: renewed(now(), ttl, panel?.until),
        ...(panel ? { tenant: panel.tenant, role: panel.role, until: panel.until } : {}),
      });
      return id;
    },
    async touch(id, ttl, panel = false) {
      const session = sessions.get(digest(id));
      if (!session || session.expires_at.getTime() <= now()) {
        sessions.delete(digest(id));
        return null;
      }
      if (!!session.tenant !== panel) return null;
      session.expires_at = renewed(now(), ttl, session.until);
      return viewOf(session, session.expires_at);
    },
    async remove(id) {
      sessions.delete(digest(id));
    },
    async removeAll(username) {
      for (const [hash, session] of sessions) if (session.username === username) sessions.delete(hash);
    },
    async removeTenant(tenant) {
      let removed = 0;
      for (const [hash, session] of sessions) if (session.tenant === tenant && sessions.delete(hash)) removed++;
      return removed;
    },
    async ofTenant(tenant, current) {
      const mine = current ? digest(current) : undefined;
      return [...sessions]
        .filter(([, s]) => s.tenant === tenant && s.expires_at.getTime() > now())
        .sort(([, a], [, b]) => b.created_at.getTime() - a.created_at.getTime())
        .map(([hash, s]) => ({ ...viewOf(s, s.expires_at), current: hash === mine }));
    },
  };
};
