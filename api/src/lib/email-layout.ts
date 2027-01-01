import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import { config } from '../config.js';
import { getApiCopy, type ApiLocale } from './api-content.js';
import { escapeHtml } from './html.js';

export type EmailInline =
  | string
  | { strong: string }
  | { mailto: string }
  | { link: { label: string; url: string } };
export type EmailText = string | readonly EmailInline[];

export interface EmailContent {
  locale: ApiLocale;
  preheader: string;
  title: string;
  greeting?: string;
  paragraphs?: readonly EmailText[];
  rows?: ReadonlyArray<{ label: string; value: EmailText }>;
  action?: { label: string; url: string };
  notes?: readonly EmailText[];
  reason: string;
  showContact?: boolean;
}

const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const STYLE = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (max-width:520px){
.cp-outer{padding:0!important}
.cp-pad{padding-left:24px!important;padding-right:24px!important}
.cp-head,.cp-card{border-radius:0!important;border-left:0!important;border-right:0!important}
.cp-button,.cp-button a{display:block!important;text-align:center!important}
}
@media (prefers-color-scheme:dark){
.cp-bg{background:#0b1120!important}
.cp-card{background:#1e293b!important;border-color:#334155!important}
.cp-head{background:#0f172a!important;border-color:#334155!important}
.cp-title,.cp-strong{color:#f8fafc!important}
.cp-text{color:#cbd5e1!important}
.cp-muted{color:#94a3b8!important}
.cp-link{color:#93c5fd!important}
.cp-note{background:#0f172a!important;border-color:#334155!important}
.cp-rule{border-color:#334155!important}
}`.trim();

function inlineToHtml(text: EmailText): string {
  if (typeof text === 'string') {
    return escapeHtml(text);
  }

  return text
    .map((inline) => {
      if (typeof inline === 'string') {
        return escapeHtml(inline);
      }
      if ('strong' in inline) {
        return `<strong class="cp-strong" style="color:#0f172a">${escapeHtml(inline.strong)}</strong>`;
      }
      if ('link' in inline) {
        return `<a class="cp-link" href="${escapeHtml(inline.link.url)}" style="color:#1d4ed8">${escapeHtml(inline.link.label)}</a>`;
      }
      return `<a class="cp-link" href="mailto:${escapeHtml(inline.mailto)}" style="color:#1d4ed8">${escapeHtml(inline.mailto)}</a>`;
    })
    .join('');
}

function inlineToText(text: EmailText): string {
  if (typeof text === 'string') {
    return text;
  }

  return text
    .map((inline) => {
      if (typeof inline === 'string') {
        return inline;
      }
      if ('strong' in inline) {
        return inline.strong;
      }
      if ('link' in inline) {
        return `${inline.link.label} (${inline.link.url})`;
      }
      return inline.mailto;
    })
    .join('');
}

export function renderEmail(content: EmailContent): { html: string; text: string } {
  const copy = getApiCopy(content.locale).email;
  const locale = content.locale;
  const logoUrl = `${config.publicUrl}/brand/classroompath-favicon-512.png`;
  const showContact = content.showContact ?? true;
  const helpHtml = inlineToHtml(copy.contactHelp(PUBLIC_CONTACT_EMAIL));
  const helpText = inlineToText(copy.contactHelp(PUBLIC_CONTACT_EMAIL));
  const taglineHtml = escapeHtml(copy.tagline);
  const taglineText = copy.tagline;

  const para = (text: EmailText): string =>
    `<p class="cp-text" style="margin:0 0 16px;font-size:16px;line-height:26px;color:#334155;">${inlineToHtml(text)}</p>`;

  const rowsHtml = content.rows?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px">${content.rows
        .map(
          (row) =>
            `<tr><td class="cp-rule cp-muted" width="42%" valign="top" style="padding:10px 12px 10px 0;border-bottom:1px solid #e2e8f0;font-size:14px;line-height:22px;color:#5b6b82">${escapeHtml(row.label)}</td><td class="cp-rule cp-strong" valign="top" style="padding:10px 0;border-bottom:1px solid #e2e8f0;font-size:15px;line-height:22px;font-weight:600;color:#0f172a;word-break:break-word">${inlineToHtml(row.value)}</td></tr>`
        )
        .join('')}</table>`
    : '';

  const actionUrlHtml = content.action ? escapeHtml(content.action.url) : '';
  const buttonHtml = content.action
    ? `<table role="presentation" class="cp-button" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr><td align="center" bgcolor="#2563eb" style="border-radius:8px;background:#2563eb;mso-padding-alt:14px 28px"><a href="${actionUrlHtml}" style="display:inline-block;padding:14px 28px;font-size:16px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${escapeHtml(content.action.label)}</a></td></tr></table>`
    : '';

  const notesHtml = content.notes?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px"><tr><td class="cp-note" bgcolor="#f8fafc" style="padding:14px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px">${content.notes
        .map(
          (note, index) =>
            `<p class="cp-text" style="margin:${index ? '8px' : '0'} 0 0;font-size:14px;line-height:22px;color:#334155">${inlineToHtml(note)}</p>`
        )
        .join('')}</td></tr></table>`
    : '';

  const fallbackHtml = content.action
    ? `<p class="cp-muted" style="margin:0;font-size:13px;line-height:20px;color:#5b6b82">${escapeHtml(copy.buttonFallback)}<br><a class="cp-link" href="${actionUrlHtml}" style="color:#1d4ed8;word-break:break-all">${actionUrlHtml}</a></p>`
    : '';

  const footerHtml = `<p class="cp-muted" style="margin:0;font-size:13px;line-height:20px;color:#5b6b82">${showContact ? `${helpHtml}<br>` : ''}ClassroomPath · ${taglineHtml}</p>`;

  const html = `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(content.title)}</title><style>${STYLE}</style></head>
<body class="cp-bg" style="margin:0;padding:0;background:#f1f5f9;font-family:${FONT}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(content.preheader)}</div>
<table role="presentation" class="cp-bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f1f5f9" style="background:#f1f5f9"><tr><td class="cp-outer" align="center" style="padding:32px 16px">
<!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;text-align:left;font-family:${FONT}">
<tr><td class="cp-head cp-pad" bgcolor="#0f172a" style="padding:20px 40px;background:#0f172a;border:1px solid #0f172a;border-bottom:0;border-radius:12px 12px 0 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding-right:12px"><img src="${escapeHtml(logoUrl)}" width="36" height="36" alt="" style="display:block;border:0;width:36px;height:36px"></td><td style="font-size:18px;line-height:24px;font-weight:700;color:#ffffff">ClassroomPath</td></tr></table></td></tr>
<tr><td class="cp-card cp-pad" bgcolor="#ffffff" style="padding:36px 40px 32px;background:#ffffff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 12px 12px">
<h1 class="cp-title" style="margin:0 0 20px;font-size:24px;line-height:32px;font-weight:700;color:#0f172a">${escapeHtml(content.title)}</h1>
${content.greeting ? para(content.greeting) : ''}${(content.paragraphs ?? []).map((paragraph) => para(paragraph)).join('')}${rowsHtml}${buttonHtml}${notesHtml}${fallbackHtml}
</td></tr>
<tr><td class="cp-pad" style="padding:24px 40px 32px">
<p class="cp-muted" style="margin:0 0 12px;font-size:13px;line-height:20px;color:#5b6b82">${escapeHtml(content.reason)}</p>
${footerHtml}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;

  const textBlocks: string[] = [];
  if (content.greeting) {
    textBlocks.push(content.greeting);
  }
  for (const paragraph of content.paragraphs ?? []) {
    textBlocks.push(inlineToText(paragraph));
  }
  if (content.rows?.length) {
    textBlocks.push(
      content.rows.map((row) => `${row.label}: ${inlineToText(row.value)}`).join('\n')
    );
  }
  if (content.action) {
    textBlocks.push(`${content.action.label}:\n${content.action.url}`);
  }
  for (const note of content.notes ?? []) {
    textBlocks.push(inlineToText(note));
  }
  textBlocks.push(content.reason);
  if (showContact) {
    textBlocks.push(helpText);
  }
  textBlocks.push(`ClassroomPath · ${taglineText}`);

  return {
    html,
    text: textBlocks.join('\n\n'),
  };
}
