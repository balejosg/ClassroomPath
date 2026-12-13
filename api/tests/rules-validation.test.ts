import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  cleanRuleValueForType,
  isPathRuleType,
  validateRuleValue,
} from '../src/openpath/rules-validation.js';

describe('openpath/rules-validation adapter', () => {
  it('identifies path rule types', () => {
    assert.equal(isPathRuleType('whitelist'), false);
    assert.equal(isPathRuleType('blocked_subdomain'), false);
    assert.equal(isPathRuleType('blocked_path'), true);
    assert.equal(isPathRuleType('allowed_path'), true);
  });

  describe('whitelist', () => {
    it('cleans protocol, whitespace, casing, and trailing slash', () => {
      assert.equal(cleanRuleValueForType('  HTTPS://Example.COM/  ', 'whitelist'), 'example.com');
      assert.equal(validateRuleValue('  HTTPS://Example.COM/  ', 'whitelist').valid, true);
    });

    it('rejects wildcards, invalid domains, paths, and bare protocols', () => {
      for (const invalid of ['*.example.com', 'not a domain', 'example.com/path', 'http://']) {
        const result = validateRuleValue(invalid, 'whitelist');
        assert.equal(result.valid, false, `expected '${invalid}' to be rejected`);
      }
    });
  });

  describe('blocked_subdomain', () => {
    it('cleans wildcard protocol, whitespace, casing, and trailing slash', () => {
      assert.equal(
        cleanRuleValueForType('  *://*.Ads.Example.COM/  ', 'blocked_subdomain'),
        '*.ads.example.com'
      );
      assert.equal(
        validateRuleValue('  *://*.Ads.Example.COM/  ', 'blocked_subdomain').valid,
        true
      );
    });
  });

  describe('blocked_path', () => {
    it('preserves trailing slash and accepts global wildcard paths', () => {
      assert.equal(
        cleanRuleValueForType('  https://Example.COM/Ads/  ', 'blocked_path'),
        'example.com/ads/'
      );
      assert.equal(validateRuleValue('  https://Example.COM/Ads/  ', 'blocked_path').valid, true);
      assert.equal(validateRuleValue('*/ads', 'blocked_path').valid, true);
    });

    it('rejects bare domains and empty paths', () => {
      for (const invalid of ['example.com', 'example.com/']) {
        const result = validateRuleValue(invalid, 'blocked_path');
        assert.equal(result.valid, false, `expected '${invalid}' to be rejected`);
      }
    });
  });

  describe('allowed_path', () => {
    it('preserves trailing slash when cleaning', () => {
      assert.equal(
        cleanRuleValueForType('  https://YouTube.COM/Course/  ', 'allowed_path'),
        'youtube.com/course/'
      );
      assert.equal(
        validateRuleValue('  https://YouTube.COM/Course/  ', 'allowed_path').valid,
        true
      );
    });

    it('rejects global wildcards, bare domains, empty paths, and whitespace in paths', () => {
      for (const invalid of ['*/watch', 'youtube.com', 'youtube.com/', 'youtube.com/a b']) {
        const result = validateRuleValue(invalid, 'allowed_path');
        assert.equal(result.valid, false, `expected '${invalid}' to be rejected`);
      }
    });
  });
});
