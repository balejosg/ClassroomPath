import React, { useState } from 'react';
import { Button, Card, Input } from '../openpath/public-ui';
import { PasswordStrength } from '../components/PasswordStrength';
import GoogleLoginButton from '../components/GoogleLoginButton';
import {
  validateEmail,
  validatePassword,
  ERROR_MESSAGES_EN,
  ERROR_MESSAGES_ES,
} from '../utils/validation';
import { cpTrpcReact } from '../lib/dual-trpc-provider';
import { reportError } from '../lib/reportError';
import { getTrpcErrorMessage } from '../lib/trpc-error';
import { getSessionClientMode } from '../lib/session-client-mode';
import { CURRENT_TERMS_VERSION } from '../constants/legal';
import { CLASSROOMPATH_BRAND_ASSETS } from '../brand-assets';
import { useClassroomPathI18n } from '../i18n/classroompath-i18n';
import {
  getPasswordSetupError,
  getVerificationDeliveryMessage,
  normalizeEmailAddress,
  normalizeVerificationDeliveryState,
  persistAuthSession,
  type VerificationDeliveryState,
} from './auth-helpers';

interface Props {
  onLoginClick: () => void;
  onAuthenticated: () => void;
}

export function Register({ onLoginClick, onAuthenticated }: Props) {
  const { locale, t } = useClassroomPathI18n();
  const validationMessages = locale === 'es' ? ERROR_MESSAGES_ES : ERROR_MESSAGES_EN;
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [error, setError] = useState('');
  const [registrationState, setRegistrationState] = useState<VerificationDeliveryState | null>(
    null
  );
  const [resendError, setResendError] = useState('');

  const registerMutation = cpTrpcReact.auth.register.useMutation();
  const googleSignupMutation = cpTrpcReact.auth.googleSignup.useMutation();
  const resendVerificationMutation = cpTrpcReact.auth.generateEmailVerificationToken.useMutation();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const normalizedEmail = normalizeEmailAddress(email);
    const trimmedName = name.trim();

    // Validaciones
    if (!validateEmail(normalizedEmail)) {
      setError(validationMessages.invalidEmail);
      return;
    }

    const passwordSetupError = getPasswordSetupError({
      password,
      confirmPassword,
      termsAccepted,
      passwordPolicy: (candidatePassword) => validatePassword(candidatePassword).isValid,
      passwordErrorMessage: validationMessages.weakPassword,
      passwordMismatchMessage: validationMessages.passwordMismatch,
      termsRequiredMessage: validationMessages.termsRequired,
    });
    if (passwordSetupError) {
      setError(passwordSetupError);
      return;
    }

    try {
      const result = await registerMutation.mutateAsync({
        email: normalizedEmail,
        name: trimmedName,
        password,
        termsAccepted: true,
        termsVersion: CURRENT_TERMS_VERSION,
      });

      setRegistrationState(normalizeVerificationDeliveryState(result, normalizedEmail));
    } catch (err) {
      setError(
        getTrpcErrorMessage(
          err,
          {
            CONFLICT: t('auth.register.emailExists'),
            BAD_REQUEST: t('auth.error.invalidData'),
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          validationMessages.registrationFailed
        )
      );
      reportError('Failed to register user', err, {
        action: 'register',
        userRole: 'anonymous',
        email: normalizedEmail,
      });
    }
  };

  const handleGoogleSuccess = async (idToken: string) => {
    setError('');

    if (!termsAccepted) {
      setError(validationMessages.termsRequired);
      return;
    }

    try {
      const result = await googleSignupMutation.mutateAsync({
        idToken,
        termsAccepted: true,
        termsVersion: CURRENT_TERMS_VERSION,
        clientMode: getSessionClientMode(),
      });

      persistAuthSession(result);
      onAuthenticated();
    } catch (err) {
      setError(
        getTrpcErrorMessage(
          err,
          {
            FORBIDDEN: t('auth.register.googleForbidden'),
            BAD_REQUEST: t('auth.error.invalidData'),
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('auth.register.googleFailed')
        )
      );
      reportError('Failed to register user with Google', err, {
        action: 'google-signup',
        userRole: 'anonymous',
      });
    }
  };

  const handleResendVerification = async () => {
    if (!registrationState) return;

    setResendError('');
    try {
      const delivery = normalizeVerificationDeliveryState(
        await resendVerificationMutation.mutateAsync({ email: registrationState.email }),
        registrationState.email
      );
      setRegistrationState(delivery);
    } catch (err) {
      setResendError(
        getTrpcErrorMessage(
          err,
          {
            TOO_MANY_REQUESTS: t('auth.error.tooManyAttempts'),
          },
          t('auth.register.resendFailed')
        )
      );
      reportError('Failed to resend email verification', err, {
        action: 'resend-email-verification',
        userRole: 'anonymous',
        email: registrationState.email,
      });
    }
  };

  const isBusy =
    registerMutation.isPending ||
    googleSignupMutation.isPending ||
    resendVerificationMutation.isPending;

  if (registrationState) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
        <Card className="w-full max-w-md p-8">
          <img
            src={CLASSROOMPATH_BRAND_ASSETS.logoHorizontal}
            alt="ClassroomPath"
            width={560}
            height={128}
            className="mx-auto mb-6 h-12 w-auto"
          />
          <h1 className="text-2xl font-bold mb-4 text-center">{t('auth.register.reviewEmail')}</h1>
          <p className="text-sm text-gray-600 text-center leading-relaxed">
            {getVerificationDeliveryMessage(registrationState, t)}
          </p>

          {resendError ? (
            <div className="mt-4 rounded-md bg-red-100 p-3 text-sm text-red-700">{resendError}</div>
          ) : null}

          <Button
            type="button"
            data-testid="register-resend-verification"
            onClick={() => void handleResendVerification()}
            disabled={resendVerificationMutation.isPending}
            className="mt-6 w-full cursor-pointer"
          >
            {resendVerificationMutation.isPending
              ? t('app.common.processing')
              : t('auth.register.resendVerification')}
          </Button>

          <Button type="button" onClick={onLoginClick} className="mt-3 w-full cursor-pointer">
            {t('auth.register.goToLogin')}
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <Card className="w-full max-w-md p-8">
        <img
          src={CLASSROOMPATH_BRAND_ASSETS.logoHorizontal}
          alt="ClassroomPath"
          width={560}
          height={128}
          className="mx-auto mb-6 h-12 w-auto"
        />
        <h1 className="text-2xl font-bold mb-6 text-center">{t('auth.register.title')}</h1>

        {error && (
          <div className="mb-4 p-3 bg-red-100 text-red-700 rounded-md text-sm">{error}</div>
        )}

        <div className="mb-6">
          <GoogleLoginButton
            onSuccess={(token) => {
              void handleGoogleSuccess(token);
            }}
            disabled={isBusy}
            text="signup_with"
          />
        </div>

        <div className="mb-6 border-t border-gray-200" />

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700">
              {t('app.common.email')}
            </label>
            <Input
              type="email"
              name="email"
              data-testid="register-email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('auth.email.genericPlaceholder')}
              required
              disabled={isBusy}
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700">
              {t('app.common.name')}
            </label>
            <Input
              type="text"
              name="name"
              data-testid="register-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('auth.register.fullName.placeholder')}
              required
              disabled={isBusy}
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700">
              {t('app.common.password')}
            </label>
            <Input
              type="password"
              name="password"
              data-testid="register-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
              disabled={isBusy}
            />
            <PasswordStrength password={password} />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700">
              {t('app.common.confirmPassword')}
            </label>
            <Input
              type="password"
              name="confirmPassword"
              data-testid="register-confirm-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••"
              required
              disabled={isBusy}
            />
          </div>

          <div className="flex items-start gap-2">
            <input
              type="checkbox"
              id="terms"
              name="terms"
              data-testid="register-terms"
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              className="mt-1 h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 rounded touch:mt-1.5"
              disabled={isBusy}
            />
            <label htmlFor="terms" className="text-sm text-gray-600 touch:py-1">
              {t('auth.register.acceptTermsPrefix')}{' '}
              <a href="/terms.html" target="_blank" className="text-blue-600 hover:underline">
                {t('auth.register.termsLink')}
              </a>
            </label>
          </div>

          <Button
            type="submit"
            data-testid="register-submit"
            className="w-full cursor-pointer"
            disabled={isBusy || !termsAccepted}
          >
            {isBusy ? t('auth.register.creating') : t('auth.register.submit')}
          </Button>
        </form>

        <p className="mt-6 text-center text-sm text-gray-600">
          {t('auth.register.hasAccount')}{' '}
          <button
            type="button"
            onClick={onLoginClick}
            className="text-blue-600 font-medium hover:underline cursor-pointer touch:min-h-8"
          >
            {t('auth.register.login')}
          </button>
        </p>
      </Card>
    </div>
  );
}
