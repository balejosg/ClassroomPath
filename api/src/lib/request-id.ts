import type { Request, RequestHandler, Response } from 'express';
import { nanoid } from 'nanoid';

export const REQUEST_ID_HEADER = 'X-Request-ID';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

// The id is always ours: an inbound X-Request-ID is caller text and must not reach the log.
export const requestIdMiddleware: RequestHandler = (req, res, next) => {
  const requestId = nanoid();
  req.requestId = requestId;
  req.headers['x-request-id'] = requestId;
  res.setHeader(REQUEST_ID_HEADER, requestId);
  next();
};

export function getRequestId(
  req: Pick<Request, 'headers' | 'requestId'>,
  _res?: Pick<Response, 'locals'>
): string {
  return (req.requestId ??= nanoid());
}

export const assignRequestId = requestIdMiddleware;
