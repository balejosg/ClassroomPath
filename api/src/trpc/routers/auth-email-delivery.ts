import { randomUUID } from 'node:crypto';

import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';
import bcrypt from 'bcrypt';

import { config } from '../../config.js';
import { replaceEmailVerificationToken } from '../../db/openpath-repos/auth-tokens.repo.js';
import { getApiCopy, resolveApiLocale } from '../../lib/api-content.js';
import {
  formatEmailDate,
  formatEmailTimeZoneLabel,
  sanitizeEmailDisplayName,
} from '../../lib/email-format.js';
import { renderEmail } from '../../lib/email-layout.js';
import { logger } from '../../lib/logger.js';
import { scrubLogText } from '../../openpath/request-log.js';
import { isReservedTestRecipient, sendTransactionalEmail } from '../../services/email.service.js';

export interface EmailVerificationDeliveryResult {
  email: string;
  verificationRequired: true;
  emailSent: boolean;
  verificationUrl?: string;
  verificationExpiresAt: string;
}

export interface EmailVerificationTokenIssueResult {
  verificationToken: string;
  verificationExpiresAt: string;
}

const EMAIL_VERIFICATION_TTL_HOURS = 24;
const EMAIL_VERIFICATION_BCRYPT_ROUNDS = 12;

function buildEmailVerificationUrl(params: { email: string; token: string }): string {
  return `${config.publicUrl}/login?email=${encodeURIComponent(params.email)}&token=${encodeURIComponent(params.token)}`;
}

export function buildEmailVerificationEmail(params: {
  locale?: string | null;
  name: string;
  verificationExpiresAt: string;
  verificationUrl: string;
}): {
  html: string;
  replyTo: string;
  subject: string;
  text: string;
} {
  const locale = resolveApiLocale(params.locale);
  const copy = getApiCopy(locale).email;
  const recipientName = sanitizeEmailDisplayName(params.name);
  const date = formatEmailDate(params.verificationExpiresAt, locale);
  const timeZoneLabel = formatEmailTimeZoneLabel(locale);
  const rendered = renderEmail({
    locale,
    preheader: copy.verificationPreheader,
    title: copy.verificationTitle,
    greeting: copy.greeting(recipientName),
    paragraphs: [copy.verificationIntro],
    action: { label: copy.verificationActionLabel, url: params.verificationUrl },
    notes: [copy.verificationExpiresNote(date, timeZoneLabel)],
    reason: copy.verificationReason,
  });

  return {
    subject: copy.verificationSubject,
    replyTo: PUBLIC_CONTACT_EMAIL,
    html: rendered.html,
    text: rendered.text,
  };
}

export async function issueOpenPathEmailVerificationToken(
  userId: string
): Promise<EmailVerificationTokenIssueResult> {
  const verificationToken = randomUUID().replace(/-/g, '').slice(0, 12);
  const verificationExpiresAt = new Date();
  verificationExpiresAt.setHours(verificationExpiresAt.getHours() + EMAIL_VERIFICATION_TTL_HOURS);

  await replaceEmailVerificationToken(userId, {
    id: `verify_${randomUUID().slice(0, 8)}`,
    tokenHash: await bcrypt.hash(verificationToken, EMAIL_VERIFICATION_BCRYPT_ROUNDS),
    expiresAt: verificationExpiresAt,
  });

  return {
    verificationToken,
    verificationExpiresAt: verificationExpiresAt.toISOString(),
  };
}

function redactVerificationDeliveryError(
  error: unknown,
  sensitiveValues: readonly string[]
): string {
  let message = error instanceof Error ? error.message : String(error);

  for (const value of sensitiveValues) {
    if (value.length > 0) {
      message = message.split(value).join('[REDACTED]');
    }
  }

  return scrubLogText(message);
}

export async function deliverEmailVerification(params: {
  email: string;
  locale?: string | null;
  name: string;
  verificationToken: string;
  verificationExpiresAt: string;
}): Promise<EmailVerificationDeliveryResult> {
  const verificationUrl = buildEmailVerificationUrl({
    email: params.email,
    token: params.verificationToken,
  });

  let emailSent = false;
  try {
    const email = buildEmailVerificationEmail({
      locale: params.locale,
      name: params.name,
      verificationExpiresAt: params.verificationExpiresAt,
      verificationUrl,
    });
    const delivery = await sendTransactionalEmail({
      to: params.email,
      subject: email.subject,
      text: email.text,
      html: email.html,
      replyTo: email.replyTo,
    });

    emailSent = delivery.sent;
  } catch (error) {
    logger.warn('Email verification delivery failed', {
      error: redactVerificationDeliveryError(error, [
        params.name,
        sanitizeEmailDisplayName(params.name) ?? '',
        params.email,
        params.verificationToken,
        verificationUrl,
        encodeURIComponent(params.email),
      ]),
    });
  }

  const result: EmailVerificationDeliveryResult = {
    email: params.email,
    verificationRequired: true,
    emailSent,
    verificationExpiresAt: params.verificationExpiresAt,
  };

  if (isReservedTestRecipient(params.email)) {
    result.verificationUrl = verificationUrl;
  }

  return result;
}

export async function issueEmailVerificationDelivery(params: {
  userId: string;
  email: string;
  locale?: string | null;
  name: string;
}): Promise<EmailVerificationDeliveryResult> {
  const verification = await issueOpenPathEmailVerificationToken(params.userId);
  return deliverEmailVerification({
    email: params.email,
    locale: params.locale,
    name: params.name,
    verificationToken: verification.verificationToken,
    verificationExpiresAt: verification.verificationExpiresAt,
  });
}
