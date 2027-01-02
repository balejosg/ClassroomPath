import './helpers/test-env.js';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import jwt from 'jsonwebtoken';

import { TEST_JWT_SECRET } from './helpers/test-env.js';
import {
  computeSessionCredential,
  verifySessionCredential,
} from '../src/lib/session-credential.js';

describe('ClassroomPath session credential', () => {
  it('changes when the session credential inputs change', () => {
    const base = {
      id: 'user-1',
      passwordHash: 'hash-one',
      googleId: null,
    };
    const credential = computeSessionCredential(base);

    assert.equal(typeof credential, 'string');
    assert.equal(credential.length, 32);
    assert.notEqual(computeSessionCredential({ ...base, passwordHash: 'hash-two' }), credential);
    assert.notEqual(computeSessionCredential({ ...base, passwordHash: null }), credential);
    assert.notEqual(computeSessionCredential({ ...base, googleId: 'google-1' }), credential);
    assert.notEqual(computeSessionCredential({ ...base, id: 'user-2' }), credential);
  });

  it('matches a token credential against the current account fields', () => {
    const subject = {
      id: 'user-1',
      passwordHash: 'hash-one',
      googleId: null,
    };
    const credential = computeSessionCredential(subject);
    const tokenWithCredential = jwt.sign({ sub: subject.id, cred: credential }, TEST_JWT_SECRET, {
      issuer: 'openpath-api',
    });

    assert.equal(verifySessionCredential(tokenWithCredential, subject), true);
    assert.equal(verifySessionCredential(null, subject), false);
    assert.equal(verifySessionCredential('', subject), false);
    assert.equal(verifySessionCredential('not-a-jwt', subject), false);
    assert.equal(
      verifySessionCredential(
        jwt.sign({ sub: subject.id }, TEST_JWT_SECRET, { issuer: 'openpath-api' }),
        subject
      ),
      false
    );
    assert.equal(
      verifySessionCredential(
        jwt.sign(
          {
            sub: subject.id,
            cred: computeSessionCredential({ ...subject, passwordHash: 'hash-two' }),
          },
          TEST_JWT_SECRET,
          { issuer: 'openpath-api' }
        ),
        subject
      ),
      false
    );
    assert.equal(
      verifySessionCredential(tokenWithCredential, { ...subject, googleId: 'google-1' }),
      false
    );
  });
});
