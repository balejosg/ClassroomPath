import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  buildNewBillingRequestEmail,
  buildPlanActivatedEmail,
} from '../src/services/billing/billing-email.service.js';

describe('billing email builders', () => {
  test('builds the Spanish new-request notification with plan, price and request type', () => {
    const email = buildNewBillingRequestEmail({
      kind: 'annual',
      organizationName: 'IES Central',
      userEmail: 'ana@example.com',
      classrooms: 5,
      existingOrganization: false,
    });

    assert.equal(email.replyTo, 'ana@example.com');
    assert.match(email.subject, /IES Central/);
    assert.match(email.text, /Centro: IES Central/);
    assert.match(email.text, /Correo: ana@example\.com/);
    assert.match(email.text, /Aulas pedidas: 5/);
    assert.match(email.text, /Plan: Centro mediano/);
    assert.match(email.text, /Precio: 350\s€/);
    assert.match(email.text, /Tipo: Alta nueva/);
    assert.match(email.html, /<a class="cp-link" href="mailto:ana@example\.com"/);
  });

  test('marks an existing organization request as an expansion and free classroom as free', () => {
    const expansion = buildNewBillingRequestEmail({
      kind: 'annual',
      organizationName: 'IES Central',
      userEmail: 'ana@example.com',
      classrooms: 12,
      existingOrganization: true,
    });
    assert.match(expansion.text, /Plan: Centro grande/);
    assert.match(expansion.text, /Precio: 590\s€/);
    assert.match(expansion.text, /Tipo: Ampliación/);

    const free = buildNewBillingRequestEmail({
      kind: 'free_classroom',
      organizationName: 'IES Central',
      userEmail: 'ana@example.com',
      classrooms: 1,
      existingOrganization: false,
    });
    assert.match(free.text, /Plan: Aula gratis/);
    assert.match(free.text, /Precio: 0\s€/);
    assert.match(free.text, /Tipo: Alta nueva/);

    const small = buildNewBillingRequestEmail({
      kind: 'annual',
      organizationName: 'IES Central',
      userEmail: 'ana@example.com',
      classrooms: 3,
      existingOrganization: false,
    });
    assert.match(small.text, /Plan: Centro pequeño/);
    assert.match(small.text, /Precio: 190\s€/);
  });

  test('escapes a school name with script tags in the HTML notification', () => {
    const email = buildNewBillingRequestEmail({
      kind: 'free_classroom',
      organizationName: '<script>alert(1)</script>',
      userEmail: 'ana@example.com',
      classrooms: 1,
      existingOrganization: false,
    });

    assert.match(email.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(email.html, /<script>alert\(1\)<\/script>/);
  });

  test('builds the Spanish approval email with limit, login button, guide and annual invoice note', () => {
    const annual = buildPlanActivatedEmail({
      recipientEmail: 'ana@example.com',
      recipientName: 'Ana Pérez',
      kind: 'annual',
      planId: 'medium',
      limit: 10,
    });

    assert.equal(annual.subject, 'Tu plan de ClassroomPath está activo');
    assert.match(annual.html, /<html lang="es">/);
    assert.match(annual.html, /Tu plan está activo/);
    assert.match(annual.text, /Hola, Ana Pérez:/);
    assert.match(annual.text, /Puedes crear hasta 10 aulas/);
    assert.match(annual.html, /href="http:\/\/localhost:5173\/login"/);
    assert.match(annual.html, /href="http:\/\/localhost:5173\/guia-instalacion\.html"/);
    assert.match(annual.text, /La factura te llegará por separado\./);
  });

  test('omits the invoice note for free classrooms and renders English when asked', () => {
    const free = buildPlanActivatedEmail({
      recipientEmail: 'ana@example.com',
      recipientName: '<script>Ana</script>',
      kind: 'free_classroom',
      planId: 'free',
      limit: 1,
    });
    assert.doesNotMatch(free.text, /factura/i);
    assert.match(free.text, /Puedes crear 1 aula\./);
    assert.doesNotMatch(free.text, /hasta 1 aula/);
    assert.match(free.html, /&lt;script&gt;Ana&lt;\/script&gt;/);
    assert.doesNotMatch(free.html, /<script>Ana<\/script>/);

    const english = buildPlanActivatedEmail({
      recipientEmail: 'ana@example.com',
      recipientName: 'Ana',
      kind: 'annual',
      planId: 'small',
      limit: 3,
      locale: 'en-US',
    });
    assert.equal(english.subject, 'Your ClassroomPath plan is active');
    assert.match(english.html, /<html lang="en">/);
    assert.match(english.text, /The invoice will arrive separately\./);
    assert.match(english.html, /Installation guide \(in Spanish\)/);

    const englishOne = buildPlanActivatedEmail({
      recipientEmail: 'ana@example.com',
      recipientName: 'Ana',
      kind: 'free_classroom',
      planId: 'free',
      limit: 1,
      locale: 'en',
    });
    assert.match(englishOne.text, /You can create 1 classroom\./);
    assert.doesNotMatch(englishOne.text, /up to 1 classroom/);
  });
});
