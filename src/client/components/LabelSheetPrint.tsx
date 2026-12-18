import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer, X } from 'lucide-react';

export interface PrintableLabel {
  code: string;
  title?: string;
  subtitle?: string;
  url: string;
}

interface LabelSheetPrintProps {
  open: boolean;
  labels: PrintableLabel[];
  onClose: () => void;
}

export const LabelSheetPrint: React.FC<LabelSheetPrintProps> = ({
  open,
  labels,
  onClose,
}) => {
  const [qrMap, setQrMap] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open || labels.length === 0) return;
    let cancelled = false;

    async function renderAll() {
      const next: Record<string, string> = {};
      for (const lbl of labels) {
        try {
          next[lbl.code] = await QRCode.toDataURL(lbl.url, {
            margin: 1,
            width: 240,
            errorCorrectionLevel: 'M',
          });
        } catch {
          // ignore
        }
      }
      if (!cancelled) setQrMap(next);
    }

    void renderAll();
    return () => {
      cancelled = true;
    };
  }, [open, labels]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/95 overflow-y-auto p-4 print:static print:bg-white print:p-0">
      <div className="max-w-4xl mx-auto">
        <div className="no-print flex items-center justify-between mb-4 p-4 rounded-2xl bg-slate-900 border border-slate-800">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              Printable QR Sticker Sheet ({labels.length} labels)
            </h2>
            <p className="text-xs text-slate-400">
              Scanning any QR with your phone camera opens that closet, box, or item directly in My Stuff.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm"
            >
              <Printer className="w-4 h-4" />
              Print / Save PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2.5 rounded-xl bg-slate-800 text-slate-300 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="bg-white text-black p-4 sm:p-6 rounded-2xl print:rounded-none print:p-2">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 print:grid-cols-3 print:gap-2.5">
            {labels.map((lbl) => (
              <div
                key={lbl.code}
                className="flex items-center gap-3 p-2.5 border border-dashed border-gray-400 rounded-xl break-inside-avoid"
              >
                {qrMap[lbl.code] ? (
                  <img
                    src={qrMap[lbl.code]}
                    alt={lbl.code}
                    className="w-20 h-20 shrink-0"
                  />
                ) : (
                  <div className="w-20 h-20 bg-gray-100 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-xs font-bold tracking-tight text-black">
                    {lbl.code}
                  </div>
                  {lbl.title ? (
                    <div className="text-xs font-semibold text-gray-900 leading-snug line-clamp-2 mt-0.5">
                      {lbl.title}
                    </div>
                  ) : (
                    <div className="text-[11px] text-gray-500 italic mt-0.5">
                      Stick &amp; scan to assign
                    </div>
                  )}
                  {lbl.subtitle && (
                    <div className="text-[10px] text-gray-600 truncate mt-0.5">
                      {lbl.subtitle}
                    </div>
                  )}
                  <div className="text-[9px] text-gray-400 font-mono mt-1">
                    My Stuff
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
