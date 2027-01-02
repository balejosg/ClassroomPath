import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import { persistSession } from '../lib/auth-storage';
import type { ClassroomPathT } from '../i18n/classroompath-i18n';

export type AuthResultWithUser = { user: unknown };
export type VerificationDeliveryState = {
  email: string;
  emailSent: boolean;
};

type PasswordSetupValidationOptions = {
  password: string;
  confirmPassword: string;
  termsAccepted: boolean;
  passwordErrorMessage: string;
  passwordMismatchMessage: string;
  termsRequiredMessage: string;
  passwordPolicy?: (password: string) => boolean;
};

export function isAuthResultWithUser(value: unknown): value is AuthResultWithUser {
  return typeof value === 'object' && value !== null && 'user' in value;
}

export function normalizeEmailAddress(email: string): string {
  return email.trim().toLowerCase();
}

export function persistAuthSession(result: unknown): void {
  persistSession({ user: isAuthResultWithUser(result) ? result.user : undefined });
}

export function normalizeVerificationDeliveryState(
  value: unknown,
  fallbackEmail = ''
): VerificationDeliveryState {
  const candidate =
    value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;

  return {
    email: typeof candidate?.email === 'string' ? candidate.email : fallbackEmail,
    emailSent: candidate?.emailSent === true,
  };
}

export function getVerificationDeliveryMessage(
  delivery: Pick<VerificationDeliveryState, 'email' | 'emailSent'>,
  t: ClassroomPathT
): string {
  return delivery.emailSent
    ? t('auth.register.linkSent', { email: delivery.email })
    : t('auth.register.linkUnconfirmed', {
        email: delivery.email,
        contact: PUBLIC_CONTACT_EMAIL,
      });
}

export function getPasswordSetupError(options: PasswordSetupValidationOptions): string | null {
  const passwordIsValid = options.passwordPolicy
    ? options.passwordPolicy(options.password)
    : options.password.length >= 8;

  if (!passwordIsValid) {
    return options.passwordErrorMessage;
  }

  if (options.password !== options.confirmPassword) {
    return options.passwordMismatchMessage;
  }

  if (!options.termsAccepted) {
    return options.termsRequiredMessage;
  }

  return null;
}
