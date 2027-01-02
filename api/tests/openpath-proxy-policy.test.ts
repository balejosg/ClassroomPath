import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  OPENPATH_PROXY_MANIFEST,
  OPENPATH_PROXY_REWRITE_RULES,
  findBlockedOpenPathPassthroughPath,
  findBlockedOpenPathProcedureFromUrl,
  rewriteOpenPathProxyUrl,
} from '../src/lib/openpath-proxy-policy.js';

void describe('openpath-proxy-policy', () => {
  test('exports a single manifest for upstream exposure and blocking policy', () => {
    assert.deepStrictEqual(
      OPENPATH_PROXY_MANIFEST.proxyRoutes.map((route) => route.path),
      [
        '/health',
        '/api/config',
        '/api/windows-offline-installer/download',
        '/api/extensions/firefox/openpath.xpi',
        '/api/extensions/chromium',
        '/api/enroll',
        '/api/requests/submit',
        '/api/requests/submit',
        '/api/requests/status',
        '/cp/api/requests/status',
        '/api/agent/windows',
        '/api/agent/linux',
        '/api/machines/register',
        '/api/machines/client-config',
        '/api/machines/events',
        '/api/machines/decommission/ack',
        '/api/machines/app-requests',
        '/api/machines/app-requests/:id',
        '/w',
        '/trpc/healthReports.submit',
      ]
    );
    assert.deepStrictEqual(OPENPATH_PROXY_MANIFEST.notFoundRoutes, [
      '/v2',
      '/export',
      '/cp/api/windows-offline-installer/download',
    ]);
    assert.deepStrictEqual(OPENPATH_PROXY_MANIFEST.blockedPassthroughPrefixes, [
      '/api',
      '/w',
      '/api-docs',
    ]);
    assert.deepStrictEqual(OPENPATH_PROXY_MANIFEST.allowedTrpcProcedures, ['healthReports.submit']);
    assert.deepStrictEqual(
      OPENPATH_PROXY_MANIFEST.proxyRoutes.filter((route) => route.path === '/api/requests/submit'),
      [
        { method: 'post', path: '/api/requests/submit' },
        { method: 'options', path: '/api/requests/submit' },
      ]
    );
    assert.deepStrictEqual(
      OPENPATH_PROXY_REWRITE_RULES.map((rule) => rule.publicPath),
      [
        '/cp/api/requests/status',
        '/api/agent/windows/bootstrap/latest.json',
        '/api/agent/windows/latest.json',
        '/api/agent/linux/latest.json',
        '/api/agent/windows/bootstrap/file',
        '/api/agent/windows/file',
      ]
    );
  });

  test('rewrites public gateway aliases through the declarative compatibility map', () => {
    assert.strictEqual(
      rewriteOpenPathProxyUrl('/cp/api/requests/status/request-123?poll=1'),
      '/api/requests/status/request-123?poll=1'
    );
    assert.strictEqual(
      rewriteOpenPathProxyUrl('/api/agent/windows/bootstrap/latest.json'),
      '/api/agent/windows/bootstrap/manifest'
    );
    assert.strictEqual(
      rewriteOpenPathProxyUrl('/api/agent/windows/latest.json'),
      '/api/agent/windows/manifest'
    );
    assert.strictEqual(
      rewriteOpenPathProxyUrl('/api/agent/linux/latest.json'),
      '/api/agent/linux/manifest'
    );
    assert.strictEqual(
      rewriteOpenPathProxyUrl(
        '/api/agent/windows/bootstrap/file?path=runtime/browser-policy-spec.json'
      ),
      '/api/agent/windows/bootstrap/files/runtime/browser-policy-spec.json'
    );
    assert.strictEqual(
      rewriteOpenPathProxyUrl('/api/agent/windows/file?path=agents/windows/openpath-setup.exe'),
      '/api/agent/windows/files/agents/windows/openpath-setup.exe'
    );
    assert.strictEqual(
      rewriteOpenPathProxyUrl('/api/agent/windows/file?path=agents/windows/OpenPath Setup.exe'),
      '/api/agent/windows/files/agents/windows/OpenPath%20Setup.exe'
    );
    assert.strictEqual(
      rewriteOpenPathProxyUrl('/api/agent/windows/bootstrap/bundle.zip'),
      '/api/agent/windows/bootstrap/bundle.zip'
    );
    assert.strictEqual(
      rewriteOpenPathProxyUrl('/api/agent/windows/bundle.zip?build=' + 'a'.repeat(64)),
      '/api/agent/windows/bundle.zip?build=' + 'a'.repeat(64)
    );
  });

  test('returns null for non-/trpc URLs', () => {
    assert.strictEqual(findBlockedOpenPathProcedureFromUrl('/cp/trpc/groups.list'), null);
    assert.strictEqual(findBlockedOpenPathProcedureFromUrl('/api/health'), null);
  });

  test('returns the normalized blocked passthrough path while using the shared manifest', () => {
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/health'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/config?source=smoke'), null);
    assert.strictEqual(
      findBlockedOpenPathPassthroughPath('/api/windows-offline-installer/download?ref=opaque'),
      null
    );
    assert.strictEqual(
      findBlockedOpenPathPassthroughPath('/api/extensions/firefox/openpath.xpi'),
      null
    );
    assert.strictEqual(
      findBlockedOpenPathPassthroughPath('/api/extensions/chromium/updates.xml'),
      null
    );
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/enroll/cls_123/ticket'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/requests/submit'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/requests/status/req-1'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/cp/api/requests/status/req-1'), null);
    assert.strictEqual(
      findBlockedOpenPathPassthroughPath('/api/agent/windows/bootstrap/latest.json'),
      null
    );
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/agent/windows/latest.json'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/agent/windows/file'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/agent/windows/bundle.zip'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/agent/linux/latest.json'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/agent/linux/package'), null);
    assert.strictEqual(
      findBlockedOpenPathPassthroughPath('/api/extensions/chromium/updates.xml'),
      null
    );
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/machines/register'), null);
    assert.strictEqual(
      findBlockedOpenPathPassthroughPath('/api/machines/pc-01/rotate-download-token'),
      '/api/machines/pc-01/rotate-download-token'
    );
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/machines/app-requests'), null);
    assert.strictEqual(
      findBlockedOpenPathPassthroughPath('/api/machines/app-requests/appreq_123'),
      null
    );
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/w/token-123/whitelist.txt'), null);
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/users?page=1'), '/api/users');
  });

  test('exposes only the agent machine routes, however the path is written', () => {
    for (const path of [
      '/api/machines/register',
      '/API/Machines/Register/',
      '/api/machines/client-config?x=1',
      '/api/machines/events',
      '/api/machines/decommission/ack',
    ]) {
      assert.strictEqual(findBlockedOpenPathPassthroughPath(path), null, path);
    }

    for (const path of [
      '/API/Machines/pc-01/Rotate-Download-Token',
      '/api/machines/events/rotate-download-token',
      '/api/machines/app-requests/rotate-download-token/',
      '/api/machines/app-requests/appreq_123/rotate-download-token',
      '/api/machines',
    ]) {
      assert.strictEqual(findBlockedOpenPathPassthroughPath(path, 'POST'), path, path);
    }
  });

  test('keeps the event stream free of proxy timeouts', () => {
    const events = OPENPATH_PROXY_MANIFEST.proxyRoutes.find(
      (route) => route.path === '/api/machines/events'
    );
    assert.deepStrictEqual(events, {
      method: 'get',
      path: '/api/machines/events',
      proxyTimeout: 0,
      timeout: 0,
    });
  });

  test('blocks exact matches', () => {
    assert.strictEqual(findBlockedOpenPathProcedureFromUrl('/trpc/groups.list'), 'groups.list');
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/requests.create'),
      'requests.create'
    );
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/setup.getRegistrationToken'),
      'setup.getRegistrationToken'
    );
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/auth.generateResetToken'),
      'auth.generateResetToken'
    );
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/healthReports.list'),
      'healthReports.list'
    );
  });

  test('blocks any direct upstream tRPC passthrough that is not explicitly approved', () => {
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/schedules.list'),
      'schedules.list'
    );
    assert.strictEqual(findBlockedOpenPathProcedureFromUrl('/trpc/auth.me'), 'auth.me');
  });

  test('allows machine health report submission through the upstream proxy', () => {
    assert.strictEqual(findBlockedOpenPathProcedureFromUrl('/trpc/healthReports.submit'), null);
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/healthReports.submit?batch=1'),
      null
    );
  });

  test('keeps only exact /trpc routes with an exact procedure and method', () => {
    const trpcRoutes = OPENPATH_PROXY_MANIFEST.proxyRoutes.filter((route) =>
      route.path.toLowerCase().startsWith('/trpc')
    );
    assert.ok(trpcRoutes.length > 0);
    for (const route of trpcRoutes) {
      assert.notStrictEqual(route.method, 'use', `${route.path} must not use prefix matching`);
    }
    assert.deepStrictEqual(
      trpcRoutes.map((route) => ({
        method: route.method,
        path: route.path,
        targetPath: (route as { targetPath?: string }).targetPath,
      })),
      [
        {
          method: 'post',
          path: '/trpc/healthReports.submit',
          targetPath: '/trpc/healthReports.submit',
        },
      ]
    );

    const findBlocked = findBlockedOpenPathProcedureFromUrl as (
      reqUrl: string,
      method?: string
    ) => string | null;
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/healthReports.submit.extra'),
      'healthReports.submit.extra'
    );
    assert.strictEqual(findBlocked('/trpc/healthReports.submit', 'GET'), 'healthReports.submit');
    assert.strictEqual(findBlocked('/trpc/healthReports.submit', 'PUT'), 'healthReports.submit');
    assert.notStrictEqual(findBlocked('/TRPC/healthReports.submit', 'POST'), null);
    assert.strictEqual(findBlocked('/trpc/healthReports.submit', 'POST'), null);
  });

  test('supports batched procedure paths', () => {
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/auth.me,requests.create?batch=1'),
      'auth.me'
    );
  });

  test('ignores query string', () => {
    assert.strictEqual(
      findBlockedOpenPathProcedureFromUrl('/trpc/requests.list?batch=1'),
      'requests.list'
    );
  });

  test('lets canary release publication and retirement reach the release-token-protected upstream', () => {
    // The gateway does not hold a release credential: OpenPath rejects a bad or
    // missing OPENPATH_AGENT_RELEASE_TOKEN itself. The proxy only has to avoid
    // blocking the paths or inventing a public tRPC procedure for them.
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/agent/windows/releases'), null);
    assert.strictEqual(
      findBlockedOpenPathPassthroughPath('/api/agent/windows/releases/abc123/retire'),
      null
    );
    assert.strictEqual(findBlockedOpenPathPassthroughPath('/api/agent/windows/rings'), null);
    assert.deepStrictEqual(OPENPATH_PROXY_MANIFEST.allowedTrpcProcedures, ['healthReports.submit']);
  });
});
