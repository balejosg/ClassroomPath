import {
  PUBLIC_CONTACT_EMAIL,
  getSchoolPlanById,
  getSchoolPlanForClassrooms,
  type SchoolPlan,
  type SchoolPlanId,
} from '@classroompath/contracts';

import { config } from '../../config.js';
import { getApiCopy, resolveApiLocale } from '../../lib/api-content.js';
import { sanitizeEmailDisplayName } from '../../lib/email-format.js';
import { renderEmail, type EmailText } from '../../lib/email-layout.js';
import { logger } from '../../lib/logger.js';
import { sendTransactionalEmail } from '../email.service.js';

export type NewBillingRequestKind = 'free_classroom' | 'annual';

function sanitizeSubjectPart(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveRequestPlan(kind: NewBillingRequestKind, classrooms: number): SchoolPlan {
  if (kind === 'free_classroom') {
    return getSchoolPlanById('free');
  }

  return getSchoolPlanForClassrooms(classrooms) ?? getSchoolPlanById('large');
}

function formatEuroEs(value: number): string {
  return new Intl.NumberFormat('es-ES', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(value);
}

export function buildNewBillingRequestEmail(params: {
  kind: NewBillingRequestKind;
  organizationName: string;
  userEmail: string;
  classrooms: number;
  existingOrganization: boolean;
}): {
  html: string;
  replyTo: string;
  subject: string;
  text: string;
} {
  const plan = resolveRequestPlan(params.kind, params.classrooms);
  const copy = getApiCopy('es');
  const planName = copy.billing.planNames[plan.id];
  const center =
    sanitizeEmailDisplayName(params.organizationName) ?? params.organizationName.trim();
  const requestType = params.existingOrganization ? 'Ampliación' : 'Alta nueva';
  const price = formatEuroEs(plan.annualPrice);
  const rows: ReadonlyArray<{ label: string; value: EmailText }> = [
    { label: 'Centro', value: center },
    { label: 'Correo', value: [{ mailto: params.userEmail }] },
    { label: 'Aulas pedidas', value: String(params.classrooms) },
    { label: 'Plan', value: planName },
    { label: 'Precio', value: price },
    { label: 'Tipo', value: requestType },
  ];
  const rendered = renderEmail({
    locale: 'es',
    preheader: `${requestType} · ${center}`,
    title: `Solicitud de plan: ${center}`,
    paragraphs: [],
    rows,
    reason: 'Enviado desde la solicitud de alta de la web.',
    showContact: false,
  });
  const text = [
    `Centro: ${center}`,
    `Correo: ${params.userEmail}`,
    `Aulas pedidas: ${String(params.classrooms)}`,
    `Plan: ${planName}`,
    `Precio: ${price}`,
    `Tipo: ${requestType}`,
  ].join('\n');

  return {
    subject: `Solicitud de plan ClassroomPath: ${sanitizeSubjectPart(params.organizationName)}`,
    replyTo: params.userEmail,
    text,
    html: rendered.html,
  };
}

export function buildPlanActivatedEmail(params: {
  recipientEmail: string;
  recipientName: string;
  kind: NewBillingRequestKind;
  planId: SchoolPlanId;
  limit: number;
  locale?: string | null;
}): {
  html: string;
  replyTo: string;
  subject: string;
  text: string;
} {
  const locale = resolveApiLocale(params.locale ?? 'es');
  const copy = getApiCopy(locale);
  const recipientName = sanitizeEmailDisplayName(params.recipientName);
  const planName = copy.billing.planNames[params.planId];
  const loginUrl = `${config.publicUrl}/login`;
  const guideUrl = `${config.publicUrl}/guia-instalacion.html`;
  const notes: EmailText[] = [copy.billing.planActiveGuideNote(guideUrl)];
  if (params.kind === 'annual') {
    notes.push(copy.billing.planActiveInvoiceNote);
  }
  const rendered = renderEmail({
    locale,
    preheader: copy.billing.planActivePreheader,
    title: copy.billing.planActiveTitle,
    greeting: copy.email.greeting(recipientName),
    paragraphs: [copy.billing.planActiveBody(planName, params.limit)],
    action: { label: copy.billing.planActiveActionLabel, url: loginUrl },
    notes,
    reason: copy.billing.planActiveReason,
  });

  return {
    subject: copy.billing.planActiveSubject,
    replyTo: PUBLIC_CONTACT_EMAIL,
    html: rendered.html,
    text: rendered.text,
  };
}

function logDeliveryFailure(event: string, error?: unknown): void {
  logger.warn('Billing email delivery failed', {
    event,
    providerError: error instanceof Error ? error.name : undefined,
  });
}

export async function sendNewBillingRequestEmail(params: {
  kind: NewBillingRequestKind;
  organizationName: string;
  userEmail: string;
  classrooms: number;
  existingOrganization: boolean;
}): Promise<void> {
  try {
    const email = buildNewBillingRequestEmail(params);
    const delivery = await sendTransactionalEmail({
      to: PUBLIC_CONTACT_EMAIL,
      replyTo: email.replyTo,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
    if (!delivery.sent) {
      logDeliveryFailure('new_request');
    }
  } catch (error) {
    logDeliveryFailure('new_request', error);
  }
}

export async function sendPlanActivatedEmail(params: {
  recipientEmail: string;
  recipientName: string;
  kind: NewBillingRequestKind;
  planId: SchoolPlanId;
  limit: number;
  locale?: string | null;
}): Promise<void> {
  try {
    const email = buildPlanActivatedEmail(params);
    const delivery = await sendTransactionalEmail({
      to: params.recipientEmail,
      replyTo: email.replyTo,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
    if (!delivery.sent) {
      logDeliveryFailure('plan_activated');
    }
  } catch (error) {
    logDeliveryFailure('plan_activated', error);
  }
}
