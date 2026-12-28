import { describe, expect, it } from 'vitest';

import { getTrpcErrorCode, getTrpcErrorMessage } from '../trpc-error';

describe('trpc-error', () => {
  it('maps a known trpc error code', () => {
    const error = { data: { code: 'CONFLICT' }, message: 'server text' };

    expect(getTrpcErrorCode(error)).toBe('CONFLICT');
    expect(getTrpcErrorMessage(error, { CONFLICT: 'Conflict message' }, 'Fallback message')).toBe(
      'Conflict message'
    );
  });

  it('reads the code from shape.data and falls back for an unknown code', () => {
    const error = { shape: { data: { code: 'SOMETHING_ELSE' } }, message: 'server text' };

    expect(getTrpcErrorCode(error)).toBe('SOMETHING_ELSE');
    expect(getTrpcErrorMessage(error, { CONFLICT: 'Conflict message' }, 'Fallback message')).toBe(
      'Fallback message'
    );
  });

  it('falls back when the error has no code', () => {
    const error = new Error('server text');

    expect(getTrpcErrorCode(error)).toBeUndefined();
    expect(getTrpcErrorMessage(error, { CONFLICT: 'Conflict message' }, 'Fallback message')).toBe(
      'Fallback message'
    );
  });

  it('falls back when the value is not an Error', () => {
    expect(getTrpcErrorCode('boom')).toBeUndefined();
    expect(getTrpcErrorMessage('boom', { CONFLICT: 'Conflict message' }, 'Fallback message')).toBe(
      'Fallback message'
    );
    expect(getTrpcErrorMessage(null, { CONFLICT: 'Conflict message' }, 'Fallback message')).toBe(
      'Fallback message'
    );
    expect(
      getTrpcErrorMessage({ data: { code: 'toString' } }, { CONFLICT: 'Conflict' }, 'Fallback')
    ).toBe('Fallback');
  });
});
