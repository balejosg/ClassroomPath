import { describe, expect, it } from 'vitest';

import { formatMachineName } from '../machine-name';

describe('formatMachineName', () => {
  it('drops the internal classroom hash and keeps any other name', () => {
    expect(formatMachineName('lab-pc-09--0a1b2c3d4e5f')).toBe('lab-pc-09');
    expect(formatMachineName('pc--lab')).toBe('pc--lab');
  });
});
