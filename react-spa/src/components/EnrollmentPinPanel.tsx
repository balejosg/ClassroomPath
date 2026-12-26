import React, { useCallback, useEffect, useRef, useState } from 'react';

import { cpTrpc } from '../lib/cp-trpc';
import { useClassroomPathT } from '../i18n/classroompath-i18n';

export interface ClassroomPathEnrollmentPinState {
  active: boolean;
  pin: string | null;
  expiresAt: string | null;
  useCount: number;
}

interface Props {
  classroomId: string;
  variant?: 'bar' | 'modal';
}

// The classroom view mounts the bar and the install modal as two panels for the
// same classroom. Generating a PIN revokes the previous one, so a change made
// in one panel must reach every other panel of that classroom: a panel that
// kept the revoked PIN would hand teachers a code the installer rejects.
type PinStateListener = (state: ClassroomPathEnrollmentPinState) => void;
const pinStateListeners = new Map<string, Set<PinStateListener>>();

function subscribePinState(classroomId: string, listener: PinStateListener): () => void {
  const listeners = pinStateListeners.get(classroomId) ?? new Set<PinStateListener>();
  listeners.add(listener);
  pinStateListeners.set(classroomId, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) pinStateListeners.delete(classroomId);
  };
}

function publishPinState(classroomId: string, state: ClassroomPathEnrollmentPinState): void {
  for (const listener of pinStateListeners.get(classroomId) ?? []) listener(state);
}

function formatRemaining(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return hours > 0 ? `${String(hours)}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

export default function EnrollmentPinPanel({
  classroomId,
  variant = 'bar',
}: Props): React.ReactElement | null {
  const t = useClassroomPathT();
  const tRef = useRef(t);
  tRef.current = t;
  const [state, setState] = useState<ClassroomPathEnrollmentPinState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'generate' | 'revoke' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState<'generate' | 'revoke' | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    setState(null);
    setError(null);
    setLoading(true);
    setCopied(false);
    setConfirming(null);

    void cpTrpc.enrollmentPin.getActivePin
      .query({ classroomId })
      .then((nextState) => {
        if (cancelled) return;
        setState(nextState);
      })
      .catch(() => {
        if (cancelled) return;
        setState(null);
        setError(tRef.current('cp.enrollmentPin.error'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [classroomId]);

  useEffect(
    () =>
      subscribePinState(classroomId, (nextState) => {
        setState(nextState);
        setLoading(false);
        setCopied(false);
        setConfirming(null);
      }),
    [classroomId]
  );

  useEffect(() => {
    const ticker = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(ticker);
  }, []);

  const runAction = useCallback(
    async (action: 'generate' | 'revoke') => {
      if (busy) return;
      setConfirming(null);
      setBusy(action);
      setError(null);
      try {
        const nextState =
          action === 'generate'
            ? await cpTrpc.enrollmentPin.generatePin.mutate({ classroomId })
            : await cpTrpc.enrollmentPin.revokePin.mutate({ classroomId });
        publishPinState(classroomId, nextState);
        setNowMs(Date.now());
      } catch {
        setError(tRef.current('cp.enrollmentPin.error'));
      } finally {
        setBusy(null);
      }
    },
    [busy, classroomId]
  );

  const handleCopy = useCallback(() => {
    if (!state?.pin) return;
    try {
      void navigator.clipboard.writeText(state.pin).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      });
    } catch {
      // Clipboard access is best-effort; the PIN stays visible for manual entry.
    }
  }, [state?.pin]);

  const expiresAtMs = state?.expiresAt ? Date.parse(state.expiresAt) : Number.NaN;
  const hasExpiry = Number.isFinite(expiresAtMs);
  const isExpired = hasExpiry && expiresAtMs <= nowMs;
  const isActive = Boolean(state?.active && state.pin && !isExpired);
  const remaining = hasExpiry ? formatRemaining(expiresAtMs - nowMs) : '';
  const expiresAtLabel = hasExpiry ? new Date(expiresAtMs).toLocaleTimeString() : '';

  const barClassName = isActive
    ? 'mb-4 rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3'
    : 'mb-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2';

  return (
    <div
      data-testid={variant === 'bar' ? 'cp-enrollment-pin-bar' : 'cp-enrollment-pin-panel'}
      className={
        variant === 'bar'
          ? barClassName
          : 'rounded-lg border border-slate-200 bg-slate-50 px-4 py-3'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-semibold text-slate-900">{t('cp.enrollmentPin.title')}</span>
        {loading ? (
          <span className="text-xs text-slate-500">{t('cp.enrollmentPin.loading')}</span>
        ) : isActive && state?.pin ? (
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="cp-enrollment-pin-code"
              className="rounded-md border border-amber-300 bg-white px-3 py-1 font-mono text-base font-bold tracking-widest text-slate-900"
            >
              {state.pin}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium touch:min-h-11 text-slate-700 hover:bg-slate-50"
            >
              {copied ? t('cp.enrollmentPin.copied') : t('cp.enrollmentPin.copy')}
            </button>
            <span className="text-xs text-slate-600">
              {t('cp.enrollmentPin.expiresIn', { remaining, time: expiresAtLabel })}
            </span>
            <span className="text-xs text-slate-600">
              {t('cp.enrollmentPin.useCount', { count: state.useCount })}
            </span>
            {confirming ? (
              <>
                <span className="text-xs font-medium text-red-700">
                  {confirming === 'generate'
                    ? t('cp.enrollmentPin.confirmRegenerate')
                    : t('cp.enrollmentPin.confirmRevoke')}
                </span>
                <button
                  type="button"
                  onClick={() => void runAction(confirming)}
                  disabled={busy !== null}
                  className="rounded-md bg-red-600 px-2.5 py-1.5 text-xs font-medium touch:min-h-11 text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {confirming === 'generate'
                    ? t('cp.enrollmentPin.confirmRegenerateAction')
                    : t('cp.enrollmentPin.confirmRevokeAction')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(null)}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium touch:min-h-11 text-slate-700 hover:bg-slate-50"
                >
                  {t('cp.enrollmentPin.cancel')}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setConfirming('generate')}
                  disabled={busy !== null}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium touch:min-h-11 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {t('cp.enrollmentPin.regenerate')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming('revoke')}
                  disabled={busy !== null}
                  className="rounded-md border border-red-300 bg-white px-2.5 py-1.5 text-xs font-medium touch:min-h-11 text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  {t('cp.enrollmentPin.revoke')}
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-600">{t('cp.enrollmentPin.notActive')}</span>
            <button
              type="button"
              onClick={() => void runAction('generate')}
              disabled={busy !== null}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium touch:min-h-11 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy === 'generate'
                ? t('cp.enrollmentPin.generating')
                : t('cp.enrollmentPin.generate')}
            </button>
          </div>
        )}
      </div>
      {variant === 'modal' ? (
        <p className="mt-2 text-xs text-slate-600">{t('cp.enrollmentPin.instructions')}</p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}
