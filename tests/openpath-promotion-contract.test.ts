import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';

import {
  DEFAULT_OPENPATH_PROMOTION_CONTRACTS_V2_BASE_URL,
  SUPPORTED_OPENPATH_PROMOTION_INTERFACES,
  buildOpenPathPromotionContractUrl,
  classifyOpenPathPublisherRuns,
  createOpenPathPublisherStatusReader,
  parseOpenPathPromotionContractBytes,
  resolveOpenPathPromotionContract,
} from '../scripts/lib/openpath-promotion-contract.mjs';
import { parseOpenPathPromotionContractCliArgs } from '../scripts/resolve-openpath-promotion-contract.mjs';

const openpathSha = 'a3846d6cbbb5c816d12dc4c5a60409760e121b90';
const otherSha = '0123456789abcdef0123456789abcdef01234567';
const hash = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function buildContract(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2,
    openpathSha,
    openpathVersion: '4.1.0',
    interfaces: { ...SUPPORTED_OPENPATH_PROMOTION_INTERFACES },
    components: {
      linuxAgent: {
        sourceSha: openpathSha,
        inputsSha256: hash,
        packageName: 'openpath-dnsmasq',
        packageVersion: '0.0.20260830211724-1',
        aptSuite: 'unstable',
        filename: 'pool/unstable/main/openpath-dnsmasq_0.0.20260830211724-1_amd64.deb',
        sha256: hash,
      },
      windowsOfflineInstaller: {
        sourceSha: openpathSha,
        inputsSha256: hash,
        version: '4.1.0',
        releaseTag: 'scripts-v4.1.0-a3846d6',
        templateAsset: 'OpenPath-Windows-Setup-Template.exe',
        templateSha256: hash,
        payloadManifestAsset: 'payload-manifest.json',
        payloadManifestSha256: hash,
      },
      browserPolicy: {
        sourceSha: openpathSha,
        inputsSha256: hash,
        firefoxExtensionVersion: '2.0.1',
        browserPolicySpecSha256: hash,
      },
    },
    ...overrides,
  };
}

function contractBytes(contract = buildContract()) {
  return Buffer.from(JSON.stringify(contract, null, 2) + '\n', 'utf8');
}

function responseFor(bytes: Buffer, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as Response;
}

