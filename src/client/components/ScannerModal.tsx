import React, { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { Camera, Keyboard, Upload, X } from 'lucide-react';
import { normalizeScannedTag } from '../lib/api';

interface ScannerModalProps {
  open: boolean;
  title?: string;
  subtitle?: string;
  continuous?: boolean;
  onScan: (code: string) => void;
  onClose: () => void;
}

export const ScannerModal: React.FC<ScannerModalProps> = ({
  open,
  title = 'Scan QR or Barcode',
  subtitle = 'Point camera at a closet/box QR sticker or product EAN/ISBN barcode',
  continuous = false,
  onScan,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [lastScanned, setLastScanned] = useState<string | null>(null);
  const lastEmitRef = useRef<{ code: string; time: number }>({ code: '', time: 0 });

  useEffect(() => {
    if (!open) return;
    setCameraError(null);
    setLastScanned(null);

    let stopped = false;
    const reader = new BrowserMultiFormatReader();
    let controls: { stop: () => void } | null = null;

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Live camera requires HTTPS (e.g. Tailscale Serve https://*.ts.net) or localhost. Use photo scan or manual input below.'
        );
        return;
      }

      try {
        if (!videoRef.current) return;
        controls = await reader.decodeFromConstraints(
          {
            audio: false,
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          },
          videoRef.current,
          (result) => {
            if (stopped || !result) return;
            const clean = normalizeScannedTag(result.getText());
            if (!clean) return;

            const now = Date.now();
            if (
              lastEmitRef.current.code === clean &&
              now - lastEmitRef.current.time < 1800
            ) {
              return;
            }
            lastEmitRef.current = { code: clean, time: now };
            setLastScanned(clean);
            onScan(clean);
            if (!continuous) {
              controls?.stop();
              onClose();
            }
          }
        );
      } catch (err) {
        if (!stopped) {
          setCameraError(
            (err as Error).message ||
              'Could not access camera. Check camera permissions or use photo/manual scan.'
          );
        }
      }
    }

    void startCamera();

    return () => {
      stopped = true;
      try {
        controls?.stop();
      } catch {
        // ignore
      }
    };
  }, [open, continuous, onScan, onClose]);

  const handlePhotoDecode = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const reader = new BrowserMultiFormatReader();
      const res = await reader.decodeFromImageUrl(url);
      const clean = normalizeScannedTag(res.getText());
      if (clean) {
        setLastScanned(clean);
        onScan(clean);
        if (!continuous) onClose();
      }
    } catch {
      setCameraError('No QR code or barcode detected in that photo. Try closer or enter code manually.');
    } finally {
      URL.revokeObjectURL(url);
      e.target.value = '';
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = normalizeScannedTag(manualCode);
    if (!clean) return;
    setLastScanned(clean);
    onScan(clean);
    setManualCode('');
    if (!continuous) onClose();
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-3">
      <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
          <div>
            <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Camera className="w-4 h-4 text-amber-400" />
              {title}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="relative bg-black aspect-[4/3] flex items-center justify-center overflow-hidden">
          <video
            ref={videoRef}
            className="w-full h-full object-cover"
            playsInline
            muted
          />
          <div className="pointer-events-none absolute inset-6 border-2 border-amber-400/60 rounded-2xl shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
          {cameraError && (
            <div className="absolute inset-0 bg-slate-950/90 p-5 flex flex-col items-center justify-center text-center">
              <p className="text-xs text-amber-300 mb-3">{cameraError}</p>
              <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm cursor-pointer">
                <Upload className="w-4 h-4" />
                Snap / Pick Barcode Photo
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handlePhotoDecode}
                  className="hidden"
                />
              </label>
            </div>
          )}
        </div>

        {lastScanned && (
          <div className="px-4 py-2 bg-emerald-950/70 border-t border-emerald-800/50 text-xs text-emerald-300 flex items-center justify-between">
            <span>Scanned: <strong>{lastScanned}</strong></span>
            {continuous && <span className="text-emerald-400">Ready for next...</span>}
          </div>
        )}

        <div className="p-4 space-y-3 bg-slate-900">
          <form onSubmit={handleManualSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Keyboard className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Or type code (e.g. MS-0001 or EAN)"
                className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm"
            >
              Go
            </button>
          </form>

          {!cameraError && (
            <label className="flex items-center justify-center gap-2 py-2 text-xs text-slate-400 hover:text-slate-200 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              Scan from photo image instead
              <input
                type="file"
                accept="image/*"
                onChange={handlePhotoDecode}
                className="hidden"
              />
            </label>
          )}
        </div>
      </div>
    </div>
  );
};
