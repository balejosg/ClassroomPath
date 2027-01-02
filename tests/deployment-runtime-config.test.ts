/**
 * Deployment Runtime Configuration Tests
 *
 * Contracts for Docker, environment, nginx, and submodule runtime wiring.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const currentFilePath = fileURLToPath(import.meta.url);
const testDir = dirname(currentFilePath);
const projectRoot = resolve(testDir, '..');

interface DockerComposeService {
  build?: { context: string; dockerfile: string };
  command?: string[];
  image?: string;
  platform?: string;
  ports?: Array<string | number>;
  expose?: Array<string | number>;
  env_file?: string[];
  environment?: Array<string | number>;
  extra_hosts?: string[];
  healthcheck?: {
    test: string[];
    interval: string;
    timeout: string;
    retries: number;
  };
  volumes?: string[];
  depends_on?: string[];
}

interface DockerCompose {
  services: Record<string, DockerComposeService>;
  volumes?: Record<string, unknown>;
}

void describe('Docker Compose Configuration', () => {
  const composePath = resolve(projectRoot, 'docker/docker-compose.yml');
  const apiDockerfilePath = resolve(projectRoot, 'docker/Dockerfile.api');

  void test('docker-compose.yml exists', () => {
    assert.ok(existsSync(composePath), 'docker-compose.yml should exist');
  });

  void test('docker-compose.yml is valid YAML', () => {
    const content = readFileSync(composePath, 'utf-8');
    const parsed = parseYaml(content) as DockerCompose;
    assert.ok(parsed.services, 'Should have services section');
  });

  void test('API service is properly configured', () => {
    const content = readFileSync(composePath, 'utf-8');
    const compose = parseYaml(content) as DockerCompose;

    assert.ok(compose.services['api'], 'API service should exist');

    const api = compose.services['api'];
    assert.ok(api.build, 'API should have build configuration');
    assert.ok(
      api.image?.includes('${OPENPATH_API_IMAGE'),
      'API should support immutable image overrides via OPENPATH_API_IMAGE'
    );
    assert.ok(
      api.ports?.some((p) => String(p).includes('3000')) ||
        api.expose?.some((p) => String(p).includes('3000')),
      'API should expose or publish port 3000'
    );
    assert.ok(api.healthcheck, 'API should have healthcheck');
    assert.deepStrictEqual(
      api.healthcheck?.test,
      ['CMD', 'wget', '--no-verbose', '--tries=1', '--spider', 'http://127.0.0.1:3000/health'],
      'API healthcheck should use wget because the runtime image does not include curl'
    );
    assert.ok(api.env_file, 'API should use env_file');
    assert.ok(
      api.environment?.includes('JWT_ACCESS_EXPIRY=${JWT_ACCESS_EXPIRY:-24h}'),
      'API should default access tokens to the ClassroomPath 24-hour web session policy'
    );
    assert.ok(
      api.environment?.includes('JWT_REFRESH_EXPIRY=${JWT_REFRESH_EXPIRY:-30d}'),
      'API should default refresh tokens to the ClassroomPath 30-day session policy'
    );
    assert.ok(
      api.environment?.includes('BRAND_NAME=${BRAND_NAME:-ClassroomPath}'),
      'API should publish the ClassroomPath name unless the operator configures another'
    );
    assert.ok(
      api.environment?.includes(
        'BRAND_LOGO_URL=${BRAND_LOGO_URL:-/brand/classroompath-logo-mark.svg}'
      ),
      'API should publish the ClassroomPath logo unless the operator configures another'
    );
    assert.ok(
      api.environment?.includes('BRAND_ICON_PATH=${BRAND_ICON_PATH:-/brand/classroompath.ico}'),
      'API should publish the ClassroomPath Windows icon unless the operator configures another'
    );
    assert.ok(
      existsSync(resolve(projectRoot, 'react-spa/public/brand/classroompath.ico')),
      'the default ClassroomPath Windows icon must exist in the public brand directory'
    );
    assert.ok(
      api.extra_hosts?.includes('host.docker.internal:host-gateway'),
      'API should resolve host.docker.internal for host services like PostgreSQL'
    );
  });

  void test('each API reports the commit it was deployed from as its version', () => {
    const compose = parseYaml(readFileSync(composePath, 'utf-8')) as DockerCompose;

    assert.ok(
      compose.services['gateway']?.environment?.includes('SERVICE_VERSION=${APP_SHA:-unknown}')
    );
    assert.ok(
      compose.services['api']?.environment?.includes('SERVICE_VERSION=${OPENPATH_SHA:-unknown}')
    );
  });

  void test('API skips Drizzle migrations because its image does not ship them', () => {
    const compose = parseYaml(readFileSync(composePath, 'utf-8')) as DockerCompose;

    assert.ok(
      compose.services['api']?.environment?.includes('SKIP_DB_MIGRATIONS=true'),
      'API should skip Drizzle migrations; deploys apply them from their own image'
    );
  });

  void test('each API keeps its log files in its own named volume', () => {
    const compose = parseYaml(readFileSync(composePath, 'utf-8')) as DockerCompose & {
      volumes: Record<string, unknown>;
    };

    assert.ok(compose.services['gateway']?.volumes?.includes('gateway-logs:/app/api/logs'));
    assert.ok(compose.services['api']?.volumes?.includes('api-logs:/app/api/logs'));
    assert.ok('gateway-logs' in compose.volumes);
    assert.ok('api-logs' in compose.volumes);
  });

  void test('Docker logs of every service are size limited', () => {
    const compose = parseYaml(readFileSync(composePath, 'utf-8'), { merge: true }) as {
      services: Record<string, { logging?: unknown }>;
    };

    for (const [name, service] of Object.entries(compose.services)) {
      assert.deepStrictEqual(
        service.logging,
        { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } },
        name
      );
    }
  });

  void test('journald overlay switches every base service to journald without size options', () => {
    const journaldComposePath = resolve(projectRoot, 'docker/docker-compose.journald.yml');
    assert.ok(existsSync(journaldComposePath), 'docker-compose.journald.yml should exist');

    const base = parseYaml(readFileSync(composePath, 'utf-8'), {
      merge: true,
      logLevel: 'silent',
    }) as { services: Record<string, unknown> };
    const overlay = parseYaml(readFileSync(journaldComposePath, 'utf-8'), {
      merge: true,
      logLevel: 'silent',
    }) as { services: Record<string, { logging?: unknown }> };

    assert.deepStrictEqual(Object.keys(overlay.services).sort(), Object.keys(base.services).sort());
    for (const [name, service] of Object.entries(overlay.services)) {
      assert.deepStrictEqual(service.logging, { driver: 'journald', options: {} }, name);
    }
  });

  void test('journald compose helper selects the overlay only when the socket exists', async (t) => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'cp-journald-helper-'));
    const composeDir = join(tempRoot, 'docker');
    mkdirSync(composeDir, { recursive: true });
    writeFileSync(join(composeDir, 'docker-compose.yml'), 'services: {}\n');
    writeFileSync(join(composeDir, 'docker-compose.journald.yml'), 'services: {}\n');
    const socketPath = join(tempRoot, 'journal.sock');
    const server = createServer();
    await new Promise<void>((resolvePromise, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => resolvePromise());
    });
    t.after(async () => {
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
      rmSync(tempRoot, { recursive: true, force: true });
    });

    const commonPath = resolve(projectRoot, 'scripts/lib/common.sh');
    const runHelper = (socket: string, composeFile?: string): string => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        APP_DIR: tempRoot,
        DOCKER_JOURNALD_SOCKET: socket,
      };
      delete env.COMPOSE_FILE;
      if (composeFile !== undefined) {
        env.COMPOSE_FILE = composeFile;
      }
      const result = spawnSync(
        'bash',
        [
          '-c',
          [
            'set -euo pipefail',
            `source ${JSON.stringify(commonPath)}`,
            'configure_compose_journald_overlay',
            'printf \'%s\' "${COMPOSE_FILE-__UNSET__}"',
          ].join('\n'),
        ],
        { env, encoding: 'utf8' }
      );
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };

    assert.equal(
      runHelper(socketPath),
      'docker-compose.yml:docker-compose.journald.yml',
      'socket present should select the journald overlay'
    );
    assert.equal(
      runHelper('/nonexistent-journald.socket'),
      '__UNSET__',
      'socket absent should leave COMPOSE_FILE untouched'
    );
    assert.equal(
      runHelper(socketPath, 'custom-compose.yml'),
      'custom-compose.yml',
      'an explicit COMPOSE_FILE must be respected'
    );
    assert.equal(
      runHelper('/nonexistent-journald.socket', 'custom-compose.yml'),
      'custom-compose.yml',
      'an explicit COMPOSE_FILE must be respected without the socket'
    );
  });

  void test('gateway resolves host.docker.internal for host-backed infrastructure', () => {
    const content = readFileSync(composePath, 'utf-8');
    const compose = parseYaml(content) as DockerCompose;

    assert.ok(compose.services['gateway'], 'Gateway service should exist');

    const gateway = compose.services['gateway'];
    assert.ok(
      gateway.image?.includes('${CLASSROOMPATH_GATEWAY_IMAGE'),
      'Gateway should support immutable image overrides via CLASSROOMPATH_GATEWAY_IMAGE'
    );
    assert.ok(
      gateway.extra_hosts?.includes('host.docker.internal:host-gateway'),
      'Gateway should resolve host.docker.internal for host-backed infrastructure'
    );
    assert.ok(
      gateway.volumes?.includes('/srv/classroompath/downloads:/app/react-spa/dist/downloads:ro'),
      'Gateway should mount the signed Firefox distribution directory into the public SPA asset root'
    );
  });

  void test('gateway has no OpenPath installer storage ownership', () => {
    const content = readFileSync(composePath, 'utf-8');
    const compose = parseYaml(content) as DockerCompose;
    const gateway = compose.services['gateway'];

    assert.ok(!gateway.environment?.some((value) => String(value).includes('OFFLINE')));
    assert.ok(
      !gateway.volumes?.some((value) => String(value).includes('windows-offline-installer')),
      'Gateway must not mount OpenPath installer storage'
    );
    assert.ok(!('windows-offline-installer-artifacts' in (compose.volumes ?? {})));
  });

  void test('OpenPath API owns canonical installer provisioning and storage', () => {
    const content = readFileSync(composePath, 'utf-8');
    const compose = parseYaml(content) as DockerCompose;
    const api = compose.services['api'];
    const provision = compose.services['windows-offline-installer-provision'];

    assert.ok(provision, 'Compose must define the OpenPath provisioner service');
    assert.ok(
      provision.image?.includes('${OPENPATH_API_IMAGE'),
      'Provisioner must use the same immutable OpenPath API image'
    );
    assert.ok(
      provision.environment?.some((value) =>
        String(value).startsWith('OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION=')
      )
    );
    assert.ok(
      provision.command?.join('\n').includes('dist/scripts/provision-windows-offline-installer.js')
    );
    assert.ok(
      provision.volumes?.includes(
        'windows_offline_installer_templates:/app/var/windows-offline-installer/templates'
      ),
      'the provisioner must receive the template volume read-write'
    );
    assert.equal(
      provision.volumes?.some((value) => value.includes('windows_offline_installer_artifacts')),
      false,
      'the provisioner must not receive the artifact volume'
    );
    assert.ok(
      api.volumes?.includes(
        'windows_offline_installer_templates:/app/var/windows-offline-installer/templates:ro'
      )
    );
    assert.ok(
      api.volumes?.includes(
        'windows_offline_installer_artifacts:/app/var/windows-offline-installer/artifacts:rw'
      )
    );
    assert.equal(
      api.volumes?.some(
        (value) => value.includes('windows_offline_installer_templates:') && !value.endsWith(':ro')
      ),
      false,
      'the API must never mount the template volume read-write'
    );
    assert.ok(
      content.includes(
        'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION=${OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION:?'
      )
    );
  });

  void test('SPA service is properly configured', () => {
    const content = readFileSync(composePath, 'utf-8');
    const compose = parseYaml(content) as DockerCompose;

    assert.ok(compose.services['spa'], 'SPA service should exist');

    const spa = compose.services['spa'];
    assert.ok(
      spa.image?.includes('${CLASSROOMPATH_SPA_IMAGE'),
      'SPA should support immutable image overrides via CLASSROOMPATH_SPA_IMAGE'
    );
    assert.ok(
      spa.image?.includes('nginx') ||
        (spa.build && spa.build.dockerfile.includes('Dockerfile.spa')),
      'SPA should use nginx image'
    );
    assert.ok(spa.depends_on?.includes('api'), 'SPA should depend on API');
  });

  void test('release runtime services pin the supported container platform', () => {
    const content = readFileSync(composePath, 'utf-8');
    const compose = parseYaml(content) as DockerCompose;
    const expectedPlatform = '${CLASSROOMPATH_CONTAINER_PLATFORM:-linux/amd64}';

    for (const serviceName of ['gateway', 'api', 'spa']) {
      assert.strictEqual(
        compose.services[serviceName]?.platform,
        expectedPlatform,
        `${serviceName} should run on the declared deploy target platform`
      );
    }
  });

  void test('services reference upstream/openpath (submodule)', () => {
    const content = readFileSync(composePath, 'utf-8');
    assert.ok(
      content.includes('upstream/openpath'),
      'Should reference OpenPath submodule for builds/volumes'
    );
  });

  void test('OpenPath API runtime image preserves Windows bootstrap assets and cwd', () => {
    const content = readFileSync(apiDockerfilePath, 'utf-8');
    const builderStage =
      content.split('FROM ${NODE_IMAGE} AS builder')[1]?.split('# Final production image')[0] ?? '';
    const runtimeStage = content.split('# Final production image')[1] ?? '';

    assert.ok(builderStage, 'Dockerfile.api should include a builder stage');
    assert.ok(runtimeStage, 'Dockerfile.api should include a final runtime stage');

    assert.ok(
      content.includes('COPY package-lock.json ./'),
      'Dockerfile.api should copy the lockfile explicitly for deterministic installs'
    );
    assert.ok(
      content.includes('COPY package.docker.json ./package.json'),
      'Dockerfile.api should use the dependency-only root manifest to avoid busting install cache on script-only changes'
    );
    assert.ok(
      content.includes('COPY shared/package.docker.json ./shared/package.json'),
      'Dockerfile.api should use the dependency-only shared manifest during npm ci'
    );
    assert.ok(
      content.includes('COPY domain-db/package.docker.json ./domain-db/package.json'),
      'Dockerfile.api should use the dependency-only domain-db manifest during npm ci'
    );
    assert.ok(
      content.includes('COPY api/package.docker.json ./api/package.json'),
      'Dockerfile.api should use the dependency-only api manifest during npm ci'
    );
    assert.ok(
      content.includes('--mount=type=cache,target=/root/.npm'),
      'Dockerfile.api should cache npm downloads across image builds'
    );
    assert.ok(
      builderStage.includes('COPY shared/ ./shared/'),
      'Builder image should copy shared sources into the TypeScript build context'
    );
    assert.ok(
      builderStage.includes('COPY domain-db/ ./domain-db/'),
      'Builder image should copy domain-db sources into the TypeScript build context'
    );
    assert.ok(
      builderStage.includes('RUN npm run build -w @openpath/domain-db'),
      'Builder image should build the domain-db workspace before the API'
    );
    assert.ok(
      builderStage.includes('COPY api/ ./api/'),
      'Builder image should copy API sources into the TypeScript build context'
    );
    assert.ok(
      !builderStage.includes('COPY windows/ ./windows/'),
      'Builder image should keep Windows bootstrap assets out of the expensive build cache'
    );
    assert.ok(
      !builderStage.includes('COPY runtime/ ./runtime/') &&
        !builderStage.includes('COPY runtime ./runtime'),
      'Builder image should keep shared runtime assets out of the expensive build cache'
    );
    assert.ok(
      !builderStage.includes('COPY firefox-extension/ ./firefox-extension/'),
      'Builder image should keep browser extension assets out of the expensive build cache'
    );
    assert.ok(
      !builderStage.includes('COPY VERSION ./VERSION'),
      'Builder image should keep VERSION out of the expensive build cache'
    );
    assert.ok(
      runtimeStage.includes('COPY windows/ ./windows/'),
      'Runtime image should include the Windows bootstrap scripts directly from the build context'
    );
    assert.ok(
      runtimeStage.includes(
        'COPY --from=rust-builder /src/windows/native-host/prebuilt ./windows/native-host/prebuilt'
      ),
      'Runtime image should stage the Rust Windows native host prebuilt from the rust-builder stage'
    );
    assert.ok(
      runtimeStage.indexOf('COPY windows/ ./windows/') <
        runtimeStage.indexOf(
          'COPY --from=rust-builder /src/windows/native-host/prebuilt ./windows/native-host/prebuilt'
        ),
      'The rust prebuilt copy must follow COPY windows/ so the prebuilt is not overwritten'
    );
    assert.ok(
      runtimeStage.indexOf('COPY windows/ ./windows/') <
        runtimeStage.indexOf(
          'COPY --from=rust-builder /src/windows/agent/prebuilt ./windows/agent/prebuilt'
        ),
      'Runtime image should stage the openpathd prebuilt after COPY windows/'
    );
    assert.ok(
      content.includes(
        'COPY windows/offline-installer/scripts/openpathd-source-hash.mjs ./windows/offline-installer/scripts/openpathd-source-hash.mjs'
      ),
      'rust-builder should copy the openpathd source hash script'
    );
    assert.match(
      content,
      /--target x86_64-pc-windows-msvc -p openpath-native-host -p openpathd;/,
      'rust-builder should compile both Windows executables'
    );
    assert.match(
      content,
      /stage_prebuilt openpathd windows\/agent\/prebuilt openpathd openpathd-source-hash\.mjs/,
      'rust-builder should stage openpathd with its prebuilt metadata'
    );
    assert.ok(
      content.includes('FROM --platform=$BUILDPLATFORM rust:1.100.1-bookworm AS rust-builder'),
      'Dockerfile.api should build the Rust Windows native host on the build platform'
    );
    assert.ok(
      content.includes('cargo xwin build --manifest-path Cargo.toml --locked --release'),
      'Dockerfile.api should compile openpath-native-host for x86_64-pc-windows-msvc'
    );
    assert.ok(
      content.includes('--mount=type=cache,target=/src/rust/target'),
      'rust-builder should cache the Cargo target directory'
    );
    assert.ok(
      runtimeStage.includes('COPY runtime/ ./runtime/') ||
        runtimeStage.includes('COPY runtime ./runtime'),
      'Runtime image should include shared runtime assets for Windows bootstrap'
    );
    assert.ok(
      runtimeStage.includes('COPY firefox-extension/ ./firefox-extension/'),
      'Runtime image should include browser extension assets for Windows bootstrap and Chromium rollout'
    );
    assert.ok(
      content.includes('COPY --from=builder /app/shared/package.json ./shared/package.json'),
      'Runtime image should restore the full shared package metadata after installing from the dependency-only manifest'
    );
    assert.ok(
      content.includes('COPY --from=builder /app/domain-db/package.json ./domain-db/package.json'),
      'Runtime image should restore the full domain-db package metadata after installing from the dependency-only manifest'
    );
    assert.ok(
      content.includes('COPY --from=builder /app/domain-db/dist ./domain-db/dist'),
      'Runtime image should include the built domain-db artifacts'
    );
    assert.ok(
      runtimeStage.includes('COPY VERSION ./VERSION'),
      'Runtime image should include VERSION for readServerVersion()'
    );
    assert.ok(
      content.includes('WORKDIR /app/api'),
      'Runtime image should start from /app/api so ../windows resolves correctly'
    );
    assert.ok(
      content.includes('CMD ["node", "dist/src/server.js"]'),
      'Runtime image should execute the API from the /app/api working directory'
    );
  });

  void test('API runtime image prepares both OpenPath installer roots before USER node', () => {
    const content = readFileSync(apiDockerfilePath, 'utf-8');
    const userNodeIndex = content.lastIndexOf('USER node');
    const runtimeSetup = content.slice(content.indexOf('# Final production image'), userNodeIndex);

    assert.ok(userNodeIndex >= 0, 'Dockerfile.api must keep node as the final runtime user');
    assert.match(
      runtimeSetup,
      /mkdir -p[\s\S]*\/app\/var\/windows-offline-installer\/templates[\s\S]*\/app\/var\/windows-offline-installer\/artifacts/u,
      'the image must create both canonical installer roots before dropping privileges'
    );
    assert.match(
      runtimeSetup,
      /chown -R node:node \/app/u,
      'the canonical installer roots must be owned by the node runtime user'
    );
    assert.match(
      runtimeSetup,
      /chmod 0755 \/app\/var\/windows-offline-installer\/templates/u,
      'the template root must be provisioner-writable and API-readable'
    );
    assert.match(
      runtimeSetup,
      /chmod 0700 \/app\/var\/windows-offline-installer\/artifacts/u,
      'the artifact root must remain private to the runtime user'
    );
    assert.ok(
      runtimeSetup.indexOf('chmod 0700 /app/var/windows-offline-installer/artifacts') <
        content.indexOf('USER node'),
      'installer root preparation must precede USER node'
    );
  });
});

void describe('Environment Configuration', () => {
  const envExamplePath = resolve(projectRoot, 'config/.env.example');
  const deployTargetsPath = resolve(projectRoot, 'config/deploy-targets.json');

  void test('.env.example exists', () => {
    assert.ok(existsSync(envExamplePath), '.env.example should exist');
  });

  void test('.env.example contains required variables', () => {
    const content = readFileSync(envExamplePath, 'utf-8');
    const requiredVars = [
      'PORT',
      'PUBLIC_URL',
      'JWT_SECRET',
      'DATABASE_URL',
      'CORS_ORIGINS',
      'JWT_ACCESS_EXPIRY',
      'JWT_REFRESH_EXPIRY',
    ];

    for (const envVar of requiredVars) {
      assert.ok(content.includes(envVar), `Required variable ${envVar} should be documented`);
    }
  });

  void test('.env.example documents the email delivery contract for deployed environments', () => {
    const content = readFileSync(envExamplePath, 'utf-8');
    const requiredVars = [
      'RESEND_API_KEY',
      'RESEND_FROM_EMAIL',
      'CP_FAKE_EMAIL_DELIVERY',
      'CP_EMAIL_PREFLIGHT_MODE',
    ];

    for (const envVar of requiredVars) {
      assert.ok(content.includes(envVar), `Email delivery variable ${envVar} should be documented`);
    }
  });

  void test('.env.example documents the pinned Linux agent enrollment version', () => {
    const content = readFileSync(envExamplePath, 'utf-8');

    assert.ok(
      content.includes('OPENPATH_LINUX_AGENT_VERSION'),
      'Deploy config should document the Linux agent package version pin used by OpenPath enrollment'
    );
  });

  void test('.env.example documents canonical Windows offline installer pins and storage', () => {
    const content = readFileSync(envExamplePath, 'utf-8');
    for (const envVar of [
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION',
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT',
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG',
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256',
      'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_DIR',
      'OPENPATH_WINDOWS_OFFLINE_ARTIFACTS_DIR',
      'OPENPATH_WINDOWS_OFFLINE_TOKEN_TTL_HOURS',
      'OPENPATH_WINDOWS_OFFLINE_DOWNLOAD_TTL_MINUTES',
      'OPENPATH_WINDOWS_OFFLINE_DOWNLOAD_MAX_ATTEMPTS',
      'OPENPATH_WINDOWS_OFFLINE_ARTIFACT_RETENTION_HOURS',
      'OPENPATH_GITHUB_REPO',
    ]) {
      assert.ok(content.includes(envVar), `${envVar} should be documented`);
    }
    assert.doesNotMatch(content, /CP_OFFLINE_INSTALLER_/);
  });

  void test('.env.example does not contain actual secrets', () => {
    const content = readFileSync(envExamplePath, 'utf-8');
    const lines = content.split('\n');

    for (const line of lines) {
      if (
        line.includes('SECRET') ||
        line.includes('PASSWORD') ||
        (line.includes('TOKEN') && !line.includes('TOKEN_TTL'))
      ) {
        const [key, value] = line.split('=');
        if (key && value && !line.startsWith('#')) {
          assert.ok(
            value.trim() === '' ||
              value.includes('your-') ||
              value.includes('generate') ||
              value.includes('example'),
            `${key} should not contain actual secret value`
          );
        }
      }
    }
  });

  void test('deploy-targets.json contains only public placeholders', () => {
    assert.ok(existsSync(deployTargetsPath), 'config/deploy-targets.json should exist');

    const targets = JSON.parse(readFileSync(deployTargetsPath, 'utf-8')) as {
      staging?: { publicUrl?: string; canaryPublicUrl?: string; containerPlatform?: string };
      production?: { publicUrl?: string; canaryPublicUrl?: string; containerPlatform?: string };
    };

    assert.strictEqual(
      targets.staging?.publicUrl.endsWith('.invalid'),
      true,
      'Staging public URL should be a placeholder in the public repo'
    );
    assert.strictEqual(
      targets.production?.publicUrl.endsWith('.invalid'),
      true,
      'Production public URL should be a placeholder in the public repo'
    );
    assert.strictEqual(
      targets.staging?.canaryPublicUrl.endsWith('.invalid'),
      true,
      'Staging canary URL should be a placeholder in the public repo'
    );
    assert.strictEqual(
      targets.production?.canaryPublicUrl.endsWith('.invalid'),
      true,
      'Production canary URL should be a placeholder in the public repo'
    );
    assert.strictEqual(
      targets.staging?.containerPlatform,
      'linux/amd64',
      'Staging deploy target should explicitly declare the supported image platform'
    );
    assert.strictEqual(
      targets.production?.containerPlatform,
      'linux/arm64',
      'Production deploy target should match the existing ARM64 server platform'
    );
  });

  void test('package scripts resolve smoke and release targets from deploy-targets.mjs', () => {
    const packageJson = readFileSync(resolve(projectRoot, 'package.json'), 'utf-8');

    assert.ok(
      packageJson.includes('scripts/deploy-targets.mjs get staging publicUrl'),
      'Staging scripts should resolve the canonical URL from deploy-targets.mjs'
    );
    assert.ok(
      packageJson.includes('scripts/deploy-targets.mjs get production publicUrl'),
      'Production smoke script should resolve the canonical URL from deploy-targets.mjs'
    );
  });

  void test('deploy-targets.mjs accepts private environment overrides', () => {
    const output = execFileSync(
      process.execPath,
      ['scripts/deploy-targets.mjs', 'get', 'production', 'publicUrl'],
      {
        cwd: projectRoot,
        env: {
          ...process.env,
          CLASSROOMPATH_PRODUCTION_PUBLIC_URL: 'https://production.example.test',
        },
        encoding: 'utf8',
      }
    ).trim();

    assert.strictEqual(output, 'https://production.example.test');
  });

  void test('deploy-targets.mjs does not derive public URLs from SSH host variables', () => {
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          ['scripts/deploy-targets.mjs', 'get', 'production', 'publicUrl'],
          {
            cwd: projectRoot,
            env: {
              ...process.env,
              CLASSROOMPATH_DEPLOY_TARGETS_FILE: 'config/deploy-targets.json',
              DEPLOY_HOST: 'ssh-only.example.test',
              STAGING_DEPLOY_HOST: 'staging-ssh-only.example.test',
            },
            encoding: 'utf8',
          }
        ),
      /\.invalid values/,
      'SSH host variables must not satisfy deploy-target public URL resolution'
    );
  });
});

void describe('Nginx Configuration', () => {
  const nginxPath = resolve(projectRoot, 'config/nginx.conf');

  void test('nginx.conf exists', () => {
    assert.ok(existsSync(nginxPath), 'nginx.conf should exist');
  });

  void test('nginx.conf has HTTPS redirect', () => {
    const content = readFileSync(nginxPath, 'utf-8');
    assert.ok(content.includes('return 301 https://'), 'Should redirect HTTP to HTTPS');
  });

  void test('nginx.conf has security headers', () => {
    const content = readFileSync(nginxPath, 'utf-8');
    const requiredHeaders = ['X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy'];

    for (const header of requiredHeaders) {
      assert.ok(content.includes(header), `Security header ${header} should be configured`);
    }
  });

  void test('nginx.conf proxies API endpoints correctly', () => {
    const content = readFileSync(nginxPath, 'utf-8');
    const requiredLocations = ['/api/', '/trpc/', '/health', '/w/'];

    for (const location of requiredLocations) {
      assert.ok(
        content.includes(`location ${location}`),
        `Should have location block for ${location}`
      );
    }
  });

  void test('nginx.conf has SPA fallback for client-side routing', () => {
    const content = readFileSync(nginxPath, 'utf-8');
    assert.ok(
      content.includes('try_files') && content.includes('/index.html'),
      'Should have SPA fallback to index.html'
    );
  });

  void test('nginx.conf reserves SEO public routes for gateway SSR before the SPA fallback', () => {
    const content = readFileSync(nginxPath, 'utf-8');

    assert.ok(
      content.includes('location = / {') && content.includes('proxy_pass http://127.0.0.1:3000;'),
      'Should proxy the landing page to the gateway for SSR'
    );
    assert.ok(
      content.includes('location = /pricing {') && content.includes('location = /pricing/ {'),
      'Should proxy pricing routes to the gateway for SSR'
    );
  });

  void test('nginx.conf has static asset caching', () => {
    const content = readFileSync(nginxPath, 'utf-8');
    assert.ok(
      content.includes('expires') && content.includes('Cache-Control'),
      'Should have cache headers for static assets'
    );
  });
});

void describe('Submodule Structure', () => {
  const submodulePath = resolve(projectRoot, 'upstream/openpath');

  void test('OpenPath submodule directory exists', () => {
    assert.ok(existsSync(submodulePath), 'upstream/openpath submodule should exist');
  });

  void test('OpenPath submodule has package.json', () => {
    const pkgPath = resolve(submodulePath, 'package.json');
    assert.ok(existsSync(pkgPath), 'OpenPath should have package.json (submodule initialized)');
  });

  void test('OpenPath submodule has required workspaces', () => {
    const pkgPath = resolve(submodulePath, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { workspaces?: string[] };

    const workspaces = pkg.workspaces ?? [];

    // OpenPath historically had a legacy `spa` workspace; it has since been replaced by `react-spa`.
    // ClassroomPath should be compatible with either layout.
    assert.ok(workspaces.includes('api'), 'OpenPath should have api workspace');
    assert.ok(workspaces.includes('shared'), 'OpenPath should have shared workspace');
    assert.ok(workspaces.includes('domain-db'), 'OpenPath should have domain-db workspace');
    assert.ok(
      workspaces.includes('react-spa') || workspaces.includes('spa'),
      'OpenPath should have react-spa (or legacy spa) workspace'
    );
  });
});