describe('exact OpenPath v2 promotion contract', () => {
  test('builds only the immutable v2 URL for the full OpenPath SHA', () => {
    assert.equal(
      DEFAULT_OPENPATH_PROMOTION_CONTRACTS_V2_BASE_URL,
      'https://raw.githubusercontent.com/balejosg/OpenPath/gh-pages/promotion-contracts/v2'
    );
    assert.equal(
      buildOpenPathPromotionContractUrl({ openpathSha }),
      DEFAULT_OPENPATH_PROMOTION_CONTRACTS_V2_BASE_URL + '/' + openpathSha + '.json'
    );
  });

  test('preserves downloaded bytes and hashes those bytes, not reserialized JSON', () => {
    const bytes = Buffer.from('\n' + JSON.stringify(buildContract(), null, 2) + '\n\n', 'utf8');
    const result = parseOpenPathPromotionContractBytes(bytes, { expectedOpenpathSha: openpathSha });

    assert.deepEqual(result.contract, buildContract());
    assert.deepEqual(result.contractBytes, bytes);
    assert.equal(result.contractSha256, createHash('sha256').update(bytes).digest('hex'));
  });

  test('fetches exactly one contract URL and never searches ancestors or mutable refs', async () => {
    const bytes = contractBytes();
    const requests: string[] = [];
    const result = await resolveOpenPathPromotionContract({
      openpathSha,
      fetchImpl: async (url: string) => {
        requests.push(url);
        return responseFor(bytes);
      },
    });

    assert.deepEqual(requests, [
      DEFAULT_OPENPATH_PROMOTION_CONTRACTS_V2_BASE_URL + '/' + openpathSha + '.json',
    ]);
    assert.equal(result.openpathSha, openpathSha);
    assert.equal(result.contract.openpathSha, openpathSha);
    assert.match(result.contractSha256, /^[0-9a-f]{64}$/);
  });

  test('fails closed when the response cannot expose the downloaded bytes', async () => {
    await assert.rejects(
      resolveOpenPathPromotionContract({
        openpathSha,
        fetchImpl: async () =>
          ({ ok: true, status: 200, text: async () => contractBytes() }) as Response,
      }),
      /exact OpenPath v2 promotion contract download failed: exact OpenPath v2 promotion contract response has no body reader/
    );
  });

  test('fails closed when the exact contract is unavailable', async () => {
    await assert.rejects(
      resolveOpenPathPromotionContract({
        openpathSha,
        fetchImpl: async () => responseFor(Buffer.from('missing'), 404),
      }),
      /exact OpenPath v2 promotion contract download failed.*404/
    );
  });

  test('retries a 404 publication gap until the exact contract appears', async () => {
    const bytes = contractBytes();
    const sleeps: number[] = [];
    let attempts = 0;
    const result = await resolveOpenPathPromotionContract({
      openpathSha,
      waitSeconds: 60,
      logImpl: () => {},
      sleepImpl: async (ms: number) => {
        sleeps.push(ms);
      },
      fetchImpl: async () => {
        attempts += 1;
        return attempts === 1 ? responseFor(Buffer.from('missing'), 404) : responseFor(bytes);
      },
    });

    assert.equal(attempts, 2);
    assert.deepEqual(sleeps, [30000]);
    assert.equal(result.contract.openpathSha, openpathSha);
  });

  test('notices each 404 retry on the injected logger', async () => {
    const bytes = contractBytes();
    const notices: string[] = [];
    let attempts = 0;
    await resolveOpenPathPromotionContract({
      openpathSha,
      waitSeconds: 60,
      logImpl: (message: string) => {
        notices.push(message);
      },
      sleepImpl: async () => {},
      fetchImpl: async () => {
        attempts += 1;
        return attempts === 1 ? responseFor(Buffer.from('missing'), 404) : responseFor(bytes);
      },
    });

    assert.equal(notices.length, 1);
    assert.match(notices[0], /not published yet \(HTTP 404\)/);
    assert.match(notices[0], /retrying in 30s \(60s left\)/);
  });

  test('fails closed when the 404 gap outlives the wait budget', async () => {
    const sleeps: number[] = [];
    let attempts = 0;
    let clock = 0;
    await assert.rejects(
      resolveOpenPathPromotionContract({
        openpathSha,
        waitSeconds: 60,
        logImpl: () => {},
        nowImpl: () => clock,
        sleepImpl: async (ms: number) => {
          sleeps.push(ms);
          clock += ms;
        },
        fetchImpl: async () => {
          attempts += 1;
          return responseFor(Buffer.from('missing'), 404);
        },
      }),
      /exact OpenPath v2 promotion contract download failed: HTTP 404/
    );

    assert.equal(attempts, 3);
    assert.deepEqual(sleeps, [30000, 30000]);
  });

  test('does not retry non-404 failures even with a wait budget', async () => {
    const sleeps: number[] = [];
    let attempts = 0;
    await assert.rejects(
      resolveOpenPathPromotionContract({
        openpathSha,
        waitSeconds: 60,
        sleepImpl: async (ms: number) => {
          sleeps.push(ms);
        },
        fetchImpl: async () => {
          attempts += 1;
          return responseFor(Buffer.from('server error'), 500);
        },
      }),
      /exact OpenPath v2 promotion contract download failed: HTTP 500/
    );

    assert.equal(attempts, 1);
    assert.deepEqual(sleeps, []);
  });

  test('fails closed when contract.openpathSha differs from the requested SHA', () => {
    const contract = buildContract({ openpathSha: otherSha });

    assert.throws(
      () =>
        parseOpenPathPromotionContractBytes(contractBytes(contract), {
          expectedOpenpathSha: openpathSha,
        }),
      /does not match the exact OpenPath SHA/
    );
  });

  test('accepts component provenance from an exact OpenPath contract when it is an ancestor', () => {
    const contract = buildContract();
    (contract.components as Record<string, Record<string, unknown>>).linuxAgent.sourceSha =
      otherSha;

    const parsed = parseOpenPathPromotionContractBytes(contractBytes(contract), {
      expectedOpenpathSha: openpathSha,
    });
    assert.equal(parsed.contract.components.linuxAgent.sourceSha, otherSha);
  });

  test('fails closed for unsupported schema, interface, and incomplete component data', () => {
    assert.throws(
      () =>
        parseOpenPathPromotionContractBytes(contractBytes(buildContract({ schemaVersion: 1 })), {
          expectedOpenpathSha: openpathSha,
        }),
      /schemaVersion must be 2/
    );

    assert.throws(
      () =>
        parseOpenPathPromotionContractBytes(
          contractBytes({
            ...buildContract(),
            interfaces: { ...SUPPORTED_OPENPATH_PROMOTION_INTERFACES, readiness: 2 },
          }),
          { expectedOpenpathSha: openpathSha }
        ),
      /interfaces.readiness must be 1/
    );

    const incomplete = buildContract();
    delete (incomplete.components as Record<string, unknown>).browserPolicy;
    assert.throws(
      () =>
        parseOpenPathPromotionContractBytes(contractBytes(incomplete), {
          expectedOpenpathSha: openpathSha,
        }),
      /components.browserPolicy is required/
    );
  });
});

