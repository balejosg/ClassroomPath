import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { runGhcrPreflightCommand } from '../scripts/ghcr-preflight.mjs';
import {
  classifyGhcrPreflightFailure,
  collectGhcrImagesFromManifest,
  preflightGhcrImages,
  preflightGhcrImagesOnStaging,
} from '../scripts/lib/ghcr-preflight.mjs';

describe('classifyGhcrPreflightFailure', () => {
  it('classifies denied registry output as auth failure', () => {
    const result = classifyGhcrPreflightFailure(
      'Error response from daemon: error from registry: denied'
    );

    assert.equal(result.kind, 'auth-denied');
    assert.match(result.message, /STAGING_GHCR_USERNAME/);
  });

  it('classifies unauthorized registry output as auth failure', () => {
    const result = classifyGhcrPreflightFailure('unauthorized: authentication required');

    assert.equal(result.kind, 'auth-denied');
    assert.match(result.message, /STAGING_GHCR_TOKEN/);
  });

  it('classifies missing manifests separately from auth failures', () => {
    const result = classifyGhcrPreflightFailure('failed to resolve: manifest unknown');

    assert.equal(result.kind, 'manifest-unknown');
    assert.match(result.message, /release-candidate image manifest/);
  });

  it('classifies network failures separately from registry failures', () => {
    const result = classifyGhcrPreflightFailure('dial tcp: lookup ghcr.io: no such host');

    assert.equal(result.kind, 'network');
    assert.match(result.message, /network/);
  });

  it('classifies a dropped registry token request as a network failure', () => {
    const result = classifyGhcrPreflightFailure(
      'failed to resolve reference "ghcr.io/example/migrations@sha256:abc": failed to authorize: failed to fetch oauth token: Post "https://ghcr.io/token": EOF'
    );

    assert.equal(result.kind, 'network');
  });
});

describe('collectGhcrImagesFromManifest', () => {
  it('collects GHCR image refs from shell-compatible manifests in stable order', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'ghcr-preflight-manifest-'));
    const manifestPath = join(tempDir, 'release-candidate-images.env');

    writeFileSync(
      manifestPath,
      [
        'APP_SHA=abc123',
        'CLASSROOMPATH_GATEWAY_IMAGE=ghcr.io/balejosg/classroompath-gateway@sha256:1',
        'CLASSROOMPATH_MIGRATIONS_IMAGE=ghcr.io/balejosg/classroompath-migrations@sha256:2',
        'OPENPATH_API_IMAGE=ghcr.io/balejosg/classroompath-openpath-api@sha256:3',
        'CLASSROOMPATH_SPA_IMAGE=ghcr.io/balejosg/classroompath-spa@sha256:4',
        'CLASSROOMPATH_VERIFIER_IMAGE=ghcr.io/balejosg/classroompath-release-verifier@sha256:5',
        'OPENPATH_FIREFOX_ASSETS_IMAGE=ghcr.io/balejosg/classroompath-openpath-firefox-assets@sha256:6',
        'IGNORED_URL=https://ghcr.io/not-an-image',
        '',
      ].join('\n')
    );

    assert.deepEqual(collectGhcrImagesFromManifest(manifestPath), [
      'ghcr.io/balejosg/classroompath-gateway@sha256:1',
      'ghcr.io/balejosg/classroompath-migrations@sha256:2',
      'ghcr.io/balejosg/classroompath-openpath-api@sha256:3',
      'ghcr.io/balejosg/classroompath-spa@sha256:4',
      'ghcr.io/balejosg/classroompath-release-verifier@sha256:5',
      'ghcr.io/balejosg/classroompath-openpath-firefox-assets@sha256:6',
    ]);
  });
});

describe('preflightGhcrImages', () => {
  it('inspects each image with docker buildx imagetools locally', async () => {
    const calls: string[][] = [];

    const result = await preflightGhcrImages(['ghcr.io/balejosg/image@sha256:1'], {
      execFile: async (command, args) => {
        calls.push([command, ...args]);
        return { stdout: 'ok', stderr: '' };
      },
    });

    assert.equal(result.ok, true);
    assert.deepEqual(calls, [
      ['docker', 'buildx', 'imagetools', 'inspect', 'ghcr.io/balejosg/image@sha256:1'],
    ]);
  });
});

