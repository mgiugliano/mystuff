import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Barcode,
  Camera,
  CheckCircle2,
  Image as ImageIcon,
  Laptop,
  Loader2,
  Receipt,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { compressImageFile } from '../lib/image';
import { ScannerModal } from '../components/ScannerModal';
import type { CompanionSessionInfo, CompanionShotKind } from '../../shared/types';

interface SentPreview {
  id: string;
  kind: CompanionShotKind;
  previewUrl?: string;
  label: string;
}

export const RemoteCameraPage: React.FC = () => {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();

  const [session, setSession] = useState<CompanionSessionInfo | null>(null);
  const [ended, setEnded] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentList, setSentList] = useState<SentPreview[]>([]);
  const [scannerOpen, setScannerOpen] = useState(false);

  useEffect(() => {
    if (!sessionId) return;
    let active = true;

    apiFetch<{ session: CompanionSessionInfo }>(
      `/api/companion/sessions/${encodeURIComponent(sessionId)}/connect`,
      { method: 'POST' }
    )
      .then((res) => {
        if (active) setSession(res.session);
      })
      .catch(() => {
        if (active) setEnded(true);
      });

    // Check periodically if laptop finished/closed the session
    const timer = setInterval(() => {
      apiFetch<{ session: CompanionSessionInfo }>(
        `/api/companion/sessions/${encodeURIComponent(sessionId)}?after=999999`
      )
        .then((res) => {
          if (active) setSession(res.session);
        })
        .catch(() => {
          if (active) setEnded(true);
        });
    }, 3000);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [sessionId]);

  const handleCaptureFiles = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'photo' | 'invoice'
  ) => {
    const files = Array.from(e.target.files || []);
    if (!sessionId || files.length === 0) return;

    setSending(true);
    setError(null);
    try {
      for (const file of files) {
        const comp = await compressImageFile(file);
        const res = await apiFetch<{
          session: CompanionSessionInfo;
          shot: { id: string };
        }>(`/api/companion/sessions/${encodeURIComponent(sessionId)}/shots`, {
          method: 'POST',
          body: JSON.stringify({
            kind,
            base64: comp.base64,
            mimeType: comp.mimeType,
            originalName: comp.originalName,
          }),
        });
        setSession(res.session);
        setSentList((prev) => [
          {
            id: res.shot.id,
            kind,
            previewUrl: comp.dataUrl,
            label: kind === 'invoice' ? 'Receipt sent' : 'Photo sent',
          },
          ...prev,
        ]);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
      e.target.value = '';
    }
  };

  const handleBarcodeScanned = async (code: string) => {
    if (!sessionId) return;
    setSending(true);
    setError(null);
    try {
      const res = await apiFetch<{
        session: CompanionSessionInfo;
        shot: { id: string };
      }>(`/api/companion/sessions/${encodeURIComponent(sessionId)}/shots`, {
        method: 'POST',
        body: JSON.stringify({
          kind: 'barcode',
          barcode: code,
        }),
      });
      setSession(res.session);
      setSentList((prev) => [
        {
          id: res.shot.id,
          kind: 'barcode',
          label: `Barcode: ${code}`,
        },
        ...prev,
      ]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  if (ended) {
    return (
      <div className="py-14 px-5 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mx-auto">
          <CheckCircle2 className="w-7 h-7 text-emerald-400" />
        </div>
        <h1 className="text-lg font-bold text-slate-100">
          Laptop Camera Session Finished
        </h1>
        <p className="text-xs text-slate-400 max-w-xs mx-auto">
          Your shots were sent to your laptop, or the session was closed on your Mac.
        </p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="px-5 py-2.5 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm"
        >
          Back to My Stuff
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-8">
      {/* Live Pairing Header */}
      <div className="p-4 rounded-2xl bg-emerald-950/35 border border-emerald-500/40 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/20 flex items-center justify-center shrink-0">
            <Laptop className="w-5 h-5 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              Paired with Laptop
            </div>
            <div className="text-sm font-bold text-slate-100 truncate">
              {session?.label || 'Connecting...'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => navigate('/')}
          className="px-3 py-1.5 rounded-xl bg-slate-800 text-xs text-slate-200 inline-flex items-center gap-1 shrink-0"
        >
          <X className="w-3.5 h-3.5" />
          Done
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-700/50 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Primary Big Thumb Trigger: Item Camera */}
      <label className="flex flex-col items-center justify-center gap-2 py-8 px-4 rounded-3xl bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 font-bold cursor-pointer shadow-lg shadow-amber-500/15 transition">
        {sending ? (
          <Loader2 className="w-10 h-10 animate-spin" />
        ) : (
          <Camera className="w-10 h-10" />
        )}
        <span className="text-lg">
          {sending ? 'Beaming to Laptop...' : 'Snap Item Photo'}
        </span>
        <span className="text-xs font-medium text-slate-800">
          Streams straight into your open laptop form + runs Gemma 4
        </span>
        <input
          type="file"
          accept="image/*"
          capture="environment"
          disabled={sending}
          onChange={(e) => handleCaptureFiles(e, 'photo')}
          className="hidden"
        />
      </label>

      {/* Secondary Helpers: Library, Receipt, Barcode */}
      <div className="grid grid-cols-3 gap-2">
        <label className="flex flex-col items-center justify-center gap-1.5 p-3.5 rounded-2xl bg-slate-900 border border-slate-800 text-slate-200 text-xs font-medium cursor-pointer active:scale-95 transition">
          <ImageIcon className="w-5 h-5 text-amber-400" />
          <span>Photo Roll</span>
          <input
            type="file"
            accept="image/*"
            multiple
            disabled={sending}
            onChange={(e) => handleCaptureFiles(e, 'photo')}
            className="hidden"
          />
        </label>

        <label className="flex flex-col items-center justify-center gap-1.5 p-3.5 rounded-2xl bg-slate-900 border border-slate-800 text-slate-200 text-xs font-medium cursor-pointer active:scale-95 transition">
          <Receipt className="w-5 h-5 text-emerald-400" />
          <span>Snap Receipt</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            disabled={sending}
            onChange={(e) => handleCaptureFiles(e, 'invoice')}
            className="hidden"
          />
        </label>

        <button
          type="button"
          disabled={sending}
          onClick={() => setScannerOpen(true)}
          className="flex flex-col items-center justify-center gap-1.5 p-3.5 rounded-2xl bg-slate-900 border border-slate-800 text-slate-200 text-xs font-medium active:scale-95 transition"
        >
          <Barcode className="w-5 h-5 text-sky-400" />
          <span>Scan Barcode</span>
        </button>
      </div>

      {/* Sent Shots Log */}
      {sentList.length > 0 && (
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2.5">
          <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" />
            Sent to Laptop ({sentList.length})
          </div>
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {sentList.map((s) =>
              s.previewUrl ? (
                <div key={s.id} className="relative shrink-0">
                  <img
                    src={s.previewUrl}
                    alt={s.label}
                    className="w-16 h-16 rounded-xl object-cover border border-slate-700"
                  />
                  {s.kind === 'invoice' && (
                    <span className="absolute bottom-1 left-1 px-1 rounded bg-emerald-600 text-[9px] font-bold text-white">
                      Receipt
                    </span>
                  )}
                </div>
              ) : (
                <div
                  key={s.id}
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-sky-300 shrink-0"
                >
                  {s.label}
                </div>
              )
            )}
          </div>
        </div>
      )}

      <ScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        title="Scan Barcode to Laptop"
        onScan={(code) => {
          void handleBarcodeScanned(code);
        }}
      />
    </div>
  );
};
