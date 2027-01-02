import { config } from '../config.js';
import { appendTestEmailSinkEntry } from '../lib/test-email-sink.js';
import { logger } from '../lib/logger.js';

export interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
}

export interface SendEmailResult {
  sent: boolean;
  provider: 'mock' | 'resend' | 'disabled';
  id?: string;
}

export class EmailDeliveryProviderError extends Error {
  readonly body: string;
  readonly status: number;

  constructor(message: string, options: { body: string; status: number }) {
    super(message);
    this.name = 'EmailDeliveryProviderError';
    this.body = options.body;
    this.status = options.status;
  }
}

// Only the error name is safe to repeat: the rest of the body may hold the recipient.
export function getProviderErrorName(body: string): string | undefined {
  try {
    const name = (JSON.parse(body) as { name?: unknown } | null)?.name;
    return typeof name === 'string' && /^\w{1,64}$/.test(name) ? name : undefined;
  } catch {
    return undefined;
  }
}

export function isReservedTestRecipient(to: string): boolean {
  const normalized = to.trim().toLowerCase();
  if (normalized.length === 0 || /\s/u.test(normalized)) {
    return false;
  }

  if (normalized.indexOf('@') !== normalized.lastIndexOf('@')) {
    return false;
  }

  const at = normalized.lastIndexOf('@');
  if (at <= 0) {
    return false;
  }

  const domain = normalized.slice(at + 1);
  return domain === 'test.local' || domain === 'classroompath.test';
}

export function formatResendFromAddress(fromEmail: string): string {
  const trimmed = fromEmail.trim();
  if (trimmed.length === 0 || trimmed.includes('<') || trimmed.includes('>')) {
    return trimmed;
  }

  return `ClassroomPath <${trimmed}>`;
}

async function writeMockDelivery(params: SendEmailParams): Promise<SendEmailResult> {
  await appendTestEmailSinkEntry({
    to: params.to,
    subject: params.subject,
    html: params.html,
    text: params.text,
    createdAt: new Date().toISOString(),
  });
  logger.info('Email delivery mocked for test environment');
  return { sent: true, provider: 'mock', id: 'mock-email' };
}

export async function sendTransactionalEmail(params: SendEmailParams): Promise<SendEmailResult> {
  const emailDeliveryMode = config.emailDeliveryMode;

  if (emailDeliveryMode === 'mock') {
    return writeMockDelivery(params);
  }

  if (emailDeliveryMode !== 'resend') {
    logger.warn('Resend delivery disabled because credentials are not configured');
    return { sent: false, provider: 'disabled' };
  }

  if (isReservedTestRecipient(params.to)) {
    return writeMockDelivery(params);
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from:
        config.resendFromEmail === null ? null : formatResendFromAddress(config.resendFromEmail),
      to: [params.to],
      subject: params.subject,
      html: params.html,
      text: params.text,
      ...(params.replyTo === undefined ? {} : { reply_to: params.replyTo }),
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    logger.error('Failed to send email with Resend', {
      status: response.status,
      providerError: getProviderErrorName(body),
    });
    throw new EmailDeliveryProviderError('Email delivery failed', {
      status: response.status,
      body: body.slice(0, 500),
    });
  }

  const payload = (await response.json().catch(() => ({}))) as { id?: unknown };
  return {
    sent: true,
    provider: 'resend',
    id: typeof payload.id === 'string' ? payload.id : undefined,
  };
}
