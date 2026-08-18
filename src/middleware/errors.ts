import { NextFunction, Request, Response } from 'express';
import { FieldIssue } from '../validation/schemas';

/**
 * Every deliberate failure in the app is an ApiError. Anything else reaching the
 * handler is a genuine bug, and only that case produces a 500.
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: FieldIssue[]
  ) {
    super(message);
    this.name = 'ApiError';
  }

  static badRequest(message: string, details?: FieldIssue[]): ApiError {
    return new ApiError(400, 'invalid_request', message, details);
  }

  static unauthorized(message = 'Missing or invalid API key'): ApiError {
    return new ApiError(401, 'unauthorized', message);
  }

  static forbidden(message: string): ApiError {
    return new ApiError(403, 'forbidden', message);
  }

  static notFound(message: string): ApiError {
    return new ApiError(404, 'not_found', message);
  }

  static payloadTooLarge(message: string): ApiError {
    return new ApiError(413, 'payload_too_large', message);
  }

  static tooManyRequests(message: string, retryAfterSeconds: number): ApiError {
    const err = new ApiError(429, 'rate_limited', message);
    (err as ApiError & { retryAfter?: number }).retryAfter = retryAfterSeconds;
    return err;
  }
}

export const notFoundHandler = (req: Request, res: Response): void => {
  res.status(404).json({
    ok: false,
    error: { code: 'not_found', message: `No route for ${req.method} ${req.path}` },
  });
};

export const errorHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  // express.json() rejects malformed JSON and oversized bodies before we see it.
  const raw = err as { type?: string; status?: number; message?: string };
  if (raw && raw.type === 'entity.too.large') {
    res.status(413).json({
      ok: false,
      error: { code: 'payload_too_large', message: 'Request body exceeds the allowed size' },
    });
    return;
  }
  if (raw && raw.type === 'entity.parse.failed') {
    res.status(400).json({
      ok: false,
      error: { code: 'invalid_json', message: 'Request body is not valid JSON' },
    });
    return;
  }

  if (err instanceof ApiError) {
    const retryAfter = (err as ApiError & { retryAfter?: number }).retryAfter;
    if (retryAfter) res.setHeader('Retry-After', String(retryAfter));
    res.status(err.status).json({
      ok: false,
      error: { code: err.code, message: err.message, details: err.details },
    });
    return;
  }

  console.error('[unhandled]', err);
  res.status(500).json({
    ok: false,
    error: { code: 'internal_error', message: 'Unexpected server error' },
  });
};
