import React, { useEffect, useMemo, useState } from 'react';

import { cpTrpc } from '../lib/cp-trpc';
import { useClassroomPathT } from '../i18n/classroompath-i18n';

type PushState =
  | 'idle'
  | 'enabling'
  | 'enabled'
  | 'denied'
  | 'unsupported'
  | 'install-ios'
  | 'disabled'
  | 'error';

function urlBase64ToArrayBuffer(value: string): ArrayBuffer {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = `${value}${padding}`.replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));

  for (let index = 0; index < raw.length; index += 1) {
    output[index] = raw.charCodeAt(index);
  }

  return output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength);
}

function hasPushSupport(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    typeof window.PushManager !== 'undefined'
  );
}

function isAppleMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;

  const userAgent = navigator.userAgent || '';
  const classicIos = /iPad|iPhone|iPod/.test(userAgent);
  const modernIpad = /Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1;
  return classicIos || modernIpad;
}

function isStandaloneApp(): boolean {
  if (typeof window === 'undefined') return false;

  const navigatorWithStandalone = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    navigatorWithStandalone.standalone === true
  );
}

function getInitialPushState(): PushState {
  if (isAppleMobileDevice() && !isStandaloneApp()) return 'install-ios';
  return hasPushSupport() ? 'idle' : 'unsupported';
}

const PUSH_SUBSCRIBE_TIMEOUT_MS = 20_000;

class PushServiceUnavailableError extends Error {}

async function getCurrentBrowserSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration?.('/');
  return (await registration?.pushManager.getSubscription?.()) ?? null;
}

async function subscribeWithTimeout(
  pushManager: PushManager,
  options: PushSubscriptionOptionsInit
): Promise<PushSubscription> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new PushServiceUnavailableError('push subscribe timed out'));
    }, PUSH_SUBSCRIBE_TIMEOUT_MS);
  });

  try {
    return await Promise.race([pushManager.subscribe(options), timeout]);
  } catch (error) {
    // Chromium reports an unreachable push service (FCM blocked, no Play
    // Services, Brave without Google push) as AbortError "push service error".
    if (
      error instanceof DOMException &&
      (error.name === 'AbortError' || /push service/i.test(error.message))
    ) {
      throw new PushServiceUnavailableError(error.message);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function subscriptionToInput(subscription: PushSubscription) {
  const serialized = subscription.toJSON();
  return {
    endpoint: serialized.endpoint ?? subscription.endpoint,
    expirationTime: serialized.expirationTime ?? null,
    keys: {
      p256dh: serialized.keys?.p256dh ?? '',
      auth: serialized.keys?.auth ?? '',
    },
  };
}

export function PushNotificationControl() {
  const t = useClassroomPathT();
  const [state, setState] = useState<PushState>(getInitialPushState);
  const [message, setMessage] = useState('');
  const buttonLabel = useMemo(
    () => (state === 'enabling' ? t('pwa.enabling') : t('pwa.enable')),
    [state, t]
  );

  useEffect(() => {
    if (state !== 'idle') return;

    let active = true;
    void Promise.all([
      cpTrpc.push.getStatus.query(),
      getCurrentBrowserSubscription().catch(() => null),
    ])
      .then(([status, localSubscription]) => {
        if (!active) return;
        if (!status.pushEnabled) {
          setState('disabled');
          setMessage(t('pwa.notConfigured'));
          return;
        }
        // The server lists every device of this user; only this browser's own
        // stored subscription means notifications are active here.
        const localEndpoint = localSubscription?.endpoint;
        if (
          localEndpoint &&
          status.subscriptions.some((subscription) => subscription.endpoint === localEndpoint)
        ) {
          setState('enabled');
        }
      })
      .catch(() => {
        if (!active) return;
        setState('idle');
      });

    return () => {
      active = false;
    };
  }, [state, t]);

  const enableNotifications = async () => {
    if (state === 'install-ios') {
      return;
    }

    if (!hasPushSupport()) {
      setState('unsupported');
      return;
    }

    setState('enabling');
    setMessage('');

    try {
      const permission =
        Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') {
        setState('denied');
        setMessage(t('pwa.permissionDenied'));
        return;
      }

      const vapid = await cpTrpc.push.getVapidPublicKey.query();
      if (!vapid.enabled || !vapid.publicKey) {
        setState('disabled');
        setMessage(t('pwa.notConfigured'));
        return;
      }

      const registration = await navigator.serviceWorker.register('/classroompath-sw.js', {
        scope: '/',
      });
      const existingSubscription = await registration.pushManager.getSubscription?.();
      const subscription =
        existingSubscription ??
        (await subscribeWithTimeout(registration.pushManager, {
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToArrayBuffer(vapid.publicKey),
        }));

      await cpTrpc.push.subscribe.mutate({
        subscription: subscriptionToInput(subscription),
      });

      setState('enabled');
      setMessage(t('pwa.enabled'));
    } catch (error) {
      setState('error');
      if (error instanceof PushServiceUnavailableError) {
        setMessage(t('pwa.pushServiceUnavailable'));
        return;
      }
      setMessage(error instanceof Error ? error.message : t('pwa.enableFailed'));
    }
  };

  if (state === 'unsupported') {
    return null;
  }

  if (state === 'install-ios') {
    return (
      <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 p-4 text-slate-900">
        <p className="text-sm font-semibold">{t('pwa.iosTitle')}</p>
        <p className="mt-1 text-sm text-slate-700">{t('pwa.iosBody')}</p>
      </div>
    );
  }

  return (
    <div className="mb-4 flex flex-col gap-3 rounded-md border border-sky-200 bg-sky-50 p-4 text-slate-900 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-sm font-semibold">{t('pwa.requestAlerts')}</p>
        {message ? <p className="mt-1 text-sm text-slate-700">{message}</p> : null}
      </div>
      <button
        className="inline-flex min-h-10 items-center justify-center rounded-md bg-sky-700 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-800 disabled:cursor-not-allowed disabled:bg-slate-400"
        disabled={state === 'enabling' || state === 'enabled'}
        onClick={enableNotifications}
        type="button"
      >
        {state === 'enabled' ? t('pwa.enabled') : buttonLabel}
      </button>
    </div>
  );
}
