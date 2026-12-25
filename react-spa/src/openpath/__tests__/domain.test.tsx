import { describe, expect, it } from 'vitest';

import { getBroaderBlockRuleBase, getLocalAccessRule, getRootDomain } from '../domain';

describe('openpath domain adapter', () => {
  it('reduces a host to its root domain, including country second levels', () => {
    expect(getRootDomain('mail.example.com')).toBe('example.com');
    expect(getRootDomain('www.example.co.uk')).toBe('example.co.uk');
  });

  it('recognizes the rules that open local content instead of a site', () => {
    expect(getLocalAccessRule(' LOCALHOST ')).toBe('localhost');
    expect(getLocalAccessRule('file://')).toBe('file://');
    expect(getLocalAccessRule('example.com')).toBeNull();
  });

  it('names the wider block that also covers the requested host', () => {
    expect(getBroaderBlockRuleBase('*.example.com', 'mail.example.com')).toBe('example.com');
    expect(getBroaderBlockRuleBase('mail.example.com', 'mail.example.com')).toBeNull();
  });
});
