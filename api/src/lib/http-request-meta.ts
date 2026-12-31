// The gateway is always reached through an internal proxy, so the real client is
// the first address outside these internal ranges, counted from the end of X-Forwarded-For.
export const TRUSTED_PROXY_RANGES = ['loopback', 'linklocal', 'uniquelocal'];

type ClientIpRequest = {
  ip?: string;
  socket: { remoteAddress?: string };
};

export function getClientIp(req: ClientIpRequest): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}
