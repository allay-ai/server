import { WebhookEventModel } from "../../entities/webhook/webhook.model";

/**
 * Webhook deliveries the backend has handled (since 7.0, for Polar). A delivery is marked once it's handled, so one
 * that failed comes again; what it does is idempotent too, so two copies at once only book once.
 */
export interface WebhookLog {
  seen(id: string): Promise<boolean>;
  mark(id: string, at: Date): Promise<void>;
  /** Forgets a mark: an event that undid one Polar sent before (since TASK-11). */
  forget(id: string): Promise<void>;
}

export const mongoWebhooks: WebhookLog = {
  async seen(id) {
    return !!(await WebhookEventModel.exists({ id }));
  },
  async mark(id, at) {
    await WebhookEventModel.updateOne({ id }, { $setOnInsert: { id, at } }, { upsert: true });
  },
  async forget(id) {
    await WebhookEventModel.deleteOne({ id });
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
    async forget(id) {
      seen.delete(id);
    },
  };
};
