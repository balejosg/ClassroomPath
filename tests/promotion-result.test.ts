import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { decidePromotionOutcome, runPromotionResult } from '../scripts/promotion-result.mjs';

const base = {
  tag: 'v1.2.3',
  rcRunId: '123',
  runUrl: 'https://github.example/runs/123',
};

const allSuccess = {
  gates: 'success',
  describe: 'success',
  tag: 'success',
  verify: 'success',
};

const approved = { ok: true, records: [{ state: 'approved' }] };
const absent = { ok: true, exists: false };
const present = { ok: true, exists: true };

describe('promotion result decision', () => {
  test('completed and verified', () => {
    const outcome = decidePromotionOutcome({
      ...base,
      results: allSuccess,
      approvals: approved,
      tagExists: present,
    });
    assert.equal(outcome.kind, 'verified');
    assert.match(outcome.message, /terminada y comprobada/u);
    assert.match(outcome.message, /v1\.2\.3/u);
  });

  test('rejected approval fails the workflow but is reported as rejected', () => {
    const outcome = decidePromotionOutcome({
      ...base,
      results: {
        gates: 'success',
        describe: 'success',
        tag: 'failure',
        verify: 'skipped',
      },
      approvals: { ok: true, records: [{ state: 'rejected' }] },
      tagExists: absent,
    });
    assert.equal(outcome.kind, 'rejected');
    assert.match(outcome.message, /rechazada/u);
    assert.match(outcome.message, /La etiqueta v1\.2\.3 no existe/u);
  });

  test('cancelled without a tag', () => {
    const outcome = decidePromotionOutcome({
      ...base,
      results: {
        gates: 'success',
        describe: 'success',
        tag: 'cancelled',
        verify: 'skipped',
      },
      approvals: approved,
      tagExists: absent,
    });
    assert.equal(outcome.kind, 'cancelled');
    assert.match(outcome.message, /cancelada/u);
    assert.match(outcome.message, /La etiqueta v1\.2\.3 no existe/u);
  });

  test('failure before the tag', () => {
    const outcome = decidePromotionOutcome({
      ...base,
      results: {
        gates: 'failure',
        describe: 'skipped',
        tag: 'skipped',
        verify: 'skipped',
      },
      approvals: approved,
      tagExists: absent,
    });
    assert.equal(outcome.kind, 'failed-before-tag');
    assert.match(outcome.message, /ha fallado antes de crear la etiqueta/u);
    assert.match(outcome.message, /La etiqueta v1\.2\.3 no existe/u);
  });

  test('tag created but deployment failed or unverified says the tag EXISTS', () => {
    for (const verify of ['failure', 'cancelled', 'skipped', 'success']) {
      const outcome = decidePromotionOutcome({
        ...base,
        results: {
          gates: 'success',
          describe: 'success',
          tag: 'success',
          verify,
        },
        approvals: approved,
        tagExists: present,
      });
      if (verify === 'success') {
        assert.equal(outcome.kind, 'verified');
        continue;
      }
      assert.equal(outcome.kind, 'tag-exists-unverified');
      assert.match(outcome.message, /EXISTE/u);
      assert.match(outcome.message, /v1\.2\.3/u);
      assert.doesNotMatch(outcome.message, /no existe/u);
    }
  });

  test('when the tag query fails it never claims the tag does not exist', () => {
    const outcome = decidePromotionOutcome({
      ...base,
      results: {
        gates: 'success',
        describe: 'success',
        tag: 'success',
        verify: 'failure',
      },
      approvals: approved,
      tagExists: { ok: false, error: 'HTTP 502' },
    });
    assert.match(outcome.message, /no se ha podido comprobar si la etiqueta v1\.2\.3 existe/iu);
    assert.doesNotMatch(outcome.message, /La etiqueta v1\.2\.3 no existe/u);
    assert.doesNotMatch(outcome.message, /No se ha creado ninguna etiqueta/u);
  });

  test('when the approval query fails the notice says so', () => {
    const outcome = decidePromotionOutcome({
      ...base,
      results: {
        gates: 'success',
        describe: 'success',
        tag: 'failure',
        verify: 'skipped',
      },
      approvals: { ok: false, error: 'HTTP 500' },
      tagExists: absent,
    });
    assert.match(outcome.message, /No se ha podido consultar la aprobación/u);
    assert.match(outcome.message, /La etiqueta v1\.2\.3 no existe/u);
  });
});

describe('promotion result input hardening', () => {
  test('invalid RC run id says RC no valida without echoing the value', () => {
    const outcome = decidePromotionOutcome({
      ...base,
      rcRunId: '123\ninyectado',
      results: allSuccess,
      approvals: approved,
      tagExists: present,
    });
    assert.match(outcome.message, /RC no válida/u);
    assert.ok(!outcome.message.includes('inyectado'));
    assert.ok(!outcome.message.includes('\n'));
  });

  test('never emits newlines from any message field', () => {
    const outcome = decidePromotionOutcome({
      tag: 'v1.2.3\nfalsa',
      rcRunId: '123',
      runUrl: 'https://github.example/runs/123\notra',
      results: {
        gates: 'failure\nline',
        describe: 'skipped',
        tag: 'skipped',
        verify: 'skipped',
      },
      approvals: { ok: false, error: 'HTTP 500\nlinea' },
      tagExists: absent,
    });
    assert.ok(!outcome.message.includes('\n'));
    assert.match(outcome.message, /v1\.2\.3 falsa/u);
  });

  test('failed tag job with unknown tag query does not claim failure before tagging', () => {
    const outcome = decidePromotionOutcome({
      ...base,
      results: {
        gates: 'success',
        describe: 'success',
        tag: 'failure',
        verify: 'skipped',
      },
      approvals: approved,
      tagExists: { ok: false, error: 'HTTP 502' },
    });
    assert.doesNotMatch(outcome.message, /antes de crear la etiqueta/u);
    assert.match(outcome.message, /trabajo de la etiqueta/u);
    assert.match(outcome.message, /no se ha podido comprobar si la etiqueta v1\.2\.3 existe/iu);
  });

  test('reads RC_RUN_ID from the environment instead of arguments', async () => {
    const outcome = await runPromotionResult({
      argv: [],
      env: {
        RC_RUN_ID: '987654',
        GITHUB_RUN_ID: '111',
        GITHUB_REPOSITORY: 'example/ClassroomPath',
        RESULT_GATES: 'failure',
        RESULT_DESCRIBE: 'skipped',
        RESULT_TAG: 'skipped',
        RESULT_VERIFY: 'skipped',
      },
      queryApprovals: async () => approved,
      queryTag: async () => absent,
      log: () => {},
    });
    assert.match(outcome.message, /RC 987654/u);
    assert.ok(!outcome.message.includes('--rc-run-id'));
  });
});
