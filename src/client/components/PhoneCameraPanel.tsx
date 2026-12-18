import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { QrCode, Smartphone, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { getCachedPublicUrl } from '../db/offline';
import type { CompanionSessionInfo, CompanionShot } from '../../shared/types';

export const OWN_COMPANION_STORAGE_KEY = 'mystuff_own_cam_session';

interface PhoneCameraPanelProps {
  open: boolean;
  label: string;
  onShotReceived: (shot: CompanionShot) => void;
  onClose: () => void;
}

export const PhoneCameraPanel: React.FC<PhoneCameraPanelProps> = ({
  open,
  label,
  onShotReceived,
  onClose,
}) => {
  const [session, setSession] = useState<CompanionSessionInfo | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [cameraUrl, setCameraUrl] = useState<string>('');
  const [showQrWhenConnected, setShowQrWhenConnected] = useState(false);
  const [receivedCount, setReceivedCount] = useState(0);

  const lastIndexRef = useRef<number>(-1);
  const onShotRef = useRef(onShotReceived);
  onShotRef.current = onShotReceived;

  useEffect(() => {
    if (!open) {
      setSession(null);
      setQrDataUrl('');
      setReceivedCount(0);
      lastIndexRef.current = -1;
      return;
    }

    let cancelled = false;
    let createdSessionId: string | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    async function startSession() {
      try {
        const [created, pubUrl] = await Promise.all([
          apiFetch<{ session: CompanionSessionInfo }>(
            '/api/companion/sessions',
            {
              method: 'POST',
              body: JSON.stringify({ label }),
            }
          ),
          getCachedPublicUrl(),
        ]);
        if (cancelled) {
          void apiFetch(
            `/api/companion/sessions/${encodeURIComponent(created.session.id)}`,
            { method: 'DELETE' }
          ).catch(() => {});
          return;
        }

        createdSessionId = created.session.id;
        sessionStorage.setItem(OWN_COMPANION_STORAGE_KEY, createdSessionId);
        setSession(created.session);

        const baseOrigin = (pubUrl || window.location.origin).replace(/\/+$/, '');
        const url = `${baseOrigin}/camera/${encodeURIComponent(createdSessionId)}`;
        setCameraUrl(url);

        const qr = await QRCode.toDataURL(url, {
          margin: 1,
          width: 200,
          errorCorrectionLevel: 'M',
        });
        if (!cancelled) setQrDataUrl(qr);

        pollTimer = setInterval(async () => {
          if (!createdSessionId || cancelled) return;
          try {
            const res = await apiFetch<{
              session: CompanionSessionInfo;
              shots: CompanionShot[];
            }>(
              `/api/companion/sessions/${encodeURIComponent(
                createdSessionId
              )}?after=${lastIndexRef.current}`
            );
            if (cancelled) return;
            setSession(res.session);
            if (res.shots.length > 0) {
              for (const shot of res.shots) {
                if (shot.index > lastIndexRef.current) {
                  lastIndexRef.current = shot.index;
                  setReceivedCount((c) => c + 1);
                  onShotRef.current(shot);
                }
              }
            }
          } catch {
            // ignore transient network poll errors
          }
        }, 1000);
      } catch (err) {
        console.error('Failed starting companion session:', err);
      }
    }

    void startSession();

    return () => {
      cancelled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (createdSessionId) {
        if (
          sessionStorage.getItem(OWN_COMPANION_STORAGE_KEY) === createdSessionId
        ) {
          sessionStorage.removeItem(OWN_COMPANION_STORAGE_KEY);
        }
        void apiFetch(
          `/api/companion/sessions/${encodeURIComponent(createdSessionId)}`,
          { method: 'DELETE' }
        ).catch(() => {});
      }
    };
  }, [open, label]);

  if (!open) return null;

  const connected = Boolean(session?.phoneConnected);

  return (
    <div className="p-4 rounded-2xl bg-slate-900 border border-amber-500/40 space-y-3 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Smartphone
            className={`w-4 h-4 shrink-0 ${
              connected ? 'text-emerald-400' : 'text-amber-400'
            }`}
          />
          <span className="text-xs font-semibold text-slate-100 truncate">
            {connected
              ? `iPhone Camera Connected (${receivedCount} received)`
              : 'Waiting for iPhone Camera...'}
          </span>
          {connected && (
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {connected && (
            <button
              type="button"
              onClick={() => setShowQrWhenConnected((v) => !v)}
              className="px-2 py-1 rounded-lg bg-slate-800 text-[11px] text-slate-300 inline-flex items-center gap-1"
            >
              <QrCode className="w-3 h-3" />
              {showQrWhenConnected ? 'Hide QR' : 'QR'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white"
            title="Disconnect iPhone camera"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {(!connected || showQrWhenConnected) && (
        <div className="flex flex-col sm:flex-row items-center gap-4 pt-1">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt="Scan with iPhone"
              className="w-32 h-32 rounded-xl bg-white p-1.5 shrink-0"
            />
          ) : (
            <div className="w-32 h-32 rounded-xl bg-slate-800 animate-pulse shrink-0" />
          )}
          <div className="text-xs text-slate-300 space-y-1.5">
            <p className="font-medium text-amber-300">
              Two ways to open on your iPhone:
            </p>
            <ol className="list-decimal list-inside space-y-1 text-slate-400">
              <li>
                If <strong className="text-slate-200">My Stuff</strong> is open
                on your iPhone, just tap the green{' '}
                <strong className="text-emerald-300">
                  &ldquo;Open iPhone Camera&rdquo;
                </strong>{' '}
                banner at the top.
              </li>
              <li>
                Or point your iPhone Camera app at this QR code ({' '}
                <span className="font-mono text-[11px] text-slate-500 break-all">
                  {cameraUrl}
                </span>
                ).
              </li>
            </ol>
          </div>
        </div>
      )}

      {connected && !showQrWhenConnected && (
        <p className="text-xs text-emerald-300/90">
          Keep typing here on your Mac — every photo, receipt, or barcode you
          shoot on your iPhone drops straight into this form automatically.
        </p>
      )}
    </div>
  );
};
