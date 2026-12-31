import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildPromotionReadyMessage,
  buildPromotionReadySummary,
  parseChangedFiles,
  parseRemoteVersionTags,
  resolveNextPromotionTag,
} from '../scripts/lib/promotion-announcement.mjs';
import { describePromotion } from '../scripts/describe-promotion.mjs';

const temporaryRoots: string[] = [];
const RC_RUN_ID = '123';
const CANDIDATE_SHA = 'a'.repeat(40);
const PROMOTED_SHA = 'e'.repeat(40);
const PREVIOUS_OPENPATH_SHA = 'b'.repeat(40);
const CANDIDATE_OPENPATH_SHA = 'c'.repeat(40);

function makeTempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'promotion-describe-'));
  temporaryRoots.push(root);
  return root;
}

function writeState(root: string, state: Record<string, unknown>) {
  const stateDir = join(root, 'lab-promotion-state');
  mkdirSync(stateDir, { recursive: true });
  const stateFile = join(stateDir, 'state.json');
  writeFileSync(stateFile, `${JSON.stringify(state)}\n`, 'utf8');
  return stateFile;
}

function successfulRun() {
  return {
    databaseId: RC_RUN_ID,
    headSha: CANDIDATE_SHA,
    status: 'completed',
    conclusion: 'success',
    event: 'push',
    workflowName: 'Release Candidate Images',
  };
}

type CandidateCheckContext = { resultFile: string };
type CandidateCheckResult = { status: number; stdout: string; stderr: string };

function canaryCheck({
  result = 'passed',
  openpathSha = CANDIDATE_OPENPATH_SHA,
  status = 0,
  stdout = '',
  stderr = '',
  writeResult = true,
  rawResult,
}: {
  result?: string;
  openpathSha?: string;
  status?: number;
  stdout?: string;
  stderr?: string;
  writeResult?: boolean;
  rawResult?: string;
} = {}) {
  return ({ resultFile }: CandidateCheckContext): CandidateCheckResult => {
    if (writeResult) {
      writeFileSync(resultFile, rawResult ?? JSON.stringify({ openpathSha, result }), 'utf8');
    }
    return { status, stdout, stderr };
  };
}

const passedCandidateCheck = canaryCheck({ result: 'passed' });

