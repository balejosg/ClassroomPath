import { readReason, withReason } from '../openpath/request-log.js';
import { TRPCError } from '@trpc/server';
import type { TRPC_ERROR_CODE_KEY } from '@trpc/server/rpc';

import type { Reason } from './reasons.js';

/** A refusal whose cause shows on the request line. */
export function refusal(code: TRPC_ERROR_CODE_KEY, message: string, reason: Reason): TRPCError {
  return withReason(new TRPCError({ code, message }), reason);
}

/** For an error that replaces another one: the cause is still the one already found. */
export function keepReason(from: unknown, error: TRPCError): TRPCError {
  const reason = readReason(from);
  return reason === undefined ? error : withReason(error, reason);
}
