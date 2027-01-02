import jwt, { type SignOptions } from 'jsonwebtoken';
import { config } from '../config.js';
import type { RoleInfo } from './openpath-roles.js';
import type { SessionUser } from '../db/openpath-repos/users.repo.js';
import { computeSessionCredential } from './session-credential.js';

export interface TokensResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  tokenType: 'Bearer';
}

const JWT_EXPIRES_IN = process.env.JWT_ACCESS_EXPIRY ?? process.env.JWT_EXPIRES_IN ?? '24h';
const JWT_REFRESH_EXPIRES_IN =
  process.env.JWT_REFRESH_EXPIRY ?? process.env.JWT_REFRESH_EXPIRES_IN ?? '30d';

export function generateTokens(user: SessionUser, roles: RoleInfo[]): TokensResult {
  const cred = computeSessionCredential(user);
  const accessPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    roles: roles.map((r) => ({
      role: r.role,
      groupIds: r.groupIds,
    })),
    type: 'access',
    cred,
  };

  const refreshPayload = {
    sub: user.id,
    type: 'refresh',
    cred,
  };

  const accessToken = jwt.sign(accessPayload, config.jwtSecret, {
    expiresIn: JWT_EXPIRES_IN,
    issuer: 'openpath-api',
  } as SignOptions);

  const refreshToken = jwt.sign(refreshPayload, config.jwtSecret, {
    expiresIn: JWT_REFRESH_EXPIRES_IN,
    issuer: 'openpath-api',
  } as SignOptions);

  return {
    accessToken,
    refreshToken,
    expiresIn: JWT_EXPIRES_IN,
    tokenType: 'Bearer',
  };
}
