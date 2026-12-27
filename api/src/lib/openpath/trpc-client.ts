import { TRPCError } from '@trpc/server';
import type { TRPC_ERROR_CODE_KEY } from '@trpc/server/rpc';

import { config } from '../../config.js';
import { refusal } from '../trpc-errors.js';
import { buildOpenPathHeaders, type OpenPathForwardRequest } from './headers.js';
import { mapUpstreamStatusToTrpcCode, readUpstreamErrorMessage } from './errors.js';
import { extractTrpcData } from './response.js';

export type UpstreamFailureMessage = string | ((status: number) => string);

export interface OpenPathTrpcCallOptions {
  procedure: string;
  req?: OpenPathForwardRequest;
  input?: unknown;
  method?: 'GET' | 'POST';
  token?: string | null;
  includeAuth?: boolean;
  defaultErrorCode: TRPC_ERROR_CODE_KEY;
  upstreamFailureMessage: UpstreamFailureMessage;
  unavailableMessage: string;
  unavailableCode?: TRPC_ERROR_CODE_KEY;
  mapStatusToCode?: (status: number, defaultCode: TRPC_ERROR_CODE_KEY) => TRPC_ERROR_CODE_KEY;
  fetchImpl?: typeof fetch;
}

export function openPathTrpcUrl(procedure: string): string {
  const base = config.openpathUrl.replace(/\/+$/, '');
  const cleaned = procedure.replace(/^\/trpc\//, '');
  return `${base}/trpc/${cleaned}`;
}

function resolveUpstreamFailureMessage(message: UpstreamFailureMessage, status: number): string {
  return typeof message === 'function' ? message(status) : message;
}

export async function callOpenPathTrpc(options: OpenPathTrpcCallOptions): Promise<unknown> {
  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    const method = options.method ?? (options.input === undefined ? 'GET' : 'POST');
    // tRPC queries only accept GET and carry their input in the query string;
    // mutations take a JSON body. OpenPath uses no transformer.
    const queryInput =
      method === 'GET' && options.input !== undefined
        ? `?input=${encodeURIComponent(JSON.stringify(options.input))}`
        : '';
    const response = await fetchImpl(`${openPathTrpcUrl(options.procedure)}${queryInput}`, {
      method,
      headers: buildOpenPathHeaders({
        req: options.req,
        includeAuth: options.includeAuth,
        token: options.token,
      }),
      ...(method === 'GET' || options.input === undefined
        ? {}
        : { body: JSON.stringify(options.input) }),
    });

    if (!response.ok) {
      const message = await readUpstreamErrorMessage(
        response,
        resolveUpstreamFailureMessage(options.upstreamFailureMessage, response.status)
      );
      const code = (options.mapStatusToCode ?? mapUpstreamStatusToTrpcCode)(
        response.status,
        options.defaultErrorCode
      );
      throw refusal(
        code,
        message,
        response.status < 500 ? 'upstream_refused' : 'upstream_unavailable'
      );
    }

    const body: unknown = await response.json();
    return extractTrpcData<unknown>(body) ?? body;
  } catch (error) {
    if (error instanceof TRPCError) {
      throw error;
    }

    throw refusal(
      options.unavailableCode ?? 'INTERNAL_SERVER_ERROR',
      options.unavailableMessage,
      'upstream_unavailable'
    );
  }
}
