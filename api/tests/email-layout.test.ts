import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import { renderEmail } from '../src/lib/email-layout.js';

const originalPublicUrl = process.env.PUBLIC_URL;

afterEach(() => {
  if (originalPublicUrl === undefined) {
    delete process.env.PUBLIC_URL;
  } else {
    process.env.PUBLIC_URL = originalPublicUrl;
  }
});

describe('email-layout', () => {
  test('escapes every data field in HTML and renders a plain-text alternative', () => {
    process.env.PUBLIC_URL = 'https://classroompath.test';
    const payload = '<a href="https://malo.example">x</a> "quote" & \'single\'';
    const actionUrl = 'https://classroompath.test/action?token=abc&next=/home';
    const rendered = renderEmail({
      locale: 'es',
      preheader: payload,
      title: payload,
      greeting: payload,
      paragraphs: [payload],
      rows: [{ label: payload, value: payload }],
      action: { label: payload, url: actionUrl },
      notes: [payload],
      reason: payload,
    });

    assert.match(rendered.html, /<html lang="es">/);
    assert.match(
      rendered.html,
      /<title>&lt;a href=&quot;https:\/\/malo\.example&quot;&gt;x&lt;\/a&gt;/
    );
    assert.match(
      rendered.html,
      /&lt;a href=&quot;https:\/\/malo\.example&quot;&gt;x&lt;\/a&gt; &quot;quote&quot; &amp; &#39;single&#39;/
    );
    assert.doesNotMatch(rendered.html, /<a href="https:\/\/malo\.example"/);
    assert.doesNotMatch(rendered.html, />x<\/a>/);
    assert.match(
      rendered.html,
      /<img src="https:\/\/classroompath\.test\/brand\/classroompath-favicon-512\.png" width="36" height="36" alt=""/
    );
    assert.match(rendered.html, /display:none;max-height:0;overflow:hidden;mso-hide:all">/);

    const hrefs = [...rendered.html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
    assert.deepStrictEqual(
      [...new Set(hrefs)],
      ['https://classroompath.test/action?token=abc&amp;next=/home', 'mailto:hola@classroompath.eu']
    );
    assert.match(
      rendered.html,
      /href="https:\/\/classroompath\.test\/action\?token=abc&amp;next=\/home"/
    );
    assert.doesNotMatch(rendered.html, /token=abc&next=/);
    assert.match(
      rendered.html,
      />https:\/\/classroompath\.test\/action\?token=abc&amp;next=\/home<\/a>/
    );

    assert.ok(rendered.text.includes(`${payload}:\n${actionUrl}`));
    assert.ok(!rendered.text.includes('&amp;'));
    assert.ok(!rendered.text.includes('&lt;'));
    assert.doesNotMatch(rendered.text, /<html|<style|<table|<p\b|<strong\b|<a class=|<!--/);
    assert.match(rendered.text, /ClassroomPath · Filtrado web escolar por aula/);
    assert.match(rendered.text, /¿Dudas\? Escríbenos a hola@classroompath\.eu/);
  });

  test('renders the action label, a colon and the URL alone on the following line in text', () => {
    const rendered = renderEmail({
      locale: 'en',
      preheader: 'Summary',
      title: 'Title',
      greeting: 'Hello Ada,',
      paragraphs: ['First paragraph'],
      action: { label: 'Activate access', url: 'https://classroompath.test/a?b=1&c=2' },
      notes: ['A note'],
      reason: 'Reason',
    });

    assert.match(rendered.text, /Activate access:\nhttps:\/\/classroompath\.test\/a\?b=1&c=2/);
    assert.doesNotMatch(rendered.text, /<[a-z!/]/i);
    assert.match(rendered.text, /Hello Ada,\n\nFirst paragraph/);
    assert.match(rendered.text, /Reason\n\nQuestions\? Write to hola@classroompath\.eu/);
    assert.match(rendered.text, /ClassroomPath · Web filtering by classroom/);
  });

  test('renders mailto inline links and respects showContact: false', () => {
    const rendered = renderEmail({
      locale: 'es',
      preheader: 'Resumen',
      title: 'Contacto',
      paragraphs: [],
      rows: [
        {
          label: 'Email',
          value: [{ mailto: 'ana+<x>@example.org' }],
        },
      ],
      reason: 'Motivo',
      showContact: false,
    });

    assert.match(
      rendered.html,
      /href="mailto:ana\+&lt;x&gt;@example\.org"[^>]*>ana\+&lt;x&gt;@example\.org<\/a>/
    );
    assert.doesNotMatch(rendered.html, /¿Dudas\?/);
    assert.doesNotMatch(rendered.html, /mailto:hola@classroompath\.eu/);
    assert.match(rendered.html, />ClassroomPath · Filtrado web escolar por aula<\/p>/);
    assert.doesNotMatch(rendered.text, /¿Dudas\?/);
    assert.match(rendered.text, /Email: ana\+<x>@example\.org/);
  });
});
