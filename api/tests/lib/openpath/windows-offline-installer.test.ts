import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TRPCError } from '@trpc/server';

import { createOpenPathGateway } from '../../../src/lib/openpath/gateway.js';

function trpcResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ result: { data } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const metadata = {
  fileName: 'OpenPath-Windows-Setup.exe',
  version: '4.1.0',
  sha256: 'a'.repeat(64),
  downloadUrl: 'https://classroompath.example/api/windows-offline-installer/download?ref=opaque-A',
  downloadExpiresAt: '2026-08-28T08:10:00.000Z',
  reusable: true,
};

describe('OpenPathGateway Windows offline installer adapter', () => {
  it('calls only the public generate contract with the bearer session and classroom id', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenHeaders: Record<string, string> = {};
    let seenBody = '';

    const gateway = createOpenPathGateway({
      publicOrigin: 'https://classroompath.example',
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenMethod = String(init?.method);
        seenHeaders = init?.headers as Record<string, string>;
        seenBody = String(init?.body);
        return trpcResponse(metadata);
      },
    });

    const result = await gateway.generateWindowsOfflineInstaller({
      req: { headers: { 'x-forwarded-for': '203.0.113.7' } },
      token: 'teacher-access-token',
      input: { classroomId: 'classroom-7' },
    });

    assert.match(seenUrl, /\/trpc\/windowsOfflineInstaller\.generate$/);
    assert.equal(seenMethod, 'POST');
    assert.equal(seenHeaders.Authorization, 'Bearer teacher-access-token');
    assert.equal(seenHeaders['X-Forwarded-For'], '203.0.113.7');
    assert.deepEqual(JSON.parse(seenBody), { classroomId: 'classroom-7' });
    assert.deepEqual(result, metadata);
  });

  it('rebuilds attacker-controlled upstream origins as the ClassroomPath same-origin URL', async () => {
    const opaqueRef = 'opaque-A_123-xyz';
    const upstreamOrigins = [
      'https://attacker.example/api/windows-offline-installer/download?ref=opaque-A_123-xyz',
      'http://api:3000/api/windows-offline-installer/download?ref=opaque-A_123-xyz',
    ];

    for (const downloadUrl of upstreamOrigins) {
      const gateway = createOpenPathGateway({
        publicOrigin: 'https://classroompath.example',
        fetchImpl: async () => trpcResponse({ ...metadata, downloadUrl }),
      });

      const result = await gateway.generateWindowsOfflineInstaller({
        token: 'teacher-access-token',
        input: { classroomId: 'classroom-7' },
      });
      const publicDownloadUrl = new URL(result.downloadUrl);

      assert.equal(publicDownloadUrl.origin, 'https://classroompath.example');
      assert.equal(publicDownloadUrl.pathname, '/api/windows-offline-installer/download');
      assert.deepEqual([...publicDownloadUrl.searchParams.keys()], ['ref']);
      assert.equal(publicDownloadUrl.searchParams.get('ref'), opaqueRef);
      assert.equal(result.downloadUrl.includes('attacker.example'), false);
      assert.equal(result.downloadUrl.includes('api:3000'), false);
    }
  });

  it('preserves the opaque ref through URL query serialization', async () => {
    const opaqueRef = 'opaque/ref + value?';
    const upstreamUrl = new URL('https://api:3000/api/windows-offline-installer/download');
    upstreamUrl.searchParams.set('ref', opaqueRef);
    const gateway = createOpenPathGateway({
      publicOrigin: 'https://classroompath.example',
      fetchImpl: async () => trpcResponse({ ...metadata, downloadUrl: upstreamUrl.toString() }),
    });

    const result = await gateway.generateWindowsOfflineInstaller({
      token: 'teacher-access-token',
      input: { classroomId: 'classroom-7' },
    });
    const publicDownloadUrl = new URL(result.downloadUrl);

    assert.deepEqual([...publicDownloadUrl.searchParams.keys()], ['ref']);
    assert.equal(publicDownloadUrl.searchParams.get('ref'), opaqueRef);
    assert.equal(publicDownloadUrl.origin, 'https://classroompath.example');
  });

  it('resolves the public origin when generation starts instead of capturing import-time env', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalPublicUrl = process.env.PUBLIC_URL;
    process.env.NODE_ENV = 'test';
    process.env.PUBLIC_URL = 'https://before.example';

    try {
      const gateway = createOpenPathGateway({
        fetchImpl: async () => trpcResponse(metadata),
      });
      process.env.PUBLIC_URL = 'https://after.example';

      const result = await gateway.generateWindowsOfflineInstaller({
        token: 'teacher-access-token',
        input: { classroomId: 'classroom-7' },
      });

      assert.equal(new URL(result.downloadUrl).origin, 'https://after.example');
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
      if (originalPublicUrl === undefined) delete process.env.PUBLIC_URL;
      else process.env.PUBLIC_URL = originalPublicUrl;
    }
  });

  it('rejects malformed upstream metadata without returning a ref or accepting a generic payload', async () => {
    const gateway = createOpenPathGateway({
      fetchImpl: async () => trpcResponse({ ...metadata, sha256: 'not-a-sha' }),
    });

    await assert.rejects(
      gateway.generateWindowsOfflineInstaller({
        token: 'teacher-access-token',
        input: { classroomId: 'classroom-7' },
      }),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === 'INTERNAL_SERVER_ERROR' &&
        error.message === 'OpenPath returned invalid offline installer metadata'
    );
  });

  it('rejects a URL outside the canonical download route', async () => {
    const gateway = createOpenPathGateway({
      fetchImpl: async () =>
        trpcResponse({
          ...metadata,
          downloadUrl: 'https://classroompath.example/api/other-download?ref=opaque-A',
        }),
    });

    await assert.rejects(
      gateway.generateWindowsOfflineInstaller({
        token: 'teacher-access-token',
        input: { classroomId: 'classroom-7' },
      }),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === 'INTERNAL_SERVER_ERROR' &&
        error.message === 'OpenPath returned invalid offline installer metadata'
    );
  });

  it('rejects credentials, fragments, missing refs, extra parameters, and unexpected metadata', async () => {
    const invalidDownloads = [
      'https://user:password@classroompath.example/api/windows-offline-installer/download?ref=opaque-A',
      'https://@classroompath.example/api/windows-offline-installer/download?ref=opaque-A',
      'https://classroompath.example/api/windows-offline-installer/download?ref=opaque-A#fragment',
      'https://classroompath.example/api/windows-offline-installer/download?ref=opaque-A#',
      'https://classroompath.example/api/windows-offline-installer/download',
      'https://classroompath.example/api/windows-offline-installer/download?ref=opaque-A&extra=1',
    ];

    for (const downloadUrl of invalidDownloads) {
      const gateway = createOpenPathGateway({
        publicOrigin: 'https://classroompath.example',
        fetchImpl: async () => trpcResponse({ ...metadata, downloadUrl }),
      });

      await assert.rejects(
        gateway.generateWindowsOfflineInstaller({
          token: 'teacher-access-token',
          input: { classroomId: 'classroom-7' },
        }),
        (error: unknown) =>
          error instanceof TRPCError &&
          error.code === 'INTERNAL_SERVER_ERROR' &&
          error.message === 'OpenPath returned invalid offline installer metadata'
      );
    }

    const gateway = createOpenPathGateway({
      publicOrigin: 'https://classroompath.example',
      fetchImpl: async () => trpcResponse({ ...metadata, unexpected: 'value' }),
    });

    await assert.rejects(
      gateway.generateWindowsOfflineInstaller({
        token: 'teacher-access-token',
        input: { classroomId: 'classroom-7' },
      }),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === 'INTERNAL_SERVER_ERROR' &&
        error.message === 'OpenPath returned invalid offline installer metadata'
    );
  });

  it('connects PIN query and mutation contracts with auth and tenant headers', async () => {
    const requests: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body: string;
    }> = [];
    const activePin = {
      active: true,
      pin: 'A7K9-3M2P',
      expiresAt: '2026-08-28T10:00:00.000Z',
      useCount: 1,
    };
    const inactivePin = { active: false, pin: null, expiresAt: null, useCount: 0 };
    const responses = [activePin, activePin, inactivePin];
    const gateway = createOpenPathGateway({
      fetchImpl: async (input, init) => {
        requests.push({
          url: String(input),
          method: String(init?.method),
          headers: init?.headers as Record<string, string>,
          body: String(init?.body),
        });
        return trpcResponse(responses[requests.length - 1]);
      },
    });

    const active = await gateway.getActiveClassroomEnrollmentPin({
      req: { headers: { 'x-forwarded-for': '203.0.113.7' } },
      token: 'admin-token',
      input: { classroomId: 'classroom-7' },
    });
    const generated = await gateway.generateClassroomEnrollmentPin({
      token: 'admin-token',
      input: { classroomId: 'classroom-7' },
    });
    const revoked = await gateway.revokeClassroomEnrollmentPin({
      token: 'admin-token',
      input: { classroomId: 'classroom-7' },
    });

    assert.deepEqual(active, activePin);
    assert.deepEqual(generated, activePin);
    assert.deepEqual(revoked, inactivePin);
    assert.deepEqual(
      requests.map((request) => request.url.replace(/^https?:\/\/[^/]+/, '')),
      [
        `/trpc/enrollmentPin.getActivePin?input=${encodeURIComponent(
          JSON.stringify({ classroomId: 'classroom-7' })
        )}`,
        '/trpc/enrollmentPin.generatePin',
        '/trpc/enrollmentPin.revokePin',
      ]
    );
    // OpenPath answers 405 to a POST on a query procedure: the active-PIN read
    // must be a GET with its input in the query string and no body.
    assert.deepEqual(
      requests.map((request) => request.method),
      ['GET', 'POST', 'POST']
    );
    assert.equal(requests[0]?.body, 'undefined');
    assert.equal(requests[0]?.headers.Authorization, 'Bearer admin-token');
    assert.equal(requests[0]?.headers['X-Forwarded-For'], '203.0.113.7');
    assert.deepEqual(JSON.parse(requests[1]?.body ?? '{}'), { classroomId: 'classroom-7' });
  });

  it('maps invalid PIN metadata and authorization failures to safe wrapper errors', async () => {
    const invalidGateway = createOpenPathGateway({
      fetchImpl: async () =>
        trpcResponse({ active: true, pin: 'plaintext-pin', expiresAt: null, useCount: 0 }),
    });
    await assert.rejects(
      invalidGateway.getActiveClassroomEnrollmentPin({
        token: 'admin-token',
        input: { classroomId: 'classroom-7' },
      }),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === 'INTERNAL_SERVER_ERROR' &&
        error.message === 'OpenPath returned invalid enrollment PIN metadata'
    );

    const forbiddenGateway = createOpenPathGateway({
      fetchImpl: async () => errorResponse(403, 'internal'),
    });
    await assert.rejects(
      forbiddenGateway.generateClassroomEnrollmentPin({
        token: 'teacher-token',
        input: { classroomId: 'classroom-7' },
      }),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === 'FORBIDDEN' &&
        error.message === 'Admin access required'
    );
  });

  it('maps OpenPath authorization failures to safe wrapper-facing messages', async () => {
    const gateway = createOpenPathGateway({
      fetchImpl: async () => errorResponse(403, 'internal classroom authorization detail'),
    });

    await assert.rejects(
      gateway.generateWindowsOfflineInstaller({
        token: 'teacher-access-token',
        input: { classroomId: 'classroom-7' },
      }),
      (error: unknown) =>
        error instanceof TRPCError &&
        error.code === 'FORBIDDEN' &&
        error.message === 'Classroom access denied'
    );
  });
});
