import { Schema, model } from "mongoose";

/** How long a fingerprint stays: a server that had a trial is known for a year. */
export const PRINT_DAYS = 365;

/**
 * What a server looked like when it got or joined a trial, so a new license of the same server shares that trial
 * instead of starting another. The address only as an HMAC; the name and MOTD normalised, never as the server sent them.
 */
export interface PrintDocument {
  license: string;
  /** The trial budget this server ran on. */
  grant: string;
  /** HMAC of the IPv4 address, or of the IPv6 /64, under a key derived from SECRETS_KEY. */
  address?: string;
  name?: string;
  motd?: string;
  max_players?: number;
  at: Date;
}

const schema = new Schema<PrintDocument>(
  {
    license: { type: String, required: true, index: true },
    grant: { type: String, required: true },
    address: { type: String, index: { sparse: true } },
    name: String,
    motd: String,
    max_players: Number,
    at: { type: Date, required: true },
  },
  { versionKey: false },
);

schema.index({ at: 1 }, { expireAfterSeconds: PRINT_DAYS * 86_400 });

export const PrintModel = model<PrintDocument>("TrialPrint", schema, "trial_prints");
