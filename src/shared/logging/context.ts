import { trace } from "@opentelemetry/api";
import { Logger, ILogObj } from "tslog";

/** The trace a line belongs to, so Grafana goes from a log line in Loki to its trace in Tempo. */
const traced = (message: string) => {
  const span = trace.getActiveSpan()?.spanContext();
  return span && span.traceFlags & 1 ? `${message} trace_id=${span.traceId}` : message;
};

const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
type Level = (typeof LEVELS)[number];

/** LOG_LEVEL and LOG_FORMAT (since 6.37), set once at start; until then every line from info up, as text. */
const output = { least: 2, json: false };

export const configureLog = (level: string, format: string) => {
  const at = LEVELS.indexOf(level as Level);
  output.least = at >= 0 ? at : 2;
  output.json = format === "json";
};

const detail = (arg: unknown) => (arg instanceof Error ? (arg.stack ?? arg.message) : typeof arg === "string" ? arg : (() => {
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
})());

const emit = (level: Level, message: string, args: unknown[]) => {
  if (LEVELS.indexOf(level) < output.least) return;
  if (!output.json) return console.log(`[${level.toUpperCase()}] ${traced(message)}`, ...args);
  const span = trace.getActiveSpan()?.spanContext();
  console.log(
    JSON.stringify({
      time: new Date().toISOString(),
      level,
      message,
      ...(span && span.traceFlags & 1 ? { trace_id: span.traceId } : {}),
      ...(args.length ? { detail: args.map(detail).join(" ") } : {}),
    }),
  );
};

export class ContextLogger<T extends ILogObj = ILogObj> {
  private readonly baseLogger: Logger<T>;
  private readonly context: Record<string, any>;

  constructor(baseLogger: Logger<T>, context: Record<string, any> = {}) {
    this.baseLogger = baseLogger;
    this.context = context;
  }

  with(key: string, value: any): ContextLogger<T> {
    return new ContextLogger(this.baseLogger, { ...this.context, [key]: value });
  }

  info(message: string, ...args: any[]) {
    emit("info", message, args);
  }

  warn(message: string, ...args: any[]) {
    emit("warn", message, args);
  }

  error(message: string, ...args: any[]) {
    emit("error", message, args);
  }

  debug(message: string, ...args: any[]) {
    emit("debug", message, args);
  }

  fatal(message: string, ...args: any[]) {
    emit("fatal", message, args);
  }

  trace(message: string, ...args: any[]) {
    emit("trace", message, args);
  }
}
