/**
 * GoogleLoginButton -- self-contained Google Identity Services button for ClassroomPath auth.
 *
 * Depends on src/openpath/public-google (GoogleCredentialResponse type + google.accounts.id
 * global type augmentation).  On mount it: (1) dynamically injects the GSI SDK script if not
 * already present and polls until window.google.accounts.id is ready, (2) fetches the Google
 * client ID from /api/config, then (3) calls google.accounts.id.initialize + renderButton.
 * Both phases run inside an AbortController so teardown on unmount or prop change is clean.
 * Render failures are retried up to GOOGLE_RENDER_MAX_ATTEMPTS (5) via a MutationObserver +
 * fallback timeout; after exhausting retries a user-visible retry button is shown.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { GoogleCredentialResponse } from '../openpath/public-google';
import '../openpath/public-google';

import { reportError } from '../lib/reportError';
import { useClassroomPathT } from '../i18n/classroompath-i18n';

type GoogleButtonText = 'signin_with' | 'signup_with' | 'continue_with' | 'signin';

interface GoogleLoginButtonProps {
  onSuccess: (idToken: string) => void;
  disabled?: boolean;
  text?: GoogleButtonText;
}

interface ConfigResponse {
  googleClientId?: string;
}

type ActiveGoogleButtonRender = {
  clientId: string;
  element: HTMLDivElement;
  text: GoogleButtonText;
  width: number;
};

const GOOGLE_SDK_SRC = 'https://accounts.google.com/gsi/client';
const GOOGLE_SDK_TIMEOUT_MS = 10_000;
const GOOGLE_SDK_POLL_MS = 100;
const GOOGLE_RENDER_CHECK_MS = 250;
const GOOGLE_RENDER_MAX_ATTEMPTS = 5;
/** Google draws its button at a fixed pixel width, within these limits. */
const GOOGLE_BUTTON_MIN_WIDTH = 200;
const GOOGLE_BUTTON_MAX_WIDTH = 300;

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, delayMs);
  });
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

async function ensureGoogleSdk(signal: AbortSignal): Promise<void> {
  const existingScript = document.querySelector<HTMLScriptElement>(
    `script[src="${GOOGLE_SDK_SRC}"]`
  );

  if (!existingScript) {
    const script = document.createElement('script');
    script.src = GOOGLE_SDK_SRC;
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
  }

  const deadline = Date.now() + GOOGLE_SDK_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (window.google?.accounts.id) {
      return;
    }

    await wait(GOOGLE_SDK_POLL_MS);
  }

  throw new Error('Google Identity Services failed to load');
}

async function fetchGoogleClientId(signal: AbortSignal): Promise<string> {
  const response = await fetch('/api/config', { signal });

  if (!response.ok) {
    throw new Error(`Config request failed with status ${response.status}`);
  }

  const config = (await response.json()) as ConfigResponse;
  if (!config.googleClientId) {
    throw new Error('Google OAuth is not configured');
  }

  return config.googleClientId;
}

function hasRenderedGoogleButton(element: HTMLDivElement | null): boolean {
  return Boolean(element && element.childElementCount > 0);
}

/** The width to draw in the space given. A hidden container measures nothing. */
function googleButtonWidth(container: HTMLDivElement | null, drawnWidth?: number): number {
  const available = container?.clientWidth;
  if (!available) return drawnWidth ?? GOOGLE_BUTTON_MAX_WIDTH;
  return Math.min(Math.max(available, GOOGLE_BUTTON_MIN_WIDTH), GOOGLE_BUTTON_MAX_WIDTH);
}

function isSameRenderTarget(
  current: ActiveGoogleButtonRender | null,
  next: ActiveGoogleButtonRender
): boolean {
  return (
    current?.clientId === next.clientId &&
    current.text === next.text &&
    current.element === next.element &&
    current.width === next.width
  );
}

