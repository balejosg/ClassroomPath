import crypto from 'node:crypto';

import jwt from 'jsonwebtoken';

import { config } from '../config.js';
import type { SessionUser } from '../db/openpath-repos/users.repo.js';

const SESSION_CREDENTIAL_KEY_PREFIX = 'openpath:session-credential:v1';
const SESSION_CREDENTIAL_LENGTH = 32;

type SessionCredentialSubject = Pick<SessionUser, 'id' | 'passwordHash' | 'googleId'>;

function deriveSessionCredentialKey(): Buffer {
  return crypto
    .createHmac('sha256', config.jwtSecret)
    .update(SESSION_CREDENTIAL_KEY_PREFIX)
    .digest();
}

/** Must match OpenPath's session credential derivation for locally issued sessions. */
export function computeSessionCredential(subject: SessionCredentialSubject): string {
  const serialized = JSON.stringify([
    subject.id,
    subject.passwordHash ?? null,
    subject.googleId ?? null,
  ]);
  const hmac = crypto
    .createHmac('sha256', deriveSessionCredentialKey())
    .update(serialized)
    .digest('base64url');

  return hmac.slice(0, SESSION_CREDENTIAL_LENGTH);
}

/**
 * Compares the credential of a token already validated by OpenPath for this
 * request with the account row used to sign the replacement session.
 */
export function verifySessionCredential(
  token: string | null | undefined,
  subject: SessionCredentialSubject
): boolean {
  if (!token) {
    return false;
  }

  let decoded: string | jwt.JwtPayload | null;
  try {
    decoded = jwt.decode(token);
  } catch {
    return false;
  }

  if (!decoded || typeof decoded !== 'object') {
    return false;
  }

  const presented = (decoded as { cred?: unknown }).cred;
  if (typeof presented !== 'string' || presented.length === 0) {
    return false;
  }

  const expected = computeSessionCredential(subject);
  const presentedBytes = Buffer.from(presented, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  if (presentedBytes.length !== expectedBytes.length) {
    return false;
  }

  return crypto.timingSafeEqual(presentedBytes, expectedBytes);
}
