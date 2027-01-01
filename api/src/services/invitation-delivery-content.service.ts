import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import { getApiCopy, resolveApiLocale } from '../lib/api-content.js';
import {
  formatEmailDate,
  formatEmailTimeZoneLabel,
  sanitizeEmailDisplayName,
} from '../lib/email-format.js';
import { renderEmail } from '../lib/email-layout.js';

type OrganizationInvitationEmailParams = {
  expiresAtIso: string;
  invitationUrl: string;
  locale?: string | null;
  organizationName: string;
  recipientName: string;
  role: 'admin' | 'teacher';
};

export function buildOrganizationInvitationEmail(params: OrganizationInvitationEmailParams): {
  html: string;
  replyTo: string;
  subject: string;
  text: string;
} {
  const locale = resolveApiLocale(params.locale);
  const copy = getApiCopy(locale).email;
  const recipientName = sanitizeEmailDisplayName(params.recipientName);
  const organizationName = sanitizeEmailDisplayName(params.organizationName);
  const date = formatEmailDate(params.expiresAtIso, locale);
  const timeZoneLabel = formatEmailTimeZoneLabel(locale);
  const rendered = renderEmail({
    locale,
    preheader: copy.invitationPreheader(organizationName, params.role),
    title: copy.invitationTitle(organizationName),
    greeting: copy.greeting(recipientName),
    paragraphs: [copy.invitationIntro(organizationName, params.role), copy.invitationBody],
    action: { label: copy.invitationActionLabel, url: params.invitationUrl },
    notes: [copy.invitationExpiresNote(date, timeZoneLabel)],
    reason: copy.invitationReason(organizationName),
  });

  return {
    subject: copy.invitationSubject(organizationName),
    replyTo: PUBLIC_CONTACT_EMAIL,
    html: rendered.html,
    text: rendered.text,
  };
}
