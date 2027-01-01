import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import { renderEmail, type EmailText } from '../lib/email-layout.js';
import { logger } from '../lib/logger.js';
import { refusal } from '../lib/trpc-errors.js';
import {
  sendTransactionalEmail,
  type SendEmailParams,
  type SendEmailResult,
} from './email.service.js';

export const CONTACT_REQUEST_WINDOW_MS = 60 * 60 * 1000;
export const CONTACT_REQUEST_MAX_PER_IP = 5;
export const CONTACT_REQUEST_MAX_TOTAL = 30;
export const CONTACT_REQUEST_MAX_TRACKED_IPS = 500;

const NOT_PROVIDED = 'No indicado';

const INTENT_LABELS = {
  quote: 'Presupuesto',
  remoteActivation: 'Sesión remota',
  demo: 'Demo',
} as const;

const DEPLOYMENT_PARTNER_LABELS = {
  no: 'No',
  yes: 'Sí',
  notSure: 'No lo sé',
} as const;

export interface ContactRequestInput {
  name: string;
  center: string;
  email: string;
  classrooms?: number;
  technicalOwner?: string;
  deploymentPartnerNeed?: 'no' | 'yes' | 'notSure';
  intent: 'quote' | 'remoteActivation' | 'demo';
}

export interface ContactRequestServiceOptions {
  now?: () => number;
  sendEmail?: (params: SendEmailParams) => Promise<SendEmailResult>;
}

export interface ContactRequestService {
  submit(input: ContactRequestInput, clientIp: string): Promise<void>;
}

interface WindowState {
  start: number;
  count: number;
}

function sanitizeSubjectPart(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildContactMessage(input: ContactRequestInput): {
  html: string;
  subject: string;
  text: string;
} {
  const classroomsLabel = input.classrooms === undefined ? NOT_PROVIDED : String(input.classrooms);
  const technicalOwner = input.technicalOwner?.trim() || NOT_PROVIDED;
  const deploymentPartner =
    input.deploymentPartnerNeed === undefined
      ? null
      : DEPLOYMENT_PARTNER_LABELS[input.deploymentPartnerNeed];
  const intentLabel = INTENT_LABELS[input.intent];

  const fields: Array<[string, string]> = [
    ['Qué necesitas', intentLabel],
    ['Nombre', input.name],
    ['Centro', input.center],
    ['Email', input.email],
    ['N.º de aulas (aprox.)', classroomsLabel],
    ['Responsable técnico', technicalOwner],
    ...(deploymentPartner === null
      ? []
      : [['¿Necesita socio de implantación?', deploymentPartner] as [string, string]]),
  ];

  const rows: ReadonlyArray<{ label: string; value: EmailText }> = [
    { label: 'Qué necesitas', value: intentLabel },
    { label: 'Nombre', value: input.name },
    { label: 'Centro', value: input.center },
    { label: 'Email', value: [{ mailto: input.email }] },
    { label: 'N.º de aulas (aprox.)', value: classroomsLabel },
    { label: 'Responsable técnico', value: technicalOwner },
    ...(deploymentPartner === null
      ? []
      : [{ label: '¿Necesita socio de implantación?', value: deploymentPartner }]),
  ];

  const rendered = renderEmail({
    locale: 'es',
    preheader: `${intentLabel} · ${input.name}`,
    title: `Solicitud de ${input.center}`,
    paragraphs: [],
    rows,
    reason: `Enviado desde el formulario de contacto de la web. Si respondes a este correo, le llegará a ${input.name}.`,
    showContact: false,
  });

  return {
    subject: `Solicitud ClassroomPath: ${sanitizeSubjectPart(input.center)}`,
    text: fields.map(([label, value]) => `${label}: ${value}`).join('\n'),
    html: rendered.html,
  };
}

function emailUnavailable(): Error {
  return refusal('SERVICE_UNAVAILABLE', 'Contact email delivery unavailable', 'email_unavailable');
}

export function createContactRequestService(
  options: ContactRequestServiceOptions = {}
): ContactRequestService {
  const now = options.now ?? (() => Date.now());
  const sendEmail = options.sendEmail ?? sendTransactionalEmail;
  const ipWindows = new Map<string, WindowState>();
  let totalWindow: WindowState = { start: 0, count: 0 };

  function pruneIpWindows(currentTime: number): void {
    for (const [ip, state] of ipWindows) {
      if (currentTime - state.start >= CONTACT_REQUEST_WINDOW_MS) {
        ipWindows.delete(ip);
      }
    }

    while (ipWindows.size > CONTACT_REQUEST_MAX_TRACKED_IPS) {
      const oldest = ipWindows.keys().next().value;
      if (oldest === undefined) break;
      ipWindows.delete(oldest);
    }
  }

  function consume(clientIp: string): void {
    const currentTime = now();

    if (currentTime - totalWindow.start >= CONTACT_REQUEST_WINDOW_MS) {
      totalWindow = { start: currentTime, count: 0 };
    }

    pruneIpWindows(currentTime);

    if (totalWindow.count >= CONTACT_REQUEST_MAX_TOTAL) {
      throw refusal('TOO_MANY_REQUESTS', 'Too many contact requests', 'rate_limited');
    }

    let ipState = ipWindows.get(clientIp);
    if (!ipState) {
      if (ipWindows.size >= CONTACT_REQUEST_MAX_TRACKED_IPS) {
        const oldest = ipWindows.keys().next().value;
        if (oldest !== undefined) ipWindows.delete(oldest);
      }
      ipState = { start: currentTime, count: 0 };
      ipWindows.set(clientIp, ipState);
    }

    if (ipState.count >= CONTACT_REQUEST_MAX_PER_IP) {
      throw refusal('TOO_MANY_REQUESTS', 'Too many contact requests', 'rate_limited');
    }

    ipState.count += 1;
    totalWindow.count += 1;
  }

  return {
    async submit(input, clientIp) {
      consume(clientIp);
      const message = buildContactMessage(input);

      let delivery: SendEmailResult;
      try {
        delivery = await sendEmail({
          to: PUBLIC_CONTACT_EMAIL,
          replyTo: input.email,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
      } catch (error) {
        logger.warn('Contact request email delivery failed', {
          providerError: error instanceof Error ? error.name : undefined,
        });
        throw emailUnavailable();
      }

      if (!delivery.sent) {
        throw emailUnavailable();
      }
    },
  };
}

const defaultContactRequestService = createContactRequestService();

export async function submitContactRequest(
  input: ContactRequestInput,
  clientIp: string
): Promise<void> {
  await defaultContactRequestService.submit(input, clientIp);
}
