import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { decidePromotionOutcome } from '../scripts/promotion-result.mjs';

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
    assert.match(outcome.message, /No se ha podido comprobar si la etiqueta v1\.2\.3 existe/u);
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