describe('OpenPath promotion contract resolver CLI', () => {
  test('accepts --pending-wait-seconds as a non-negative integer, defaulting to 0', () => {
    assert.equal(
      parseOpenPathPromotionContractCliArgs(['--openpath-sha', openpathSha]).pendingWaitSeconds,
      0
    );
    assert.equal(
      parseOpenPathPromotionContractCliArgs([
        '--openpath-sha',
        openpathSha,
        '--pending-wait-seconds',
        '14400',
      ]).pendingWaitSeconds,
      14400
    );
    for (const value of ['', '-1', '1.5', '--json']) {
      assert.throws(
        () =>
          parseOpenPathPromotionContractCliArgs([
            '--openpath-sha',
            openpathSha,
            '--pending-wait-seconds',
            value,
          ]),
        /--pending-wait-seconds requires a non-negative integer value/
      );
    }
  });

  test('accepts --wait-seconds only with an explicit non-negative integer value', () => {
    assert.equal(
      parseOpenPathPromotionContractCliArgs(['--openpath-sha', openpathSha, '--wait-seconds', '0'])
        .waitSeconds,
      0
    );
    assert.equal(
      parseOpenPathPromotionContractCliArgs([
        '--openpath-sha',
        openpathSha,
        '--wait-seconds',
        '900',
      ]).waitSeconds,
      900
    );
    assert.equal(
      parseOpenPathPromotionContractCliArgs(['--openpath-sha', openpathSha]).waitSeconds,
      0
    );

    for (const argv of [
      ['--openpath-sha', openpathSha, '--wait-seconds'],
      ['--openpath-sha', openpathSha, '--wait-seconds', ''],
      ['--openpath-sha', openpathSha, '--wait-seconds', '-1'],
      ['--openpath-sha', openpathSha, '--wait-seconds', '1.5'],
      ['--openpath-sha', openpathSha, '--wait-seconds', '--json'],
    ]) {
      assert.throws(
        () => parseOpenPathPromotionContractCliArgs(argv),
        /--wait-seconds requires a non-negative integer value/
      );
    }
  });
});

