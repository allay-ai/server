import { API_ERRORS, type ApiError, apierror } from "../types/errors";
import { logger } from "../logging/logger";

/** Reads a JSON body or reports INVALID_JSON; an empty body counts as invalid too. */
export const readJson = async (req: Request): Promise<{ ok: true; body: unknown } | { ok: false; error: ApiError }> => {
  try {
    return { ok: true, body: await req.json() };
  } catch (error) {
    // Bun's message quotes the token it choked on, which can be a word of a player's question: the name only.
    logger.warn(`Invalid JSON body: ${error instanceof Error ? error.name : "unreadable"}`);
    return { ok: false, error: apierror(API_ERRORS.INVALID_JSON) };
  }
};

/** v2 error shape; v1 handlers keep their own. */
export const jsonError = (error: ApiError): Response =>
  Response.json(
    {
      error: {
        code: error.code,
        message: error.message,
        ...(error.resets_at ? { resets_at: error.resets_at } : {}),
        ...(error.retry_after ? { retry_after: error.retry_after } : {}),
        ...(error.retry_at ? { retry_at: error.retry_at } : {}),
        ...(error.trial ? { trial: true } : {}),
        ...(error.problem ? { problem: error.problem } : {}),
      },
    },
    {
      status: error.statusCode ?? 500,
      headers: error.retry_after ? { "Retry-After": String(error.retry_after) } : undefined,
    },
  );
