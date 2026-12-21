import type { Usage } from "./agent.types";

/** Every event the v2 stream sends; see https://github.com/allay-ai/server/wiki/Plugin-protocol. */
export type ChatEvent =
  | { event: "start"; data: { run_id: string; model: string } }
  /** Since 7.0 (TASK-16): the question waits for a place in its server's line, [position] counting from 1; `start` follows once it runs. */
  | { event: "queued"; data: { run_id: string; position: number } }
  | { event: "reasoning"; data: { delta: string } }
  | { event: "tool_call"; data: { call_id: string; name: string; args: unknown } }
  | {
      event: "tool_status";
      data: {
        call_id: string;
        name: string;
        kind: "client" | "server";
        state: "started" | "finished" | "failed";
        args?: unknown;
        summary?: string;
        /** The summary as a key and values, so the plugin can say it in the player's language. */
        summary_key?: string;
        summary_values?: Record<string, string | number>;
      };
    }
  | { event: "text"; data: { delta: string } }
  | { event: "commands"; data: { is_sequence: boolean; commands: string[] } }
  | { event: "usage"; data: Usage }
  | { event: "done"; data: { answer: string; duration_ms: number; quota?: { used_percent: number; trial: boolean } } }
  | { event: "error"; data: { code: string; message: string; retry_after?: number } };

export type Emit = (event: ChatEvent) => void;

/** A server tool's summary: English text for old plugins, and a key with values the plugin's language files know. */
export interface Summary {
  text: string;
  key?: string;
  values?: Record<string, string | number>;
}

export const summaryFields = (summary?: Summary) =>
  summary
    ? { summary: summary.text, ...(summary.key ? { summary_key: summary.key } : {}), ...(summary.values ? { summary_values: summary.values } : {}) }
    : {};

/** Discards events, for v1 requests that answer in one piece. */
export const silent: Emit = () => {};
