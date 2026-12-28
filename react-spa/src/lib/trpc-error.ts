export type TrpcErrorMessageMap = Record<string, string>;

export function getTrpcErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;

  const trpcError = error as {
    data?: { code?: unknown };
    shape?: { data?: { code?: unknown } };
  };

  const code = trpcError.data?.code || trpcError.shape?.data?.code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

export function getTrpcErrorMessage(
  error: unknown,
  messages: TrpcErrorMessageMap,
  fallbackMessage: string
): string {
  const code = getTrpcErrorCode(error);
  if (!code || !Object.prototype.hasOwnProperty.call(messages, code)) {
    return fallbackMessage;
  }

  return messages[code] || fallbackMessage;
}
