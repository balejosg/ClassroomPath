// gateway-errors.ts
// Owns: GatewayErrorCode type, createGatewayErrorBody, isPayloadTooLargeError,
//       getUnreadableRequestStatus, createGatewayErrorMiddleware.
// Must NOT own: CSP/header logic (gateway-headers.ts), rate-limit rules or
//       middleware (gateway-rate-limits.ts).

import { annotateRequestLog } from '../openpath/request-log.js';
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';

import { errorOrigin, logger } from './logger.js';
import { getRequestId } from './request-id.js';
import { getClientIp } from './http-request-meta.js';

export type GatewayErrorCode =
  | 'BAD_REQUEST'
  | 'FORBIDDEN'
  | 'INTERNAL_SERVER_ERROR'
  | 'PAYLOAD_TOO_LARGE'
  | 'TOO_MANY_REQUESTS';

export function createGatewayErrorBody(
  code: GatewayErrorCode,
  message: string,
  data: Record<string, unknown> = {}
): {
  error: {
    message: string;
    code: GatewayErrorCode;
    data: { code: GatewayErrorCode } & Record<string, unknown>;
  };
} {
  return {
    error: {
      message,
      code,
      data: {
        code,
        ...data,
      },
    },
  };
}

export function isPayloadTooLargeError(
  error: unknown
): error is { status?: number; statusCode?: number; type?: string } {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const candidate = error as { status?: number; statusCode?: number; type?: string };
  return (
    candidate.status === 413 ||
    candidate.statusCode === 413 ||
    candidate.type === 'entity.too.large'
  );
}

/** Status of a request the gateway cannot read, or undefined for any other error. */
export function getUnreadableRequestStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }

  if (isPayloadTooLargeError(error)) {
    return undefined;
  }

  const candidate = error as { status?: unknown; expose?: unknown; type?: unknown };
  if (
    typeof candidate.status === 'number' &&
    Number.isInteger(candidate.status) &&
    candidate.status >= 400 &&
    candidate.status <= 499 &&
    candidate.expose === true
  ) {
    return candidate.status;
  }

  if (error instanceof URIError && candidate.status === 400) {
    return 400;
  }

  return undefined;
}

export function createGatewayErrorMiddleware(): ErrorRequestHandler {
  return (error: unknown, req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
      next(error);
      return;
    }

    if (isPayloadTooLargeError(error)) {
      next(error);
      return;
    }

    const requestId = getRequestId(req);
    const unreadableStatus = getUnreadableRequestStatus(error);

    if (unreadableStatus !== undefined) {
      const type = (error as { type?: unknown }).type;
      logger.request(requestId).warn('Rejected unreadable request', {
        method: req.method,
        path: req.originalUrl || req.url,
        ip: getClientIp(req),
        ...(typeof type === 'string' ? { type } : {}),
      });

      res.status(unreadableStatus).json(
        createGatewayErrorBody('BAD_REQUEST', 'Unreadable request', {
          requestId,
        })
      );
      return;
    }

    const origin = errorOrigin(error);
    annotateRequestLog(origin);
    logger.request(requestId).error('Unhandled gateway error', {
      method: req.method,
      path: req.originalUrl || req.url,
      ip: getClientIp(req),
      ...origin,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });

    res.status(500).json(
      createGatewayErrorBody('INTERNAL_SERVER_ERROR', 'Internal server error', {
        requestId,
      })
    );
  };
}
