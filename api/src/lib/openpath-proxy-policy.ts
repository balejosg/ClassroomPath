export interface OpenPathProxyRoutePolicy {
  method: 'get' | 'post' | 'use' | 'options';
  path: string;
  targetPath?: string;
  proxyTimeout?: number;
  timeout?: number;
}

export interface OpenPathProxyRewriteRule {
  publicPath: string;
  targetPath?: string;
  rewrite?: (reqUrl: string) => string | null;
}

export interface OpenPathProxyManifest {
  allowedTrpcProcedures: readonly string[];
  blockedPassthroughPrefixes: readonly string[];
  notFoundRoutes: readonly string[];
  proxyRoutes: readonly OpenPathProxyRoutePolicy[];
}

function encodeWildcardPath(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export const OPENPATH_PROXY_MANIFEST = {
  proxyRoutes: [
    {
      method: 'get',
      path: '/health',
    },
    {
      method: 'get',
      path: '/api/config',
    },
    {
      method: 'get',
      path: '/api/windows-offline-installer/download',
    },
    {
      method: 'get',
      path: '/api/extensions/firefox/openpath.xpi',
    },
    {
      method: 'use',
      path: '/api/extensions/chromium',
    },
    {
      method: 'use',
      path: '/api/enroll',
    },
    {
      method: 'post',
      path: '/api/requests/submit',
    },
    {
      method: 'options',
      path: '/api/requests/submit',
    },
    {
      method: 'use',
      path: '/api/requests/status',
    },
    {
      method: 'use',
      path: '/cp/api/requests/status',
    },
    {
      method: 'use',
      path: '/api/agent/windows',
    },
    {
      method: 'use',
      path: '/api/agent/linux',
    },
    // Closed list: only what the endpoint agents call. A machine token is readable
    // on the endpoint, so no other /api/machines route may be reachable from outside.
    {
      method: 'post',
      path: '/api/machines/register',
    },
    {
      method: 'get',
      path: '/api/machines/client-config',
    },
    {
      method: 'get',
      path: '/api/machines/events',
      proxyTimeout: 0,
      timeout: 0,
    },
    {
      method: 'post',
      path: '/api/machines/decommission/ack',
    },
    {
      method: 'post',
      path: '/api/machines/app-requests',
    },
    {
      method: 'get',
      path: '/api/machines/app-requests/:id',
    },
    {
      method: 'use',
      path: '/w',
    },
    {
      method: 'post',
      path: '/trpc/healthReports.submit',
      targetPath: '/trpc/healthReports.submit',
    },
  ],
  notFoundRoutes: ['/v2', '/export', '/cp/api/windows-offline-installer/download'],
  blockedPassthroughPrefixes: ['/api', '/w', '/api-docs'],
  allowedTrpcProcedures: ['healthReports.submit'],
} as const satisfies OpenPathProxyManifest;

export const OPENPATH_PROXY_REWRITE_RULES = [
  {
    publicPath: '/cp/api/requests/status',
    rewrite(reqUrl: string) {
      return reqUrl.replace(/^\/cp\/api\/requests\/status(?=\/|\?|$)/, '/api/requests/status');
    },
  },
  {
    publicPath: '/api/agent/windows/bootstrap/latest.json',
    targetPath: '/api/agent/windows/bootstrap/manifest',
  },
  {
    publicPath: '/api/agent/windows/latest.json',
    targetPath: '/api/agent/windows/manifest',
  },
  {
    publicPath: '/api/agent/linux/latest.json',
    targetPath: '/api/agent/linux/manifest',
  },
  {
    publicPath: '/api/agent/windows/bootstrap/file',
    rewrite(reqUrl: string) {
      const [, rawQuery = ''] = reqUrl.split('?', 2);
      const filePath = new URLSearchParams(rawQuery).get('path')?.trim();
      return filePath ? `/api/agent/windows/bootstrap/files/${encodeWildcardPath(filePath)}` : null;
    },
  },
  {
    publicPath: '/api/agent/windows/file',
    rewrite(reqUrl: string) {
      const [, rawQuery = ''] = reqUrl.split('?', 2);
      const filePath = new URLSearchParams(rawQuery).get('path')?.trim();
      return filePath ? `/api/agent/windows/files/${encodeWildcardPath(filePath)}` : null;
    },
  },
] as const satisfies readonly OpenPathProxyRewriteRule[];

function matchesPathPrefix(requestPath: string, candidate: string): boolean {
  return requestPath === candidate || requestPath.startsWith(candidate + '/');
}

function normalizeRequestPath(reqUrl: string): string {
  return reqUrl.split('?')[0] || '/';
}

// Mirrors how Express dispatches the manifest: case-insensitive, `use` routes by
// prefix, `get`/`post` routes exactly (one optional trailing slash).
function matchesProxyRoute(
  requestPath: string,
  route: OpenPathProxyRoutePolicy,
  method: string | undefined
): boolean {
  const routePath = route.path.toLowerCase();
  if (route.method === 'use') {
    return matchesPathPrefix(requestPath, routePath);
  }

  // Express answers HEAD with the `get` route.
  const routeMethod = method?.toLowerCase().replace(/^head$/, 'get');
  if (routeMethod && routeMethod !== route.method) {
    return false;
  }

  const requested = requestPath.replace(/\/$/, '').split('/');
  const expected = routePath.split('/');
  return (
    requested.length === expected.length &&
    expected.every((segment, index) =>
      segment.startsWith(':') ? requested[index] !== '' : segment === requested[index]
    )
  );
}

export function rewriteOpenPathProxyUrl(reqUrl: string): string {
  const requestPath = normalizeRequestPath(reqUrl);

  for (const rule of OPENPATH_PROXY_REWRITE_RULES) {
    if (
      requestPath !== rule.publicPath &&
      !('rewrite' in rule && matchesPathPrefix(requestPath, rule.publicPath))
    ) {
      continue;
    }

    if ('targetPath' in rule && rule.targetPath) {
      return rule.targetPath;
    }

    const rewritten = 'rewrite' in rule ? rule.rewrite?.(reqUrl) : null;
    return rewritten ?? reqUrl;
  }

  return reqUrl;
}

// Proxy routes that are not machine traffic: gateway health and SPA bootstrap config.
const NON_MACHINE_PROXY_ROUTE_PATHS = new Set(['/health', '/api/config']);

export function isOpenPathMachineProxyPath(reqUrl: string): boolean {
  const requestPath = normalizeRequestPath(reqUrl).toLowerCase();
  // `/w` alone is not a machine download; it needs a machine token after `/w/`.
  if (/^\/w\/[^/]/u.test(requestPath)) return true;
  return OPENPATH_PROXY_MANIFEST.proxyRoutes.some(
    (route) =>
      route.path !== '/w' &&
      !NON_MACHINE_PROXY_ROUTE_PATHS.has(route.path.toLowerCase()) &&
      matchesProxyRoute(requestPath, route, undefined)
  );
}

function isAllowedProcedure(proc: string, method?: string): boolean {
  if (!OPENPATH_PROXY_MANIFEST.allowedTrpcProcedures.some((allowed) => proc === allowed)) {
    return false;
  }

  const route = OPENPATH_PROXY_MANIFEST.proxyRoutes.find(
    (candidate) => candidate.path === `/trpc/${proc}`
  );
  if (!route || route.method === 'use') {
    return false;
  }

  return method === undefined || route.method === method.toLowerCase();
}

export function isUnsafeOpenPathProxyPath(reqUrl: string): boolean {
  const requestPath = normalizeRequestPath(reqUrl);
  if (requestPath.includes('\\') || /%2f|%5c/iu.test(requestPath)) {
    return true;
  }

  for (const rawSegment of requestPath.split('/')) {
    let decodedSegment: string;
    try {
      decodedSegment = decodeURIComponent(rawSegment);
    } catch {
      return true;
    }
    if (decodedSegment === '.' || decodedSegment === '..') {
      return true;
    }
  }

  return false;
}

function matchesManifestRoutePrefix(requestPath: string, routePath: string): boolean {
  const normalizedRequest = requestPath.toLowerCase();
  const normalizedRoute = routePath.toLowerCase();
  const routeSegments = normalizedRoute.split('/');
  const parameterIndex = routeSegments.findIndex((segment) => segment.startsWith(':'));
  const prefix =
    parameterIndex >= 0 ? routeSegments.slice(0, parameterIndex).join('/') : normalizedRoute;

  return (
    normalizedRequest === prefix ||
    normalizedRequest.startsWith(prefix + '/') ||
    normalizedRequest.startsWith(normalizedRoute)
  );
}

export function isOpenPathProxyManifestPath(reqUrl: string): boolean {
  const requestPath = normalizeRequestPath(reqUrl);
  return OPENPATH_PROXY_MANIFEST.proxyRoutes.some((route) =>
    matchesManifestRoutePrefix(requestPath, route.path)
  );
}

export function findBlockedOpenPathPassthroughPath(reqUrl: string, method?: string): string | null {
  const requestPath = normalizeRequestPath(reqUrl);
  const comparablePath = requestPath.toLowerCase();

  const isKnownProxyRoute = OPENPATH_PROXY_MANIFEST.proxyRoutes.some((route) =>
    matchesProxyRoute(comparablePath, route, method)
  );
  if (isKnownProxyRoute) {
    return null;
  }

  const blocked = OPENPATH_PROXY_MANIFEST.blockedPassthroughPrefixes.find((prefix) =>
    matchesPathPrefix(comparablePath, prefix)
  );
  return blocked ? requestPath : null;
}

/**
 * Given an Express req.url, return the first blocked OpenPath tRPC procedure (if any).
 *
 * Supports:
 * - Single calls:  /trpc/groups.list
 * - Batch calls:   /trpc/auth.me,groups.list?batch=1
 */
export function findBlockedOpenPathProcedureFromUrl(
  reqUrl: string,
  method?: string
): string | null {
  const requestPath = normalizeRequestPath(reqUrl);
  if (!/^\/+trpc(?:\/|$)/iu.test(requestPath)) return null;

  if (!requestPath.startsWith('/trpc/')) {
    return requestPath.replace(/^\/+/, '') || 'trpc';
  }

  const rawPath = requestPath.slice('/trpc'.length);
  const procedurePath = rawPath.replace(/^\//, '');
  if (!procedurePath) return 'trpc';

  const procedures = procedurePath
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const blocked = procedures.find((proc) => !isAllowedProcedure(proc, method));
  return blocked ?? null;
}
