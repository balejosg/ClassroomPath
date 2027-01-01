import type { SchoolPlanId } from '@classroompath/contracts';

import type { EmailText } from './email-layout.js';

export type ApiLocale = 'en' | 'es';

export type OrganizationInvitationRole = 'admin' | 'teacher';

export function resolveApiLocale(locale?: string | null): ApiLocale {
  return locale?.toLowerCase().startsWith('es') ? 'es' : 'en';
}

export const apiCopy = {
  en: {
    email: {
      greeting: (name: string | null) => (name ? `Hello ${name},` : 'Hello,'),
      contactHelp: (email: string): EmailText => ['Questions? Write to ', { mailto: email }],
      tagline: 'Web filtering by classroom',
      buttonFallback: 'Button not working? Copy this address into your browser:',
      invitationSubject: (organizationName: string | null) =>
        organizationName
          ? `Invitation to ${organizationName} on ClassroomPath`
          : 'Invitation to your school on ClassroomPath',
      invitationPreheader: (organizationName: string | null, role: OrganizationInvitationRole) =>
        `${organizationName ?? 'Your school'} invited you as ${
          role === 'admin' ? 'an administrator' : 'a teacher'
        }.`,
      invitationTitle: (organizationName: string | null) =>
        `You have been invited to ${organizationName ?? 'your school'}`,
      invitationIntro: (
        organizationName: string | null,
        role: OrganizationInvitationRole
      ): EmailText => [
        { strong: organizationName ?? 'Your school' },
        ' uses ClassroomPath to decide which websites can be opened in each classroom, and has invited you as ',
        role === 'admin' ? 'an ' : 'a ',
        { strong: role === 'admin' ? 'administrator' : 'teacher' },
        '.',
      ],
      invitationBody:
        'Activate your access to get in. If you do not have an account yet, you will choose your password then.',
      invitationActionLabel: 'Activate access',
      invitationExpiresNote: (date: string, timeZoneLabel: string): EmailText => [
        'This link expires on ',
        { strong: date },
        ` (${timeZoneLabel}). If you miss it, ask your school for a new invitation.`,
      ],
      invitationReason: (organizationName: string | null) =>
        `You received this email because an administrator at ${
          organizationName ?? 'your school'
        } entered your address to invite you. If you were not expecting it, you can ignore it: no account will be created.`,
      verificationSubject: 'Verify your ClassroomPath email',
      verificationPreheader: 'We just need to confirm that this address is yours.',
      verificationTitle: 'Verify your email',
      verificationIntro:
        'Your ClassroomPath account has been created. We just need to confirm that this address is yours; then you can sign in.',
      verificationActionLabel: 'Verify email',
      verificationExpiresNote: (date: string, timeZoneLabel: string): EmailText => [
        'This link expires on ',
        { strong: date },
        ` (${timeZoneLabel}). If you miss it, ask for another one from the sign-in screen.`,
      ],
      verificationReason:
        'You received this email because someone created a ClassroomPath account with this address. If it was not you, you can ignore it: nobody can sign in to that account until the email is verified.',
      resetSubject: 'Reset your ClassroomPath access',
      resetPreheader: 'Choose a new password. The link lasts one hour.',
      resetTitle: 'Choose a new password',
      resetIntro:
        'Your school administrator generated this link so you can get back into ClassroomPath.',
      resetActionLabel: 'Reset password',
      resetExpiresNote: (date: string, timeZoneLabel: string): EmailText => [
        'This link expires on ',
        { strong: date },
        ` (${timeZoneLabel}). If you miss it, ask your school administrator for another one.`,
      ],
      resetForwardingNote:
        'Do not forward this email: anyone who opens the link can change your password.',
      resetReason:
        'You received this email because your school administrator requested it for your account. If you do not need it, you can ignore it: your current password still works.',
    },
    errors: {
      invitationDeliveryFailed:
        'The invitation email could not be sent. Try again from this screen.',
      resetDeliveryFailed:
        'The recovery email could not be sent. Generate a new email to try again.',
      activeInvitationExists: 'An active invitation already exists for this email',
      noOrganizationsAvailable: 'No organizations are available',
      organizationSelectionRequired: 'Select an organization to request access',
      inactiveGroupClone: 'Inactive groups cannot be cloned',
      invitationLoginRequired: 'Sign in with the invited account to accept this invitation.',
      invitationEmailMismatch: 'You must sign in with the invited email to accept this invitation.',
      invitationPasswordRequired: 'Create a password to activate this invitation.',
      noPendingInvitation: 'You do not have any pending invitations.',
      logoutRevocationFailed:
        'The OpenPath session could not be revoked. The local session was closed.',
      currentTermsRequired: 'You must accept the current terms version',
    },
    billing: {
      planNames: {
        free: 'Free classroom',
        small: 'Small school',
        medium: 'Medium school',
        large: 'Large school',
      } satisfies Record<SchoolPlanId, string>,
      planActiveSubject: 'Your ClassroomPath plan is active',
      planActivePreheader: 'Your plan is ready and you can start creating classrooms.',
      planActiveTitle: 'Your plan is active',
      planActiveBody: (planName: string, limit: number): string =>
        limit === 1
          ? `Your ${planName} plan is active. You can create 1 classroom.`
          : `Your ${planName} plan is active. You can create up to ${String(limit)} classrooms.`,
      planActiveActionLabel: 'Sign in',
      planActiveGuideNote: (url: string): EmailText => [
        'To install the computers, follow the ',
        { link: { label: 'Installation guide (in Spanish)', url } },
        '.',
      ],
      planActiveInvoiceNote: 'The invoice will arrive separately.',
      planActiveReason:
        'You received this email because your ClassroomPath sign-up request was approved.',
    },
    push: {
      newDomainRequestTitle: 'New domain request',
      newLocalRequestTitle: 'New unblock request',
      newDomainRequestBody: (domain: string) => `${domain} is requesting access`,
      newDomainRequestGroupBody: (domain: string, groupName: string, scopeLabel?: string | null) =>
        scopeLabel
          ? `${domain} is requesting access - ${scopeLabel}: ${groupName}`
          : `${domain} is requesting access - ${groupName}`,
      newLocalRequestBody: (label: string, groupName: string, scopeLabel?: string | null) =>
        scopeLabel ? `${label} - ${scopeLabel}: ${groupName}` : `${label} - ${groupName}`,
      localFilesLabel: 'Files on the computer',
      localServersLabel: 'Local servers (localhost)',
      groupOwnLabel: 'Your group',
      groupCenterLabel: 'Center',
      approveAction: 'Approve',
    },
  },
  es: {
    email: {
      greeting: (name: string | null) => (name ? `Hola, ${name}:` : 'Hola:'),
      contactHelp: (email: string): EmailText => ['¿Dudas? Escríbenos a ', { mailto: email }],
      tagline: 'Filtrado web escolar por aula',
      buttonFallback: '¿No funciona el botón? Copia esta dirección en tu navegador:',
      invitationSubject: (organizationName: string | null) =>
        organizationName
          ? `Invitación a ${organizationName} en ClassroomPath`
          : 'Invitación a tu centro en ClassroomPath',
      invitationPreheader: (organizationName: string | null, role: OrganizationInvitationRole) =>
        `${organizationName ?? 'Tu centro'} te ha invitado ${
          role === 'admin' ? 'con permisos de administración' : 'como docente'
        }.`,
      invitationTitle: (organizationName: string | null) =>
        `Te han invitado a ${organizationName ?? 'tu centro'}`,
      invitationIntro: (
        organizationName: string | null,
        role: OrganizationInvitationRole
      ): EmailText => [
        { strong: organizationName ?? 'Tu centro' },
        ' usa ClassroomPath para decidir qué páginas web se pueden abrir en cada aula, y te ha invitado ',
        ...(role === 'admin'
          ? [{ strong: 'con permisos de administración' }, '.']
          : ['como ', { strong: 'docente' }, '.']),
      ],
      invitationBody:
        'Activa tu acceso para entrar. Si todavía no tienes cuenta, elegirás tu contraseña en ese momento.',
      invitationActionLabel: 'Activar acceso',
      invitationExpiresNote: (date: string, timeZoneLabel: string): EmailText => [
        'El enlace caduca el ',
        { strong: date },
        ` (${timeZoneLabel}). Si se te pasa, pide otra invitación a tu centro.`,
      ],
      invitationReason: (organizationName: string | null) =>
        `Recibes este correo porque la administración de ${
          organizationName ?? 'tu centro'
        } ha escrito tu dirección para invitarte. Si no lo esperabas, no hagas nada: no se creará ninguna cuenta.`,
      verificationSubject: 'Verifica tu correo de ClassroomPath',
      verificationPreheader: 'Solo falta confirmar que esta dirección es tuya.',
      verificationTitle: 'Verifica tu correo',
      verificationIntro:
        'Tu cuenta de ClassroomPath ya está creada. Solo falta confirmar que esta dirección es tuya; después podrás iniciar sesión.',
      verificationActionLabel: 'Verificar correo',
      verificationExpiresNote: (date: string, timeZoneLabel: string): EmailText => [
        'El enlace caduca el ',
        { strong: date },
        ` (${timeZoneLabel}). Si se te pasa, pide otro desde la pantalla de inicio de sesión.`,
      ],
      verificationReason:
        'Recibes este correo porque alguien ha creado una cuenta en ClassroomPath con esta dirección. Si no has sido tú, no hagas nada: sin verificar el correo no se puede entrar en esa cuenta.',
      resetSubject: 'Restablece tu acceso a ClassroomPath',
      resetPreheader: 'Elige una contraseña nueva. El enlace dura una hora.',
      resetTitle: 'Elige una contraseña nueva',
      resetIntro:
        'La administración de tu centro ha generado este enlace para que puedas volver a entrar en ClassroomPath.',
      resetActionLabel: 'Restablecer contraseña',
      resetExpiresNote: (date: string, timeZoneLabel: string): EmailText => [
        'El enlace caduca el ',
        { strong: date },
        ` (${timeZoneLabel}). Si se te pasa, pide otro a la administración de tu centro.`,
      ],
      resetForwardingNote:
        'No reenvíes este correo: quien abra el enlace puede cambiar tu contraseña.',
      resetReason:
        'Recibes este correo porque la administración de tu centro lo ha pedido para tu cuenta. Si no lo necesitas, no hagas nada: tu contraseña actual sigue funcionando.',
    },
    errors: {
      invitationDeliveryFailed: 'No se pudo enviar la invitación. Reintenta desde esta pantalla.',
      resetDeliveryFailed:
        'No se pudo enviar el correo de recuperación. Genera un nuevo correo para reintentar.',
      activeInvitationExists: 'Ya existe una invitación activa para este correo',
      noOrganizationsAvailable: 'No hay organizaciones disponibles',
      organizationSelectionRequired: 'Debes seleccionar una organización para solicitar acceso',
      inactiveGroupClone: 'No se puede clonar un grupo inactivo',
      invitationLoginRequired: 'Inicia sesión con la cuenta invitada para aceptar esta invitación.',
      invitationEmailMismatch:
        'Debes iniciar sesión con el correo invitado para aceptar esta invitación.',
      invitationPasswordRequired: 'Debes crear una contraseña para activar esta invitación.',
      noPendingInvitation: 'No tienes ninguna invitación pendiente.',
      logoutRevocationFailed: 'No se pudo revocar la sesión en OpenPath. La sesión local se cerró.',
      currentTermsRequired: 'Debes aceptar la versión vigente de los términos',
    },
    billing: {
      planNames: {
        free: 'Aula gratis',
        small: 'Centro pequeño',
        medium: 'Centro mediano',
        large: 'Centro grande',
      } satisfies Record<SchoolPlanId, string>,
      planActiveSubject: 'Tu plan de ClassroomPath está activo',
      planActivePreheader: 'Tu plan ya está listo y puedes crear aulas.',
      planActiveTitle: 'Tu plan está activo',
      planActiveBody: (planName: string, limit: number): string =>
        limit === 1
          ? `El plan ${planName} está activo. Puedes crear 1 aula.`
          : `El plan ${planName} está activo. Puedes crear hasta ${String(limit)} aulas.`,
      planActiveActionLabel: 'Entrar al panel',
      planActiveGuideNote: (url: string): EmailText => [
        'Para instalar los equipos, sigue la ',
        { link: { label: 'Guía de instalación', url } },
        '.',
      ],
      planActiveInvoiceNote: 'La factura te llegará por separado.',
      planActiveReason:
        'Recibes este correo porque se ha aprobado tu solicitud de alta en ClassroomPath.',
    },
    push: {
      newDomainRequestTitle: 'Nueva solicitud de dominio',
      newLocalRequestTitle: 'Nueva solicitud de desbloqueo',
      newDomainRequestBody: (domain: string) => `${domain} solicita acceso`,
      newDomainRequestGroupBody: (domain: string, groupName: string, scopeLabel?: string | null) =>
        scopeLabel
          ? `${domain} solicita acceso - ${scopeLabel}: ${groupName}`
          : `${domain} solicita acceso - ${groupName}`,
      newLocalRequestBody: (label: string, groupName: string, scopeLabel?: string | null) =>
        scopeLabel ? `${label} - ${scopeLabel}: ${groupName}` : `${label} - ${groupName}`,
      localFilesLabel: 'Archivos del equipo',
      localServersLabel: 'Servidores locales (localhost)',
      groupOwnLabel: 'Tu grupo',
      groupCenterLabel: 'Centro',
      approveAction: 'Aprobar',
    },
  },
} as const;

export function getApiCopy(locale?: string | null) {
  return apiCopy[resolveApiLocale(locale)];
}