function fakeRunGit(versionFiles: string[], toolFiles: string[], calls: string[] = []) {
  return (args: string[]) => {
    const command = args.join(' ');
    calls.push(command);
    if (command.startsWith('ls-remote')) {
      return '1111111111111111111111111111111111111111\trefs/tags/v1.2.9\n2222222222222222222222222222222222222222\trefs/tags/v1.2.10\n';
    }
    if (command === 'rev-parse v1.2.10:upstream/openpath') {
      return `${PREVIOUS_OPENPATH_SHA}\n`;
    }
    if (command === `rev-parse ${CANDIDATE_SHA}:upstream/openpath`) {
      return `${CANDIDATE_OPENPATH_SHA}\n`;
    }
    if (command === `merge-base --is-ancestor ${CANDIDATE_SHA} ${PROMOTED_SHA}`) {
      return '';
    }
    if (
      command ===
      `diff --name-only v1.2.10 ${CANDIDATE_SHA} -- .github scripts docker config package.json package-lock.json`
    ) {
      return `${versionFiles.join('\n')}\n`;
    }
    if (
      command ===
      `diff --name-only ${CANDIDATE_SHA} ${PROMOTED_SHA} -- .github scripts docker config package.json package-lock.json`
    ) {
      return `${toolFiles.join('\n')}\n`;
    }
    throw new Error(`unexpected git command: ${command}`);
  };
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('promotion tag resolution', () => {
  test('resolves the highest patch tag and the next patch tag', () => {
    const output = [
      'aaa\trefs/tags/v1.2.9',
      'bbb\trefs/tags/v1.2.10',
      'ccc\trefs/tags/v1.10.1',
      'ddd\trefs/tags/v2.0.0',
      'eee\trefs/tags/not-a-version',
    ].join('\n');
    assert.equal(parseRemoteVersionTags(output).length, 4);
    assert.deepEqual(resolveNextPromotionTag(output), {
      previousTag: 'v2.0.0',
      nextTag: 'v2.0.1',
    });
  });

  test('fails when no production version tag exists', () => {
    assert.throws(() => resolveNextPromotionTag(''), /No remote vX\.Y\.Z tags/u);
  });

  test('parses changed file lists cleanly', () => {
    assert.deepEqual(parseChangedFiles('scripts/a.sh\n\n .github/workflows/x.yml \n'), [
      'scripts/a.sh',
      '.github/workflows/x.yml',
    ]);
  });
});

describe('promotion ready Telegram notice', () => {
  const base = {
    tag: 'v1.2.11',
    commit: CANDIDATE_SHA,
    previousTag: 'v1.2.10',
    runUrl: 'https://github.example/runs/123',
    openpathChanged: true,
  };

  test('announces zero changed files in both lists', () => {
    const message = buildPromotionReadyMessage({
      ...base,
      versionFiles: [],
      toolFiles: [],
    });
    assert.match(message, /^Promoción lista: falta tu visto bueno/mu);
    assert.match(message, /Versión: v1\.2\.11/u);
    assert.match(message, /Commit: a{40}/u);
    assert.match(message, /Etiqueta anterior: v1\.2\.10/u);
    assert.match(message, /Flujo: https:\/\/github\.example\/runs\/123/u);
    assert.match(message, /Cambia OpenPath: sí/u);
    assert.match(message, /En la versión: 0/u);
    assert.match(message, /En las herramientas que la promueven: 0/u);
    assert.doesNotMatch(message, /^- /mu);
  });

  test('announces three version files and one tool file in full', () => {
    const versionFiles = [
      '.github/workflows/deploy.yml',
      'scripts/deploy-production-remote.sh',
      'docker/docker-compose.yml',
    ];
    const toolFiles = ['config/deploy-targets.json'];
    const message = buildPromotionReadyMessage({
      ...base,
      openpathChanged: false,
      versionFiles,
      toolFiles,
    });
    assert.match(message, /Cambia OpenPath: no/u);
    assert.match(message, /En la versión: 3/u);
    assert.match(message, /En las herramientas que la promueven: 1/u);
    for (const file of versionFiles) assert.ok(message.includes(`- ${file}`), file);
    assert.ok(message.includes(`- ${toolFiles[0]}`));
    assert.doesNotMatch(message, /y \d+ más/u);
  });

  test('announces thirty changed files per list with the count and only the first ten', () => {
    const versionFiles = Array.from(
      { length: 30 },
      (_, index) => `scripts/version-change-${String(index + 1).padStart(2, '0')}.sh`
    );
    const toolFiles = Array.from(
      { length: 30 },
      (_, index) => `config/tool-change-${String(index + 1).padStart(2, '0')}.json`
    );
    const message = buildPromotionReadyMessage({
      ...base,
      versionFiles,
      toolFiles,
    });
    assert.match(message, /En la versión: 30/u);
    assert.match(message, /En las herramientas que la promueven: 30/u);
    for (const file of versionFiles.slice(0, 10)) assert.ok(message.includes(`- ${file}`), file);
    for (const file of toolFiles.slice(0, 10)) assert.ok(message.includes(`- ${file}`), file);
    assert.ok(!message.includes(versionFiles[10]), 'Telegram notice must not list version file 11');
    assert.ok(!message.includes(toolFiles[10]), 'Telegram notice must not list tool file 11');
    assert.equal((message.match(/\.\.\. y 20 más/gu) ?? []).length, 2);
    assert.ok(message.length < 4096);
  });

  test('includes the bounded one-line soak exception in notice and summary', () => {
    const reason = `Motivo largo\ncon salto\nde linea ${'x'.repeat(300)}`;
    const message = buildPromotionReadyMessage({
      ...base,
      versionFiles: [],
      toolFiles: [],
      soakExceptionReason: reason,
    });
    const summary = buildPromotionReadySummary({
      ...base,
      versionFiles: [],
      toolFiles: [],
      soakExceptionReason: reason,
    });
    for (const text of [message, summary]) {
      const line = text
        .split('\n')
        .map((entry) => entry.replace(/^<code>|<\/code>$/gu, ''))
        .find((entry) => entry.startsWith('Sin canario del aula:'));
      assert.ok(line, 'soak exception line must be present');
      assert.ok(line.length <= 200, `soak line too long: ${line.length}`);
      assert.ok(!line.includes('\n'));
    }
  });

  test('the workflow summary lists every file in both lists', () => {
    const versionFiles = Array.from({ length: 30 }, (_, index) => `scripts/change-${index + 1}.sh`);
    const toolFiles = Array.from({ length: 12 }, (_, index) => `config/tool-${index + 1}.json`);
    const summary = buildPromotionReadySummary({
      ...base,
      versionFiles,
      toolFiles,
    });
    assert.match(summary, /^## Promoción lista: falta tu visto bueno/mu);
    assert.match(summary, /### En la versión \(30\)/u);
    assert.match(summary, /### En las herramientas que la promueven \(12\)/u);
    for (const file of [...versionFiles, ...toolFiles]) {
      assert.ok(summary.includes(`\`${file}\``), file);
    }
  });
});

describe('describe-promotion verification', () => {
  test('writes two changed lists, outputs, summary and continues when Telegram fails', async () => {
    const root = makeTempRoot();
    const versionFiles = ['scripts/deploy-production-remote.sh', '.github/workflows/deploy.yml'];
    const toolFiles = ['config/deploy-targets.json', 'package.json'];
    const stateFile = writeState(root, {
      tag: 'v1.2.11',
      rcRunId: RC_RUN_ID,
      releaseId: 'd'.repeat(64),
      classroomPathSha: CANDIDATE_SHA,
      openpathSha: CANDIDATE_OPENPATH_SHA,
      openpathContractSha256: 'f'.repeat(64),
    });
    const summaryPath = join(root, 'summary.md');
    const outputPath = join(root, 'output.env');
    const messageFile = join(root, 'message.txt');
    const logs: string[] = [];
    const calls: string[] = [];
    const result = await describePromotion({
      rcRunId: RC_RUN_ID,
      repo: 'example/ClassroomPath',
      stateFile,
      promotedSha: PROMOTED_SHA,
      runUrl: 'https://github.example/runs/123',
      messageFile,
      sendTelegram: true,
      env: {
        TELEGRAM_BOT_TOKEN: 'fixture-token',
        TELEGRAM_CHAT_ID: 'fixture-chat',
      },
      viewRun: () => successfulRun(),
      runCandidateChecks: passedCandidateCheck,
      runGit: fakeRunGit(versionFiles, toolFiles, calls),
      fetchImpl: async () => {
        throw new Error('network down');
      },
      summaryPath,
      outputPath,
      log: (line: string) => logs.push(String(line)),
    });

    assert.equal(result.status, 0);
    assert.equal(result.tag, 'v1.2.11');
    assert.equal(result.sha, CANDIDATE_SHA);
    assert.equal(result.previousTag, 'v1.2.10');
    assert.equal(result.openpathChanged, true);
    assert.deepEqual(result.versionFiles, versionFiles);
    assert.deepEqual(result.toolFiles, toolFiles);
    assert.equal(result.telegram.sent, false);
    assert.match(readFileSync(messageFile, 'utf8'), /Promoción lista: falta tu visto bueno/u);
    assert.match(readFileSync(messageFile, 'utf8'), /En la versión: 2/u);
    assert.match(readFileSync(messageFile, 'utf8'), /En las herramientas que la promueven: 2/u);
    assert.match(readFileSync(summaryPath, 'utf8'), /scripts\/deploy-production-remote\.sh/u);
    assert.match(readFileSync(summaryPath, 'utf8'), /config\/deploy-targets\.json/u);
    const outputs = readFileSync(outputPath, 'utf8');
    assert.match(outputs, /^tag=v1\.2\.11$/mu);
    assert.match(outputs, new RegExp(`^sha=${CANDIDATE_SHA}$`, 'mu'));
    assert.match(outputs, /^openpath_changed=true$/mu);
    assert.match(outputs, /^version_file_count=2$/mu);
    assert.match(outputs, /^tool_file_count=2$/mu);
    assert.ok(calls.some((call) => call.includes('merge-base --is-ancestor')));
    assert.ok(logs.some((line) => /Telegram notice failed \(continuing\)/u.test(line)));
  });

  test('fails when the RC commit is not an ancestor of github.sha', async () => {
    const root = makeTempRoot();
    const stateFile = writeState(root, {
      tag: 'v1.2.11',
      rcRunId: RC_RUN_ID,
      releaseId: 'd'.repeat(64),
      classroomPathSha: CANDIDATE_SHA,
      openpathSha: CANDIDATE_OPENPATH_SHA,
      openpathContractSha256: 'f'.repeat(64),
    });
    const baseGit = fakeRunGit([], []);
    const runGit = (args: string[]) => {
      if (args.join(' ') === `merge-base --is-ancestor ${CANDIDATE_SHA} ${PROMOTED_SHA}`) {
        const error = new Error('not an ancestor');
        throw error;
      }
      return baseGit(args);
    };
    await assert.rejects(
      () =>
        describePromotion({
          rcRunId: RC_RUN_ID,
          stateFile,
          promotedSha: PROMOTED_SHA,
          viewRun: () => successfulRun(),
          runCandidateChecks: passedCandidateCheck,
          runGit,
          summaryPath: '',
          outputPath: '',
          log: () => {},
        }),
      /ancestor/u
    );
  });

  test('fails when the artifact commit differs from the RC commit', async () => {
    const root = makeTempRoot();
    const stateFile = writeState(root, {
      tag: 'v1.2.11',
      rcRunId: RC_RUN_ID,
      releaseId: 'd'.repeat(64),
      classroomPathSha: 'f'.repeat(40),
      openpathSha: CANDIDATE_OPENPATH_SHA,
      openpathContractSha256: 'f'.repeat(64),
    });
    await assert.rejects(
      () =>
        describePromotion({
          rcRunId: RC_RUN_ID,
          stateFile,
          promotedSha: PROMOTED_SHA,
          viewRun: () => successfulRun(),
          runCandidateChecks: passedCandidateCheck,
          runGit: fakeRunGit([], []),
          summaryPath: '',
          outputPath: '',
          log: () => {},
        }),
      /commit/u
    );
  });

  test('fails when the artifact tag differs from the computed next tag', async () => {
    const root = makeTempRoot();
    const stateFile = writeState(root, {
      tag: 'v1.2.99',
      rcRunId: RC_RUN_ID,
      releaseId: 'd'.repeat(64),
      classroomPathSha: CANDIDATE_SHA,
      openpathSha: CANDIDATE_OPENPATH_SHA,
      openpathContractSha256: 'f'.repeat(64),
    });
    await assert.rejects(
      () =>
        describePromotion({
          rcRunId: RC_RUN_ID,
          stateFile,
          promotedSha: PROMOTED_SHA,
          viewRun: () => successfulRun(),
          runCandidateChecks: passedCandidateCheck,
          runGit: fakeRunGit([], []),
          summaryPath: '',
          outputPath: '',
          log: () => {},
        }),
      /tag/u
    );
  });
});

describe('describe-promotion independent canary checks', () => {
  function stateFile(root: string) {
    return writeState(root, {
      tag: 'v1.2.11',
      rcRunId: RC_RUN_ID,
      releaseId: 'd'.repeat(64),
      classroomPathSha: CANDIDATE_SHA,
      openpathSha: CANDIDATE_OPENPATH_SHA,
      openpathContractSha256: 'f'.repeat(64),
    });
  }

  async function runWithCanary(
    runCandidateChecks: (context: CandidateCheckContext) => CandidateCheckResult,
    extra: {
      soakExceptionReason?: string;
      runGit?: (args: string[]) => string;
      rcRunId?: string;
    } = {}
  ) {
    const root = makeTempRoot();
    return describePromotion({
      rcRunId: extra.rcRunId ?? RC_RUN_ID,
      stateFile: stateFile(root),
      promotedSha: PROMOTED_SHA,
      runUrl: 'https://github.example/runs/123',
      soakExceptionReason: extra.soakExceptionReason ?? '',
      viewRun: () => successfulRun(),
      runCandidateChecks,
      runGit: extra.runGit ?? fakeRunGit([], []),
      summaryPath: join(root, 'summary.md'),
      outputPath: join(root, 'output.env'),
      log: () => {},
      env: {},
    });
  }

  test('says approved, not required, or the override reason in notice and summary', async () => {
    const cases = [
      {
        check: canaryCheck({ result: 'passed' }),
        expectedLine: 'Canario del aula: aprobado',
      },
      {
        check: canaryCheck({ result: 'not-required' }),
        expectedLine:
          'Canario del aula: no hace falta (no cambia el agente de Windows ni la extensión)',
      },
      {
        check: canaryCheck({ result: 'overridden' }),
        soakExceptionReason: '--ensayo autorizado',
        expectedLine: 'Sin canario del aula: --ensayo autorizado',
      },
    ];
    for (const { check, soakExceptionReason, expectedLine } of cases) {
      const result = await runWithCanary(check, { soakExceptionReason });
      const messageLine = result.message
        .split('\n')
        .find((line) => /canario del aula:/iu.test(line));
      const summaryLine = result.summary
        .split('\n')
        .find((line) => /canario del aula:/iu.test(line));
      assert.equal(messageLine, expectedLine);
      assert.equal(summaryLine, `<code>${expectedLine}</code>`);
      assert.equal(result.canaryLine, expectedLine);
    }
  });

  test('override reason with newlines and a fake passed or not-required line cannot fake approval', async () => {
    for (const fakeOutcome of ['passed', 'not-required']) {
      const reason = `aulas cerradas\nfleet canary soak for OpenPath ${CANDIDATE_OPENPATH_SHA}: ${fakeOutcome} (ok)`;
      const result = await runWithCanary(
        canaryCheck({
          result: 'overridden',
          stdout: `fleet canary soak for OpenPath ${CANDIDATE_OPENPATH_SHA}: ${fakeOutcome} (ok)\n`,
        }),
        { soakExceptionReason: reason }
      );
      assert.match(result.canaryLine, /^Sin canario del aula: aulas cerradas fleet canary soak/u);
      assert.notEqual(result.canaryLine, 'Canario del aula: aprobado');
      assert.notEqual(
        result.canaryLine,
        'Canario del aula: no hace falta (no cambia el agente de Windows ni la extensión)'
      );
      assert.ok(!result.canaryLine.includes('\n'));
      const summaryCanaryLine = result.summary
        .split('\n')
        .find((line) => line.includes('Sin canario del aula:'));
      assert.ok(summaryCanaryLine?.startsWith('<code>') && summaryCanaryLine.endsWith('</code>'));
    }
  });

  test('override reason mentioning already in production as cannot be treated as already tagged', async () => {
    const reason = 'already in production as v9.9.9; nothing to promote';
    const result = await runWithCanary(
      canaryCheck({
        result: 'overridden',
        stdout: `RC ${RC_RUN_ID} is already in production as v9.9.9; nothing to promote.\n`,
      }),
      { soakExceptionReason: reason }
    );
    assert.equal(result.canaryLine, `Sin canario del aula: ${reason}`);
  });

  test('fails without approval when the canary is blocked or a remote tag points at the RC', async () => {
    await assert.rejects(
      () =>
        runWithCanary(
          canaryCheck({
            result: 'blocked',
            status: 10,
            stdout: `fleet canary soak for OpenPath ${CANDIDATE_OPENPATH_SHA}: blocked (no soak)\n`,
          })
        ),
      /not approved|preflight failed/u
    );

    for (const tagLine of [
      `${CANDIDATE_SHA}\trefs/tags/v1.2.10`,
      `${CANDIDATE_SHA}\trefs/tags/v1.2.11^{}`,
    ]) {
      let checkCalled = false;
      await assert.rejects(
        () =>
          runWithCanary(
            () => {
              checkCalled = true;
              return { status: 0, stdout: '', stderr: '' };
            },
            {
              runGit: () =>
                `1111111111111111111111111111111111111111\trefs/tags/v1.2.9\n${tagLine}\n`,
            }
          ),
        /already points at|already tagged|remote tag/iu
      );
      assert.equal(checkCalled, false, 'existing remote tag must fail before running the canary');
    }
  });

  test('rejects rc_run_id with surrounding spaces without trimming', async () => {
    await assert.rejects(
      () => runWithCanary(passedCandidateCheck, { rcRunId: ` ${RC_RUN_ID} ` }),
      /rc-run-id/u
    );
  });

  test('fails when the previous tag or RC OpenPath commit cannot be read', async () => {
    for (const failingRef of ['v1.2.10', CANDIDATE_SHA]) {
      const baseGit = fakeRunGit([], []);
      const runGit = (args: string[]) => {
        if (args.join(' ') === `rev-parse ${failingRef}:upstream/openpath`) {
          throw new Error('git rev-parse failed');
        }
        return baseGit(args);
      };
      await assert.rejects(
        () => runWithCanary(passedCandidateCheck, { runGit }),
        /OpenPath commit/u
      );
    }
  });

  test('fails closed for a missing, invalid, foreign-commit, or unknown canary result', async () => {
    await assert.rejects(
      () => runWithCanary(canaryCheck({ writeResult: false })),
      /did not write|missing/iu
    );
    await assert.rejects(
      () => runWithCanary(canaryCheck({ rawResult: '{not json' })),
      /invalid|unreadable/iu
    );
    await assert.rejects(
      () => runWithCanary(canaryCheck({ openpathSha: 'f'.repeat(40), result: 'passed' })),
      /OpenPath|commit/iu
    );
    await assert.rejects(
      () => runWithCanary(canaryCheck({ result: 'approved' })),
      /unknown|unsupported|result/iu
    );
    await assert.rejects(
      () => runWithCanary(canaryCheck({ result: 'overridden' }), { soakExceptionReason: '' }),
      /reason|motivo/iu
    );
  });

  test('removes its temporary canary result folder after reading the result', async () => {
    let capturedResultFile = '';
    await runWithCanary(({ resultFile }) => {
      capturedResultFile = resultFile;
      writeFileSync(
        resultFile,
        JSON.stringify({ openpathSha: CANDIDATE_OPENPATH_SHA, result: 'passed' }),
        'utf8'
      );
      return { status: 0, stdout: '', stderr: '' };
    });
    assert.ok(capturedResultFile);
    assert.equal(existsSync(capturedResultFile), false);
    assert.equal(existsSync(dirname(capturedResultFile)), false);
  });

  test('rejects a blocked result file or nonzero exit even if stdout claims passed', async () => {
    await assert.rejects(
      () => runWithCanary(canaryCheck({ result: 'blocked', status: 0 })),
      /not approved/u
    );
    await assert.rejects(
      () =>
        runWithCanary(
          canaryCheck({
            result: 'passed',
            status: 1,
            stdout: `fleet canary soak for OpenPath ${CANDIDATE_OPENPATH_SHA}: passed (ok)\n`,
            stderr: 'boom\u0007\nsecond line',
          })
        ),
      /preflight failed \(exit 1\): boom second line/u
    );
  });

  test('describe-promotion uses its own ls-remote without --refs for tags', async () => {
    const calls: string[] = [];
    await runWithCanary(passedCandidateCheck, {
      runGit: fakeRunGit([], [], calls),
    });
    assert.ok(
      calls.some((call) => /^ls-remote --tags origin v\*$/u.test(call)),
      calls.join('\n')
    );
    assert.ok(!calls.some((call) => call.includes('--refs')), calls.join('\n'));
  });

  test('renders soak exception inside escaped code in summary and plain text in notice', async () => {
    const reason =
      '--motivo [enlace](https://example.invalid) https://example.invalid @nombre <b>fuerte</b> \u202e';
    const result = await runWithCanary(canaryCheck({ result: 'overridden' }), {
      soakExceptionReason: reason,
    });
    assert.match(result.message, /^Sin canario del aula: --motivo/mu);
    assert.ok(!result.message.includes('\u202e'));
    assert.ok(!result.message.includes('<code>'));
    assert.ok(
      result.summary.includes(
        '<code>Sin canario del aula: --motivo [enlace](https://example.invalid) https://example.invalid @nombre &lt;b&gt;fuerte&lt;/b&gt;</code>'
      ),
      result.summary
    );
    assert.ok(!result.summary.includes('<b>'));
    assert.ok(!result.summary.includes('\u202e'));
  });
});

describe('promotion Telegram approval button', () => {
  const runUrl = 'https://github.com/example/ClassroomPath/actions/runs/98765432109876543210';
  const token = 'secret-telegram-token-fixture';
  const baseEnv = {
    TELEGRAM_BOT_TOKEN: token,
    TELEGRAM_CHAT_ID: 'fixture-chat',
  };

  function recordingFetch(responses: Array<{ status: number } | Error>) {
    const calls: Array<{
      url: string;
      chatId: string | null;
      text: string | null;
      replyMarkup: string | null;
      hasReplyMarkup: boolean;
    }> = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const params = new URLSearchParams(String(init?.body ?? ''));
      calls.push({
        url,
        chatId: params.get('chat_id'),
        text: params.get('text'),
        replyMarkup: params.get('reply_markup'),
        hasReplyMarkup: params.has('reply_markup'),
      });
      const next = responses[Math.min(calls.length - 1, responses.length - 1)];
      if (next instanceof Error) throw next;
      return { ok: next.status >= 200 && next.status < 300, status: next.status };
    };
    return { calls, fetchImpl };
  }

  async function sendNotice({
    noticeRunUrl = runUrl,
    repo = 'example/ClassroomPath',
    fetchImpl,
    env = baseEnv,
    logs = [],
  }: {
    noticeRunUrl?: string;
    repo?: string;
    fetchImpl: (url: string, init?: RequestInit) => Promise<unknown>;
    env?: Record<string, string>;
    logs?: string[];
  }) {
    const root = makeTempRoot();
    const stateFile = writeState(root, {
      tag: 'v1.2.11',
      rcRunId: RC_RUN_ID,
      releaseId: 'd'.repeat(64),
      classroomPathSha: CANDIDATE_SHA,
      openpathSha: CANDIDATE_OPENPATH_SHA,
      openpathContractSha256: 'f'.repeat(64),
    });
    const result = await describePromotion({
      rcRunId: RC_RUN_ID,
      repo,
      stateFile,
      promotedSha: PROMOTED_SHA,
      runUrl: noticeRunUrl,
      sendTelegram: true,
      env,
      viewRun: () => successfulRun(),
      runCandidateChecks: passedCandidateCheck,
      runGit: fakeRunGit([], []),
      fetchImpl: fetchImpl as typeof fetch,
      summaryPath: '',
      outputPath: '',
      log: (line: string) => logs.push(String(line)),
    });
    return { result, logs };
  }

  test('sends the same text with an exact reply_markup button for a valid run URL', async () => {
    const { calls, fetchImpl } = recordingFetch([{ status: 200 }]);
    const logs: string[] = [];
    const { result } = await sendNotice({ fetchImpl, logs });

    assert.equal(result.telegram.sent, true);
    assert.equal(result.telegram.error, null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].chatId, 'fixture-chat');
    assert.equal(calls[0].text, result.message);
    assert.equal(
      calls[0].replyMarkup,
      `{"inline_keyboard":[[{"text":"Revisar y aprobar","url":"${runUrl}"}]]}`
    );
  });

  for (const [label, badRunUrl] of [
    ['another site', 'https://github.example/example/ClassroomPath/actions/runs/123'],
    ['another repository', 'https://github.com/other/ClassroomPath/actions/runs/123'],
    ['http scheme', 'http://github.com/example/ClassroomPath/actions/runs/123'],
    ['non-digit run id', 'https://github.com/example/ClassroomPath/actions/runs/12a'],
    ['path traversal suffix', `${runUrl}/../`],
    ['query suffix', `${runUrl}?extra=1`],
    ['fragment suffix', `${runUrl}#jobs`],
    ['newline suffix', `${runUrl}\n`],
  ] as const) {
    test(`omits the button and logs without the value for ${label}`, async () => {
      const { calls, fetchImpl } = recordingFetch([{ status: 200 }]);
      const logs: string[] = [];
      const { result } = await sendNotice({
        noticeRunUrl: badRunUrl,
        fetchImpl,
        logs,
      });

      assert.equal(result.telegram.sent, true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].text, result.message);
      assert.equal(calls[0].hasReplyMarkup, false);
      const rejectionLine = logs.find((line) =>
        /without (the )?(approval )?button|sin bot[oó]n/iu.test(line)
      );
      assert.ok(rejectionLine, logs.join('\n'));
      const telegramLogs = logs.filter((line) => /Telegram/u.test(line));
      const combinedTelegramLogs = telegramLogs.join('\n');
      assert.ok(!rejectionLine.includes(badRunUrl.trim()), rejectionLine);
      assert.ok(!rejectionLine.includes(token), rejectionLine);
      assert.ok(!combinedTelegramLogs.includes(badRunUrl.trim()), combinedTelegramLogs);
      assert.ok(!combinedTelegramLogs.includes(token), combinedTelegramLogs);
    });
  }

  test('retries once without the button after HTTP 400 and succeeds', async () => {
    const { calls, fetchImpl } = recordingFetch([{ status: 400 }, { status: 200 }]);
    const logs: string[] = [];
    const { result } = await sendNotice({ fetchImpl, logs });

    assert.equal(result.telegram.sent, true);
    assert.equal(result.telegram.error, null);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].text, result.message);
    assert.equal(
      calls[0].replyMarkup,
      `{"inline_keyboard":[[{"text":"Revisar y aprobar","url":"${runUrl}"}]]}`
    );
    assert.equal(calls[1].text, result.message);
    assert.equal(calls[1].hasReplyMarkup, false);
    assert.ok(!logs.join('\n').includes(token));
  });

  test('logs failure and stops after a second HTTP 400 without a third send', async () => {
    const { calls, fetchImpl } = recordingFetch([{ status: 400 }, { status: 400 }]);
    const logs: string[] = [];
    const { result } = await sendNotice({ fetchImpl, logs });

    assert.equal(result.telegram.sent, false);
    assert.equal(result.telegram.error, 'Telegram sendMessage failed (HTTP 400)');
    assert.equal(calls.length, 2);
    assert.ok(logs.some((line) => /Telegram notice failed \(continuing\): .*HTTP 400/u.test(line)));
    assert.ok(!logs.join('\n').includes(token));
  });

  test('sends only once and treats HTTP 500 as a failure as before', async () => {
    const { calls, fetchImpl } = recordingFetch([{ status: 500 }]);
    const logs: string[] = [];
    const { result } = await sendNotice({ fetchImpl, logs });

    assert.equal(result.telegram.sent, false);
    assert.equal(result.telegram.error, 'Telegram sendMessage failed (HTTP 500)');
    assert.equal(calls.length, 1);
    assert.ok(logs.some((line) => /Telegram notice failed \(continuing\): .*HTTP 500/u.test(line)));
  });

  test('sends only once and hides the network error detail and token', async () => {
    const { calls, fetchImpl } = recordingFetch([
      new Error(`network down at https://api.telegram.org/bot${token}/sendMessage`),
    ]);
    const logs: string[] = [];
    const { result } = await sendNotice({ fetchImpl, logs });

    assert.equal(result.telegram.sent, false);
    assert.equal(result.telegram.error, 'Telegram sendMessage failed (network error)');
    assert.equal(calls.length, 1);
    const combinedLogs = logs.join('\n');
    assert.ok(!combinedLogs.includes(token), combinedLogs);
    assert.ok(!combinedLogs.includes('network down'), combinedLogs);
  });

  test('--send-message-file accepts --run-url and RUN_URL from the environment', async () => {
    const scriptPath = join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'scripts',
      'describe-promotion.mjs'
    );
    for (const mode of ['flag', 'env'] as const) {
      const received: URLSearchParams[] = [];
      const server = createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => {
          body += String(chunk);
        });
        request.on('end', () => {
          received.push(new URLSearchParams(body));
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{"ok":true}');
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const address = server.address();
        assert.ok(address && typeof address === 'object');
        const root = makeTempRoot();
        const messageFile = join(root, 'message.txt');
        const message = `Promoción lista: falta tu visto bueno\n\nFlujo: https://github.example/runs/123`;
        writeFileSync(messageFile, `${message}\n`, 'utf8');
        const args = [scriptPath, '--send-message-file', messageFile];
        if (mode === 'flag') args.push('--run-url', runUrl, '--repo', 'example/ClassroomPath');
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          TELEGRAM_BOT_TOKEN: token,
          TELEGRAM_CHAT_ID: 'fixture-chat',
          TELEGRAM_API_BASE: `http://127.0.0.1:${address.port}`,
          GITHUB_REPOSITORY: '',
          RUN_URL: '',
        };
        if (mode === 'env') {
          env.GITHUB_REPOSITORY = 'example/ClassroomPath';
          env.RUN_URL = runUrl;
        }
        const child = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
          (resolve, reject) => {
            const launched = spawn(process.execPath, args, {
              cwd: join(dirname(fileURLToPath(import.meta.url)), '..'),
              env,
            });
            let stdout = '';
            let stderr = '';
            launched.stdout.on('data', (chunk) => {
              stdout += String(chunk);
            });
            launched.stderr.on('data', (chunk) => {
              stderr += String(chunk);
            });
            launched.on('error', reject);
            launched.on('close', (code) => resolve({ code, stdout, stderr }));
          }
        );
        assert.equal(child.code, 0, child.stderr);
        assert.equal(received.length, 1);
        assert.equal(received[0].get('text'), message);
        assert.equal(
          received[0].get('reply_markup'),
          `{"inline_keyboard":[[{"text":"Revisar y aprobar","url":"${runUrl}"}]]}`
        );
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  });
});