export default function GoogleLoginButton({
  onSuccess,
  disabled = false,
  text = 'signin_with',
}: GoogleLoginButtonProps) {
  const t = useClassroomPathT();
  const tRef = useRef(t);
  tRef.current = t;
  const containerRef = useRef<HTMLDivElement>(null);
  const googleButtonRef = useRef<HTMLDivElement>(null);
  const renderTimerIdsRef = useRef<number[]>([]);
  const renderObserverRef = useRef<MutationObserver | null>(null);
  const activeRenderRef = useRef<ActiveGoogleButtonRender | null>(null);
  const onSuccessRef = useRef(onSuccess);
  const [googleClientId, setGoogleClientId] = useState<string | null>(null);
  const [sdkReady, setSdkReady] = useState(false);
  const [buttonRendered, setButtonRendered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  onSuccessRef.current = onSuccess;

  const clearRenderTimers = useCallback(() => {
    for (const timerId of renderTimerIdsRef.current) {
      window.clearTimeout(timerId);
    }
    renderTimerIdsRef.current = [];
    renderObserverRef.current?.disconnect();
    renderObserverRef.current = null;
  }, []);

  const markGoogleButtonRendered = useCallback((buttonElement: HTMLDivElement): boolean => {
    if (!hasRenderedGoogleButton(buttonElement)) {
      return false;
    }

    buttonElement.classList.remove('opacity-0');
    setButtonRendered(true);
    setError(null);
    return true;
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    setGoogleClientId(null);
    setSdkReady(false);
    setButtonRendered(false);
    setError(null);
    activeRenderRef.current = null;
    if (googleButtonRef.current) {
      googleButtonRef.current.innerHTML = '';
    }
    clearRenderTimers();

    void Promise.all([ensureGoogleSdk(controller.signal), fetchGoogleClientId(controller.signal)])
      .then(([, clientId]) => {
        if (controller.signal.aborted) {
          return;
        }

        setGoogleClientId(clientId);
        setSdkReady(true);
      })
      .catch((loadError: unknown) => {
        if (isAbortError(loadError) || controller.signal.aborted) {
          return;
        }

        setError(tRef.current('google.loadFailed'));
        reportError('Failed to prepare Google login button', loadError, {
          action: 'google-button-bootstrap',
          userRole: 'anonymous',
        });
      });

    return () => {
      controller.abort();
      clearRenderTimers();
    };
  }, [clearRenderTimers, reloadKey]);

  const renderGoogleButton = useCallback(
    (attempt = 0, forceRender = false) => {
      const buttonElement = googleButtonRef.current;
      if (!buttonElement || !googleClientId || !window.google?.accounts.id) {
        return;
      }

      const nextRender: ActiveGoogleButtonRender = {
        clientId: googleClientId,
        element: buttonElement,
        text,
        width: googleButtonWidth(containerRef.current, activeRenderRef.current?.width),
      };

      if (!forceRender && isSameRenderTarget(activeRenderRef.current, nextRender)) {
        if (hasRenderedGoogleButton(buttonElement)) {
          setButtonRendered(true);
          setError(null);
        }
        return;
      }

      try {
        clearRenderTimers();
        buttonElement.innerHTML = '';
        activeRenderRef.current = nextRender;
        setButtonRendered(false);
        window.google.accounts.id.initialize({
          client_id: googleClientId,
          callback: (response: GoogleCredentialResponse) => {
            onSuccessRef.current(response.credential);
          },
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        window.google.accounts.id.renderButton(buttonElement, {
          theme: 'outline',
          size: 'large',
          width: String(nextRender.width),
          text,
          shape: 'rectangular',
          logo_alignment: 'left',
        });

        if (markGoogleButtonRendered(buttonElement)) {
          return;
        }

        const observer = new MutationObserver(() => {
          if (markGoogleButtonRendered(buttonElement)) {
            clearRenderTimers();
          }
        });
        observer.observe(buttonElement, { childList: true, subtree: true });
        renderObserverRef.current = observer;

        const timerId = window.setTimeout(() => {
          if (markGoogleButtonRendered(buttonElement)) {
            clearRenderTimers();
            return;
          }

          if (attempt + 1 < GOOGLE_RENDER_MAX_ATTEMPTS) {
            renderGoogleButton(attempt + 1, true);
            return;
          }

          setButtonRendered(false);
          activeRenderRef.current = null;
          setError(tRef.current('google.renderFailed'));
          reportError('Google login button did not render after retries', null, {
            action: 'google-button-render',
            userRole: 'anonymous',
            attemptCount: attempt + 1,
          });
        }, GOOGLE_RENDER_CHECK_MS);

        renderTimerIdsRef.current.push(timerId);
      } catch (renderError: unknown) {
        setButtonRendered(false);
        activeRenderRef.current = null;
        setError(tRef.current('google.renderFailed'));
        reportError('Failed to render Google login button', renderError, {
          action: 'google-button-render',
          userRole: 'anonymous',
          attemptCount: attempt + 1,
        });
      }
    },
    [clearRenderTimers, googleClientId, markGoogleButtonRendered, text]
  );

  useEffect(() => {
    clearRenderTimers();

    if (!sdkReady || !googleClientId) {
      return;
    }

    if (hasRenderedGoogleButton(googleButtonRef.current)) {
      setButtonRendered(true);
    }

    if (!disabled) {
      renderGoogleButton(0);
    }

    const resizeObserver =
      disabled || typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const drawn = activeRenderRef.current;
            if (drawn && drawn.width !== googleButtonWidth(containerRef.current, drawn.width)) {
              renderGoogleButton(0);
            }
          });
    if (containerRef.current) resizeObserver?.observe(containerRef.current);

    return () => {
      resizeObserver?.disconnect();
      clearRenderTimers();
    };
  }, [clearRenderTimers, disabled, googleClientId, renderGoogleButton, sdkReady]);

  const handleRetry = () => {
    activeRenderRef.current = null;
    if (googleButtonRef.current) {
      googleButtonRef.current.innerHTML = '';
    }
    setButtonRendered(false);
    setError(null);
    setReloadKey((current) => current + 1);
  };

  return (
    // Its content does not widen it, so it follows the space around it in both directions.
    <div
      ref={containerRef}
      className="my-4 flex w-full justify-center [contain:inline-size]"
      data-testid="google-login-container"
    >
      <div
        className={`w-full max-w-[300px] ${disabled ? 'pointer-events-none opacity-50' : ''}`}
        data-testid="google-login-button-wrapper"
      >
        <div className="relative min-h-10">
          {!buttonRendered && !error ? (
            <div
              className="absolute inset-0 rounded-lg border border-slate-200 bg-slate-100 animate-pulse"
              aria-label={t('google.loading.aria')}
            />
          ) : null}

          <div
            ref={googleButtonRef}
            data-testid="google-signin-btn"
            className={buttonRendered ? '' : 'opacity-0'}
          />
        </div>

        {error ? (
          <button
            type="button"
            onClick={handleRetry}
            disabled={disabled}
            className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 touch:min-h-11"
          >
            {t('google.retry')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
