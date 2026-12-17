import { Schema, model } from "mongoose";

/** A provider's webhook delivery the backend handled, by the provider's id for it, so a redelivery does nothing twice. */
export interface WebhookEventDocument {
  /** `<provider>:<delivery id>`, like `polar:msg_…`. */
  id: string;
  at: Date;
}

const webhookEventSchema = new Schema<WebhookEventDocument>({
  id: { type: String, required: true, unique: true },
  // Polar retries a delivery for about a day; a month covers its redeliveries by hand too.
  at: { type: Date, required: true, expires: 30 * 86_400 },
});

export const WebhookEventModel = model<WebhookEventDocument>("WebhookEvent", webhookEventSchema, "webhook_events");
