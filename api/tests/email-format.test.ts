import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  formatEmailDate,
  formatEmailTimeZoneLabel,
  sanitizeEmailDisplayName,
} from '../src/lib/email-format.js';

describe('email-format names', () => {
  test('keeps ordinary names intact and separates a dot glued to a word', () => {
    assert.equal(sanitizeEmailDisplayName('Mª José Núñez-O’Neill'), 'Mª José Núñez-O’Neill');
    assert.equal(sanitizeEmailDisplayName("Mª José Núñez-O'Neill"), "Mª José Núñez-O'Neill");
    assert.equal(sanitizeEmailDisplayName('I.E.S. Ejemplo'), 'I.E.S. Ejemplo');
    assert.equal(sanitizeEmailDisplayName('C.E.I.P. San José'), 'C.E.I.P. San José');
    assert.equal(sanitizeEmailDisplayName('I.E.S.Ejemplo'), 'I.E.S. Ejemplo');
    assert.equal(sanitizeEmailDisplayName('Sta.María'), 'Sta. María');
    assert.equal(sanitizeEmailDisplayName('Malo.Com'), 'Malo. Com');
    assert.equal(sanitizeEmailDisplayName('Colegio A&B'), 'Colegio A&B');
    assert.equal(sanitizeEmailDisplayName('J.R.R. Tolkien'), 'J.R.R. Tolkien');
    assert.equal(sanitizeEmailDisplayName('Ana M. Ruiz'), 'Ana M. Ruiz');
    assert.equal(sanitizeEmailDisplayName('Colegio San José, S.L.'), 'Colegio San José, S.L.');
    assert.equal(sanitizeEmailDisplayName('Centro 2.0'), 'Centro 2.0');
    assert.equal(sanitizeEmailDisplayName('I.E.S。Ejemplo'), 'I.E.S. Ejemplo');
    assert.equal(sanitizeEmailDisplayName('Sta．María'), 'Sta. María');
    assert.equal(sanitizeEmailDisplayName('Sta｡María'), 'Sta. María');
  });

  test('removes control, bidi and zero-width characters and collapses whitespace', () => {
    assert.equal(
      sanitizeEmailDisplayName('  Ana\u202E Ruiz\u200B\r\n\t Pepe\u2066  '),
      'Ana Ruiz Pepe'
    );
    assert.equal(sanitizeEmailDisplayName('Ana\u0000\u0007 Ruiz'), 'Ana Ruiz');
    assert.equal(sanitizeEmailDisplayName('   \r\n\t'), null);
    assert.equal(sanitizeEmailDisplayName(null), null);
    assert.equal(sanitizeEmailDisplayName(undefined), null);
    assert.equal(sanitizeEmailDisplayName(''), null);
  });

  test('rejects values that look like web or email addresses', () => {
    for (const value of [
      'https://malo.example',
      'http://malo.example/path',
      'malo.example',
      'malo.example/x',
      'WWW.malo.example',
      'www.malo.example',
      'ana@example.com',
      'Academia malo.org',
      'malo。example',
      'malo．example',
      'malo｡example',
      'https:／／malo.example',
      'https：//malo.example',
      '1.2.3.4',
      '1.2.3.4/login',
      '1.2.3.4:8080',
      'malo.\u00ADexample',
      'malo.\u200Eexample',
      'ma\u200Flo.example',
    ]) {
      assert.equal(sanitizeEmailDisplayName(value), null, JSON.stringify(value));
    }
  });

  test('handles huge adversarial input in bounded time and output', () => {
    const start = performance.now();
    const result = sanitizeEmailDisplayName('a.'.repeat(100_000));
    const elapsed = performance.now() - start;

    assert.ok(result);
    assert.ok(elapsed < 200, `sanitization took ${elapsed.toFixed(1)} ms`);
    assert.ok(Array.from(result).length <= 81);
    assert.equal(result.endsWith('…'), true);

    const spaced = sanitizeEmailDisplayName('A.BC'.repeat(50_000));
    assert.ok(spaced);
    assert.ok(Array.from(spaced).length <= 81);
  });

  test('truncates to 80 code points with an ellipsis', () => {
    const result = sanitizeEmailDisplayName('😀'.repeat(90));
    assert.ok(result);
    assert.equal(Array.from(result).length, 81);
    assert.equal(result.endsWith('…'), true);
    assert.equal(Array.from(result).slice(0, 80).join(''), '😀'.repeat(80));
  });
});

describe('email-format dates', () => {
  test('formats winter and summer dates in Spanish and English for Madrid', () => {
    const winter = '2027-01-04T11:30:00.000Z';
    const summer = '2027-07-04T10:30:00.000Z';

    assert.equal(
      formatEmailDate(winter, 'es', 'Europe/Madrid'),
      'lunes, 4 de enero de 2027, a las 12:30'
    );
    assert.equal(
      formatEmailDate(winter, 'en', 'Europe/Madrid'),
      'Monday, 4 January 2027, at 12:30'
    );
    assert.equal(
      formatEmailDate(summer, 'es', 'Europe/Madrid'),
      'domingo, 4 de julio de 2027, a las 12:30'
    );
    assert.equal(formatEmailDate(summer, 'en', 'Europe/Madrid'), 'Sunday, 4 July 2027, at 12:30');
  });

  test('uses h23 for midnight and accepts another IANA zone', () => {
    assert.equal(
      formatEmailDate('2027-01-03T23:30:00.000Z', 'es', 'Europe/Madrid'),
      'lunes, 4 de enero de 2027, a las 00:30'
    );
    assert.equal(
      formatEmailDate('2027-01-04T11:30:00.000Z', 'en', 'America/New_York'),
      'Monday, 4 January 2027, at 06:30'
    );
    assert.equal(
      formatEmailDate('2027-01-04T11:30:00.000Z', 'es', 'America/New_York'),
      'lunes, 4 de enero de 2027, a las 06:30'
    );
  });

  test('labels mainland Spain time and other IANA zones', () => {
    assert.equal(formatEmailTimeZoneLabel('es', 'Europe/Madrid'), 'hora peninsular española');
    assert.equal(formatEmailTimeZoneLabel('en', 'Europe/Madrid'), 'mainland Spain time');
    assert.equal(formatEmailTimeZoneLabel('es', 'America/New_York'), 'America/New_York');
    assert.equal(formatEmailTimeZoneLabel('en', 'Atlantic/Canary'), 'Atlantic/Canary');
  });
});
