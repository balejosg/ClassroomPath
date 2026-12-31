import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';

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
      const line = text.split('\n').find((entry) => entry.startsWith('Sin canario del aula:'));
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
          runGit: fakeRunGit([], []),
          summaryPath: '',
          outputPath: '',
          log: () => {},
        }),
      /tag/u
    );
  });
});