describe('preflightGhcrImagesOnStaging', () => {
  it('checks remote docker access over SSH before inspecting images', async () => {
    const calls: string[][] = [];

    const result = await preflightGhcrImagesOnStaging(['ghcr.io/balejosg/image@sha256:1'], {
      env: {
        STAGING_SSH_KEY: '/tmp/staging.key',
        STAGING_HOST: 'staging.local',
        STAGING_USER: 'deploy',
        STAGING_PORT: '2222',
      },
      execFile: async (command, args) => {
        calls.push([command, ...args]);
        return { stdout: '', stderr: '' };
      },
    });

    assert.equal(result.ok, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0]?.slice(-1), ['docker version >/dev/null']);
    assert.deepEqual(calls[1]?.slice(-1), [
      "docker buildx imagetools inspect 'ghcr.io/balejosg/image@sha256:1'",
    ]);
  });

  it('logs into GHCR remotely when staging credentials are provided', async () => {
    const calls: string[][] = [];

    await preflightGhcrImagesOnStaging(['ghcr.io/balejosg/image@sha256:1'], {
      env: {
        STAGING_SSH_KEY: '/tmp/staging.key',
        STAGING_HOST: 'staging.local',
        STAGING_GHCR_USERNAME: 'balejosg',
        STAGING_GHCR_TOKEN: 'token',
      },
      execFile: async (command, args) => {
        calls.push([command, ...args]);
        return { stdout: '', stderr: '' };
      },
    });

    assert.match(calls[1]?.at(-1) ?? '', /docker login ghcr\.io -u 'balejosg'/);
    assert.match(calls[1]?.at(-1) ?? '', /--password-stdin/);
  });

  it('rejects at startup without running ssh when STAGING_HOST is missing', async () => {
    const calls: string[][] = [];

    await assert.rejects(
      () =>
        preflightGhcrImagesOnStaging(['ghcr.io/balejosg/image@sha256:1'], {
          env: {
            STAGING_SSH_KEY: '/tmp/staging.key',
          },
          execFile: async (command, args) => {
            calls.push([command, ...args]);
            return { stdout: '', stderr: '' };
          },
        }),
      /STAGING_HOST is required for staging GHCR preflight/u
    );
    assert.equal(calls.length, 0);
  });

  it('rejects at startup without running ssh when STAGING_HOST is a placeholder', async () => {
    const calls: string[][] = [];

    await assert.rejects(
      () =>
        preflightGhcrImagesOnStaging(['ghcr.io/balejosg/image@sha256:1'], {
          env: {
            STAGING_SSH_KEY: '/tmp/staging.key',
            STAGING_HOST: 'staging-host.example.invalid',
          },
          execFile: async (command, args) => {
            calls.push([command, ...args]);
            return { stdout: '', stderr: '' };
          },
        }),
      /STAGING_HOST resolved to placeholder host 'staging-host\.example\.invalid'/u
    );
    assert.equal(calls.length, 0);
  });
});

describe('ghcr-preflight CLI', () => {
  it('supports local --image without touching staging', async () => {
    const calls: string[][] = [];

    const output = await runCommand(['local', '--image', 'ghcr.io/balejosg/image@sha256:1'], {
      execFile: async (command, args) => {
        calls.push([command, ...args]);
        return { stdout: '', stderr: '' };
      },
    });

    assert.equal(output.status, 0);
    assert.match(output.stdout, /GHCR preflight passed/);
    assert.deepEqual(calls, [
      ['docker', 'buildx', 'imagetools', 'inspect', 'ghcr.io/balejosg/image@sha256:1'],
    ]);
  });

  it('supports staging --manifest-file through injected SSH runner', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'ghcr-preflight-cli-'));
    const manifestPath = join(tempDir, 'release-candidate-images.env');
    const calls: string[][] = [];

    writeFileSync(
      manifestPath,
      'CLASSROOMPATH_VERIFIER_IMAGE=ghcr.io/balejosg/verifier@sha256:1\n'
    );

    const output = await runCommand(['staging', '--manifest-file', manifestPath], {
      env: {
        STAGING_SSH_KEY: '/tmp/staging.key',
        STAGING_HOST: 'staging.local',
      },
      execFile: async (command, args) => {
        calls.push([command, ...args]);
        return { stdout: '', stderr: '' };
      },
      loadEnvFile: () => {},
    });

    assert.equal(output.status, 0);
    assert.match(output.stdout, /checked 1 image/);
    assert.equal(calls[0]?.[0], 'ssh');
  });
});

async function runCommand(args: string[], dependencies = {}) {
  let stdout = '';
  let stderr = '';
  const result = await runGhcrPreflightCommand(['node', 'scripts/ghcr-preflight.mjs', ...args], {
    stdout: (value: string) => {
      stdout += value;
    },
    stderr: (value: string) => {
      stderr += value;
    },
    ...dependencies,
  });

  return { ...result, stdout, stderr };
}