describe('OpenPath promotion contract publisher diagnosis', () => {
  const run = (overrides: Record<string, unknown>) => ({
    head_sha: openpathSha,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/o/openpath/actions/runs/1',
    created_at: '2026-12-06T10:00:00Z',
    ...overrides,
  });

  test('classifies push and workflow_dispatch runs for the exact SHA, newest first', () => {
    assert.equal(classifyOpenPathPublisherRuns([], openpathSha).state, 'none');
    assert.equal(
      classifyOpenPathPublisherRuns(
        [run({ event: 'schedule' }), run({ head_sha: otherSha })],
        openpathSha
      ).state,
      'none',
      'other events and other SHAs do not count'
    );
    assert.equal(
      classifyOpenPathPublisherRuns(
        [run({ event: 'push', status: 'in_progress', conclusion: null })],
        openpathSha
      ).state,
      'pending',
      'main push runs publish the contract too, so an in-flight push run is worth waiting for'
    );
    const dispatchAfterPush = classifyOpenPathPublisherRuns(
      [
        run({ event: 'push', conclusion: 'cancelled', created_at: '2026-12-06T09:00:00Z' }),
        run({ status: 'in_progress', conclusion: null, created_at: '2026-12-06T09:05:00Z' }),
      ],
      openpathSha
    );
    assert.equal(dispatchAfterPush.state, 'pending', 'the newest run wins across events');
    assert.equal(
      classifyOpenPathPublisherRuns([run({ status: 'queued', conclusion: null })], openpathSha)
        .state,
      'pending'
    );
    assert.equal(
      classifyOpenPathPublisherRuns([run({ conclusion: 'failure' })], openpathSha).state,
      'failed'
    );
    const newest = classifyOpenPathPublisherRuns(
      [
        run({ conclusion: 'failure', created_at: '2026-12-06T09:00:00Z' }),
        run({ status: 'in_progress', conclusion: null, created_at: '2026-12-06T11:00:00Z' }),
      ],
      openpathSha
    );
    assert.equal(newest.state, 'pending');
    assert.equal(newest.status, 'in_progress');
  });

  function resolveWith404(publisher: Record<string, unknown>, waitSeconds = 60) {
    let attempts = 0;
    let clock = 0;
    const notices: string[] = [];
    const promise = resolveOpenPathPromotionContract({
      openpathSha,
      waitSeconds,
      logImpl: (message: string) => {
        notices.push(message);
      },
      nowImpl: () => clock,
      sleepImpl: async (ms: number) => {
        clock += ms;
      },
      fetchImpl: async () => {
        attempts += 1;
        return responseFor(Buffer.from('missing'), 404);
      },
      publisherStatusImpl: async () => publisher as never,
    });
    return { promise, getAttempts: () => attempts, notices };
  }

  test('fails immediately with the dispatch remedy when no publisher run exists', async () => {
    const { promise, getAttempts } = resolveWith404({ state: 'none' }, 7200);
    await assert.rejects(
      promise,
      /HTTP 404; no run of OpenPath 'Release Installation Scripts' exists for a3846d6c[0-9a-f]+[\s\S]*Dispatch release-scripts\.yml/u
    );
    assert.equal(getAttempts(), 1, 'must not wait for a contract nobody will publish');
  });

  test('fails immediately when the publisher run failed', async () => {
    const { promise, getAttempts } = resolveWith404(
      {
        state: 'failed',
        conclusion: 'failure',
        url: 'https://github.com/o/openpath/actions/runs/9',
      },
      7200
    );
    await assert.rejects(
      promise,
      /finished failure without publishing the contract[\s\S]*runs\/9/u
    );
    assert.equal(getAttempts(), 1);
  });

  test('waits while the publisher is pending and reports it in notices and the timeout', async () => {
    const { promise, getAttempts, notices } = resolveWith404({
      state: 'pending',
      status: 'queued',
      createdAt: '2026-12-06T10:00:00Z',
      url: 'https://github.com/o/openpath/actions/runs/7',
    });
    await assert.rejects(
      promise,
      /HTTP 404; OpenPath 'Release Installation Scripts' run for [0-9a-f]+ is queued since 2026-12-06T10:00:00Z[\s\S]*rerun this job after it completes/u
    );
    assert.equal(getAttempts(), 3);
    assert.match(notices[0], /is queued since/u);
  });

  function resolveWithPublisherSequence(
    states: Array<Record<string, unknown>>,
    {
      waitSeconds,
      pendingWaitSeconds,
      publishAfterAttempts = Infinity,
    }: {
      waitSeconds: number;
      pendingWaitSeconds?: number;
      publishAfterAttempts?: number;
    }
  ) {
    let attempts = 0;
    let clock = 0;
    const promise = resolveOpenPathPromotionContract({
      openpathSha,
      waitSeconds,
      pendingWaitSeconds,
      logImpl: () => {},
      nowImpl: () => clock,
      sleepImpl: async (ms: number) => {
        clock += ms;
      },
      fetchImpl: async () => {
        attempts += 1;
        return attempts > publishAfterAttempts
          ? responseFor(contractBytes())
          : responseFor(Buffer.from('missing'), 404);
      },
      publisherStatusImpl: async () => states[Math.min(attempts - 1, states.length - 1)] as never,
    });
    return { promise, getAttempts: () => attempts, elapsedSeconds: () => clock / 1000 };
  }

  test('a pending publisher extends the wait up to the pending budget', async () => {
    const pending = { state: 'pending', status: 'in_progress' };
    const { promise, getAttempts } = resolveWithPublisherSequence(
      Array.from({ length: 200 }, () => pending),
      { waitSeconds: 60, pendingWaitSeconds: 3600, publishAfterAttempts: 100 }
    );
    const result = await promise;
    assert.equal(result.openpathSha, openpathSha);
    assert.equal(getAttempts(), 101, 'must outlast waitSeconds while the publisher is in flight');
  });

  test('the pending budget is a hard cap', async () => {
    const { promise, elapsedSeconds } = resolveWithPublisherSequence(
      [{ state: 'pending', status: 'in_progress' }],
      { waitSeconds: 60, pendingWaitSeconds: 600 }
    );
    await assert.rejects(promise, /HTTP 404; .*is in_progress/u);
    assert.ok(elapsedSeconds() <= 600, `waited ${elapsedSeconds()}s past the 600s cap`);
    assert.ok(elapsedSeconds() >= 570, `gave up early at ${elapsedSeconds()}s`);
  });

  test('a publisher that finished keeps only the base grace window after it finished', async () => {
    // 10 pending polls (300s), then the run succeeds: only waitSeconds (60s) more.
    const states = [
      ...Array.from({ length: 10 }, () => ({ state: 'pending', status: 'in_progress' })),
      { state: 'succeeded', url: 'https://github.com/o/openpath/actions/runs/5' },
    ];
    const { promise, elapsedSeconds } = resolveWithPublisherSequence(states, {
      waitSeconds: 60,
      pendingWaitSeconds: 3600,
    });
    await assert.rejects(promise, /HTTP 404; .*succeeded/u);
    assert.ok(
      elapsedSeconds() <= 300 + 60,
      `waited ${elapsedSeconds()}s after the publisher finished`
    );
  });

  test('pendingWaitSeconds defaults to the base wait', async () => {
    const { promise, getAttempts } = resolveWithPublisherSequence(
      [{ state: 'pending', status: 'queued' }],
      { waitSeconds: 60 }
    );
    await assert.rejects(promise, /is queued/u);
    assert.equal(getAttempts(), 3);
  });

  test('keeps waiting through an unknown publisher status', async () => {
    const { promise, getAttempts } = resolveWith404({ state: 'unknown', detail: 'HTTP 403' });
    await assert.rejects(promise, /HTTP 404; .*status for [0-9a-f]+ is unknown \(HTTP 403\)/u);
    assert.equal(getAttempts(), 3);
  });

  test('status reader queries the publisher workflow runs for the exact SHA and degrades on errors', async () => {
    const urls: string[] = [];
    const reader = createOpenPathPublisherStatusReader({
      repo: 'o/openpath',
      sha: openpathSha,
      token: 't',
      fetchImpl: (async (url: URL) => {
        urls.push(String(url));
        return new Response(
          JSON.stringify({ workflow_runs: [run({ status: 'queued', conclusion: null })] }),
          { status: 200 }
        );
      }) as unknown as typeof fetch,
    });
    assert.equal((await reader()).state, 'pending');
    assert.match(
      urls[0],
      new RegExp(
        `/repos/o/openpath/actions/workflows/release-scripts\\.yml/runs\\?head_sha=${openpathSha}`
      )
    );

    const failing = createOpenPathPublisherStatusReader({
      repo: 'o/openpath',
      sha: openpathSha,
      fetchImpl: (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch,
    });
    assert.deepEqual(await failing(), { state: 'unknown', detail: 'runs API returned HTTP 500' });
  });

  test('CLI accepts --publisher-repo only as <owner>/<repo>', () => {
    assert.equal(
      parseOpenPathPromotionContractCliArgs([
        '--openpath-sha',
        openpathSha,
        '--publisher-repo',
        'balejosg/openpath',
      ]).publisherRepo,
      'balejosg/openpath'
    );
    assert.equal(
      parseOpenPathPromotionContractCliArgs(['--openpath-sha', openpathSha]).publisherRepo,
      ''
    );
    assert.throws(
      () => parseOpenPathPromotionContractCliArgs(['--publisher-repo', 'not a repo']),
      /--publisher-repo requires an <owner>\/<repo> value/
    );
  });
});
