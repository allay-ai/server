import { WebhookEventModel } from "../../entities/webhook/webhook.model";

/**
 * Webhook deliveries the backend has handled (since 6.37, for Polar). A delivery is marked once it's handled, so one
 * that failed comes again; what it does is idempotent too, so two copies at once only book once.
 */
export interface WebhookLog {
  seen(id: string): Promise<boolean>;
  mark(id: string, at: Date): Promise<void>;
}

export const mongoWebhooks: WebhookLog = {
  async seen(id) {
    return !!(await WebhookEventModel.exists({ id }));
  },
  async mark(id, at) {
    await WebhookEventModel.updateOne({ id }, { $setOnInsert: { id, at } }, { upsert: true });
  },
};

export const memoryWebhooks = (): WebhookLog => {
  const seen = new Set<string>();
  return {
    async seen(id) {
      return seen.has(id);
    },
    async mark(id) {
      seen.add(id);
    },
  };
};