describe('shared staging GHCR auth resolution', () => {
  const helperPath = join(process.cwd(), 'scripts/lib/staging-ghcr-auth.sh');
  const runtimeHelperPath = join(process.cwd(), 'scripts/lib/staging-deploy-local-runtime.sh');
  const commonHelperPath = join(process.cwd(), 'scripts/lib/common.sh');

  function cleanStagingGhcrEnv(overrides: Record<string, string> = {}) {
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.STAGING_GHCR_USERNAME;
    delete env.STAGING_GHCR_TOKEN;
    return { ...env, ...overrides } as NodeJS.ProcessEnv;
  }

  function runResolver({
    ghOutput,
    ghPresent = true,
    env = {},
  }: {
    ghOutput?: string;
    ghPresent?: boolean;
    env?: Record<string, string>;
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'classroompath-staging-ghcr-auth-'));
    if (ghPresent) {
      const fakeGh = join(dir, 'gh');
      writeFileSync(
        fakeGh,
        ghOutput === undefined
          ? '#!/usr/bin/env bash\nexit 0\n'
          : `#!/usr/bin/env bash\nprintf '%s\\n' ${JSON.stringify(ghOutput)}\n`
      );
      chmodSync(fakeGh, 0o755);
    }
    const path = ghPresent ? `${dir}:${process.env.PATH ?? ''}` : dir;
    return spawnSync(
      '/bin/bash',
      [
        '-c',
        [
          'set -euo pipefail',
          'source "$1"',
          'resolve_staging_ghcr_auth',
          'printf "%s\\n%s\\n" "$STAGING_GHCR_USERNAME" "$STAGING_GHCR_TOKEN"',
        ].join('\n'),
        'ghcr-auth-fixture',
        helperPath,
      ],
      {
        encoding: 'utf8',
        env: cleanStagingGhcrEnv({ PATH: path, ...env }),
      }
    );
  }

  function expectCredentials(
    result: ReturnType<typeof spawnSync>,
    username: string,
    token: string
  ) {
    assert.equal(result.status, 0, String(result.stderr ?? ''));
    assert.deepEqual(
      String(result.stdout ?? '')
        .split('\n')
        .slice(0, 2),
      [username, token]
    );
  }

  it('leaves both variables defined and empty for a limited github_pat_ token from gh', () => {
    expectCredentials(runResolver({ ghOutput: 'github_pat_fixture' }), '', '');
  });

  it('leaves both variables defined and empty when gh is not installed', () => {
    expectCredentials(runResolver({ ghPresent: false }), '', '');
  });

  it('leaves both variables defined and empty when gh returns no token', () => {
    expectCredentials(runResolver({ ghOutput: undefined }), '', '');
  });

  it('uses a classic gh token with the default GHCR username', () => {
    expectCredentials(runResolver({ ghOutput: 'gho_classic' }), 'balejosg', 'gho_classic');
  });

  it('respects a manual token and username together', () => {
    expectCredentials(
      runResolver({
        ghOutput: 'github_pat_fixture',
        env: {
          STAGING_GHCR_USERNAME: 'manual-user',
          STAGING_GHCR_TOKEN: 'manual-token',
        },
      }),
      'manual-user',
      'manual-token'
    );
  });

  it('defaults the username for a manual token without touching the token', () => {
    expectCredentials(
      runResolver({
        ghOutput: 'github_pat_fixture',
        env: { STAGING_GHCR_TOKEN: 'manual-token' },
      }),
      'balejosg',
      'manual-token'
    );
  });

  it('keeps staging local runtime env rendering working under set -u after a limited gh token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'classroompath-staging-ghcr-runtime-'));
    const fakeGh = join(dir, 'gh');
    writeFileSync(fakeGh, "#!/usr/bin/env bash\nprintf '%s\\n' 'github_pat_fixture'\n");
    chmodSync(fakeGh, 0o755);
    const result = spawnSync(
      '/bin/bash',
      [
        '-c',
        [
          'set -euo pipefail',
          'source "$1"',
          'source "$2"',
          'source "$3"',
          'runtime_policy() { return 0; }',
          'STAGING_IMAGE_MODE=release-candidate',
          'STAGING_USE_RELEASE_CANDIDATE=1',
          'STAGING_RELEASE_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          'STAGING_RELEASE_RUN_ID=123',
          'STAGING_RELEASE_REPOSITORY=example/repo',
          'STAGING_RELEASE_MANIFEST_B64=fixture',
          'STAGING_DEPLOY_PAYLOAD_B64=fixture',
          'CANONICAL_STAGING_URL=https://staging.example.test',
          'resolve_staging_ghcr_auth',
          'build_staging_remote_env_cmd >/dev/null',
          'test -z "$STAGING_GHCR_USERNAME"',
          'test -z "$STAGING_GHCR_TOKEN"',
        ].join('\n'),
        'ghcr-runtime-fixture',
        helperPath,
        runtimeHelperPath,
        commonHelperPath,
      ],
      {
        encoding: 'utf8',
        env: cleanStagingGhcrEnv({ PATH: `${dir}:${process.env.PATH ?? ''}` }),
      }
    );
    assert.equal(result.status, 0, String(result.stderr ?? ''));
    assert.equal(result.stdout, '');
  });
});
