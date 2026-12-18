import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Barcode,
  Camera,
  Check,
  FileText,
  Image as ImageIcon,
  Loader2,
  Receipt,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch, OfflineNetworkError } from '../lib/api';
import {
  compressImageFile,
  fileToBase64Payload,
  type CompressedImagePayload,
} from '../lib/image';
import {
  flushOutboxAndSync,
  getLocationsOfflineSafe,
  queueCreateItemOffline,
} from '../db/offline';
import { LocationPicker } from '../components/LocationPicker';
import { ScannerModal } from '../components/ScannerModal';
import { PhoneCameraPanel } from '../components/PhoneCameraPanel';
import type {
  AIAnalyzeResult,
  AttachmentRef,
  AttachmentType,
  CompanionShot,
  ItemRecord,
  LocationRecord,
  LocationSuggestion,
  PublicAppSettings,
} from '../../shared/types';

interface StagedPhoto extends CompressedImagePayload {
  id: string;
}

interface StagedDoc {
  id: string;
  type: AttachmentType;
  base64: string;
  mimeType: string;
  originalName: string;
}

export const QuickAddPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const initialLocationId = searchParams.get('locationId');
  const initialTagCode = searchParams.get('tagCode');

  const [locations, setLocations] = useState<LocationRecord[]>([]);
  const [photos, setPhotos] = useState<StagedPhoto[]>([]);
  const [docs, setDocs] = useState<StagedDoc[]>([]);

  const [name, setName] = useState('');
  const [locationId, setLocationId] = useState<string | null>(initialLocationId);
  const [notes, setNotes] = useState('');
  const [nounCloud, setNounCloud] = useState<string[]>([]);
  const [newSynonym, setNewSynonym] = useState('');
  const [quantity, setQuantity] = useState<number>(1);
  const [unit, setUnit] = useState('pcs');
  const [minQuantity, setMinQuantity] = useState<string>('');
  const [vendor, setVendor] = useState('');
  const [price, setPrice] = useState<string>('');
  const [currency, setCurrency] = useState('EUR');
  const [purchaseDate, setPurchaseDate] = useState('');
  const [warrantyUntil, setWarrantyUntil] = useState('');
  const [tagCodes, setTagCodes] = useState<string[]>(
    initialTagCode ? [initialTagCode] : []
  );
  const [productBarcodes, setProductBarcodes] = useState<string[]>([]);

  const [suggestions, setSuggestions] = useState<LocationSuggestion[]>([]);
  const [activeAiLabel, setActiveAiLabel] = useState<string>('');
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [duplicateItem, setDuplicateItem] = useState<ItemRecord | null>(null);
  const [scannerMode, setScannerMode] = useState<'barcode' | 'sticker' | null>(
    null
  );
  const [phoneCamOpen, setPhoneCamOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getLocationsOfflineSafe().then((res) => setLocations(res.locations));
    apiFetch<PublicAppSettings>('/api/settings')
      .then((s) => {
        if (s.ai.visionProvider === 'gemini') {
          setActiveAiLabel(`Gemini • ${s.ai.geminiVisionModel}`);
        } else {
          const host = s.ai.openaiCompatBaseUrl
            .replace(/^https?:\/\//, '')
            .replace(/\/v1\/?$/, '');
          setActiveAiLabel(`${s.ai.openaiCompatVisionModel} @ ${host}`);
        }
      })
      .catch(() => {});
  }, []);

  const runAiExtraction = async (
    currentPhotos: StagedPhoto[],
    hintText?: string
  ) => {
    if (currentPhotos.length === 0 && !hintText) return;
    setAiAnalyzing(true);
    const t0 = Date.now();
    setAiMessage(
      `Sending photo to ${activeAiLabel || 'AI provider'}...`
    );
    try {
      const res = await apiFetch<{
        result: AIAnalyzeResult;
        suggestions: LocationSuggestion[];
        meta?: { model: string; endpoint: string; elapsedMs: number };
      }>('/api/ai/analyze-item', {
        method: 'POST',
        timeoutMs: 90000,
        body: JSON.stringify({
          images: currentPhotos.map((p) => ({
            mimeType: p.mimeType,
            base64: p.base64,
          })),
          hint: hintText || name || undefined,
        }),
      });

      const r = res.result;
      setName((prev) => prev || r.name);
      setNotes((prev) => prev || r.description);
      setNounCloud((prev) =>
        Array.from(new Set([...prev, ...(r.noun_cloud || [])]))
      );
      if (r.purchase_vendor && !vendor) setVendor(r.purchase_vendor);
      if (r.purchase_price !== null && price === '')
        setPrice(String(r.purchase_price));
      if (r.purchase_currency) setCurrency(r.purchase_currency);
      if (r.purchase_date && !purchaseDate) setPurchaseDate(r.purchase_date);
      if (r.warranty_until && !warrantyUntil)
        setWarrantyUntil(r.warranty_until);
      if (r.quantity && r.quantity > 1 && quantity === 1)
        setQuantity(r.quantity);
      if (r.unit && unit === 'pcs') setUnit(r.unit);

      setSuggestions(res.suggestions || []);
      if (!locationId && res.suggestions?.length > 0) {
        setLocationId(res.suggestions[0].location.id);
      }
      const secs = ((res.meta?.elapsedMs || Date.now() - t0) / 1000).toFixed(1);
      const via = res.meta
        ? `${res.meta.model} @ ${res.meta.endpoint.replace(/^https?:\/\//, '').replace(/\/v1\/?$/, '')}`
        : activeAiLabel || 'AI';
      setAiMessage(
        `✓ ${via} (${secs}s) — generated ${r.noun_cloud.length} EN/IT terms${
          res.suggestions?.length
            ? ` & suggested "${res.suggestions[0].location.breadcrumb}"`
            : ''
        }`
      );
    } catch (err) {
      if (err instanceof OfflineNetworkError) {
        setAiMessage(
          'Offline mode (Mac asleep) — fill title & save to queue in Outbox.'
        );
      } else {
        setAiMessage(`AI skipped: ${(err as Error).message}`);
      }
    } finally {
      setAiAnalyzing(false);
    }
  };

  const handlePhotoSelect = async (
    e: React.ChangeEvent<HTMLInputElement>,
    autoRunAi = true
  ) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    try {
      const compressedList: StagedPhoto[] = [];
      for (const f of files) {
        const comp = await compressImageFile(f);
        compressedList.push({
          ...comp,
          id: Math.random().toString(36).slice(2, 9),
        });
      }
      const nextPhotos = [...photos, ...compressedList];
      setPhotos(nextPhotos);

      if (autoRunAi && photos.length === 0) {
        void runAiExtraction(nextPhotos);
      }
    } catch (err) {
      alert((err as Error).message);
    } finally {
      e.target.value = '';
    }
  };

  const handleDocSelect = async (
    e: React.ChangeEvent<HTMLInputElement>,
    docType: AttachmentType
  ) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    try {
      const added: StagedDoc[] = [];
      for (const f of files) {
        if (f.type.startsWith('image/') && docType === 'invoice') {
          const comp = await compressImageFile(f);
          added.push({
            id: Math.random().toString(36).slice(2, 9),
            type: docType,
            base64: comp.base64,
            mimeType: comp.mimeType,
            originalName: comp.originalName,
          });
          // If it's a receipt photo, we can also let AI read price/vendor/date!
          if (!vendor && price === '') {
            void runAiExtraction(
              [
                ...photos,
                { ...comp, id: 'receipt-temp' },
              ],
              'Extract item & purchase receipt vendor, price, and date'
            );
          }
        } else {
          const b64 = await fileToBase64Payload(f);
          added.push({
            id: Math.random().toString(36).slice(2, 9),
            type: docType,
            ...b64,
          });
        }
      }
      setDocs((prev) => [...prev, ...added]);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      e.target.value = '';
    }
  };

  const handleBarcodeScanned = async (code: string) => {
    if (scannerMode === 'sticker') {
      setTagCodes((prev) => Array.from(new Set([...prev, code])));
      return;
    }

    setProductBarcodes((prev) => Array.from(new Set([...prev, code])));
    try {
      const res = await apiFetch<{
        code: string;
        existingItem: ItemRecord | null;
        external: {
          found: boolean;
          title?: string;
          description?: string;
          categories?: string[];
        };
      }>(`/api/ai/barcode/${encodeURIComponent(code)}`);

      if (res.existingItem) {
        setDuplicateItem(res.existingItem);
      }

      if (res.external?.found && res.external.title) {
        if (!name) setName(res.external.title);
        if (!notes && res.external.description)
          setNotes(res.external.description);
        if (res.external.categories?.length) {
          setNounCloud((prev) =>
            Array.from(new Set([...prev, ...(res.external.categories || [])]))
          );
        }
        setAiMessage(`Found product barcode: "${res.external.title}"`);
        // Fetch location suggestions for this product title
        const sugRes = await apiFetch<{ suggestions: LocationSuggestion[] }>(
          '/api/ai/suggest-location',
          {
            method: 'POST',
            body: JSON.stringify({
              name: res.external.title,
              noun_cloud: res.external.categories || [],
            }),
          }
        );
        setSuggestions(sugRes.suggestions || []);
      } else {
        setAiMessage(
          `Saved barcode ${code}. Snap a photo or tap "Auto-Fill with AI" to enrich.`
        );
      }
    } catch {
      setAiMessage(`Added barcode ${code}.`);
    }
  };

  const handleCompanionShot = (shot: CompanionShot) => {
    if (shot.kind === 'barcode' && shot.barcode) {
      void handleBarcodeScanned(shot.barcode);
      return;
    }
    if (!shot.base64) return;
    const mimeType = shot.mimeType || 'image/webp';
    const dataUrl = `data:${mimeType};base64,${shot.base64}`;
    const originalName = shot.originalName || `iphone_${Date.now()}.webp`;

    if (shot.kind === 'invoice') {
      setDocs((prev) => [
        ...prev,
        {
          id: shot.id,
          type: 'invoice',
          base64: shot.base64!,
          mimeType,
          originalName,
        },
      ]);
      if (!vendor && price === '') {
        void runAiExtraction(
          [
            ...photos,
            {
              id: shot.id,
              base64: shot.base64,
              mimeType,
              dataUrl,
              originalName,
            },
          ],
          'Extract item & purchase receipt vendor, price, and date'
        );
      }
      return;
    }

    const newPhoto: StagedPhoto = {
      id: shot.id,
      base64: shot.base64,
      mimeType,
      dataUrl,
      originalName,
    };
    setPhotos((prev) => {
      const next = [...prev, newPhoto];
      if (prev.length === 0) {
        void runAiExtraction(next);
      }
      return next;
    });
  };

  const handleSuggestFromTitle = async () => {
    if (!name.trim()) return;
    try {
      const res = await apiFetch<{ suggestions: LocationSuggestion[] }>(
        '/api/ai/suggest-location',
        {
          method: 'POST',
          body: JSON.stringify({
            name,
            noun_cloud: nounCloud,
            notes,
          }),
        }
      );
      setSuggestions(res.suggestions || []);
    } catch {
      // ignore offline
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalName = name.trim() || 'Untitled Item';
    setSaving(true);

    const itemBase: Partial<ItemRecord> = {
      name: finalName,
      location_id: locationId,
      status: 'available',
      quantity,
      unit: unit.trim() || 'pcs',
      min_quantity: minQuantity === '' ? null : Number(minQuantity),
      tag_codes: tagCodes,
      product_barcodes: productBarcodes,
      noun_cloud: nounCloud,
      purchase_vendor: vendor.trim() || null,
      purchase_price: price === '' ? null : Number(price),
      purchase_currency: currency.trim().toUpperCase() || 'EUR',
      purchase_date: purchaseDate || null,
      warranty_until: warrantyUntil || null,
      notes: notes.trim(),
    };

    try {
      const uploadedAttachments: AttachmentRef[] = [];

      for (const p of photos) {
        const up = await apiFetch<{
          filename: string;
          relativePath: string;
        }>('/api/attachments/upload', {
          method: 'POST',
          body: JSON.stringify({
            base64: p.base64,
            mimeType: p.mimeType,
            originalName: p.originalName,
            prefix: 'itm',
          }),
        });
        uploadedAttachments.push({
          type: 'photo',
          filename: up.filename,
          path: up.relativePath,
          name: p.originalName,
        });
      }

      for (const d of docs) {
        const up = await apiFetch<{
          filename: string;
          relativePath: string;
        }>('/api/attachments/upload', {
          method: 'POST',
          body: JSON.stringify({
            base64: d.base64,
            mimeType: d.mimeType,
            originalName: d.originalName,
            prefix: 'itm',
          }),
        });
        uploadedAttachments.push({
          type: d.type,
          filename: up.filename,
          path: up.relativePath,
          name: d.originalName,
        });
      }

      const created = await apiFetch<{ item: ItemRecord }>('/api/items', {
        method: 'POST',
        body: JSON.stringify({
          ...itemBase,
          attachments: uploadedAttachments,
        }),
      });

      void flushOutboxAndSync();
      navigate(`/items/${encodeURIComponent(created.item.id)}`);
    } catch (err) {
      if (err instanceof OfflineNetworkError) {
        const queued = await queueCreateItemOffline(itemBase, [
          ...photos.map((p) => ({
            type: 'photo' as const,
            base64: p.base64,
            mimeType: p.mimeType,
            originalName: p.originalName,
          })),
          ...docs.map((d) => ({
            type: d.type,
            base64: d.base64,
            mimeType: d.mimeType,
            originalName: d.originalName,
          })),
        ]);
        navigate(`/items/${encodeURIComponent(queued.id)}`);
        return;
      }
      alert((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pb-8">
      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-slate-100">Quick Add Item</h1>
          <p className="text-xs text-slate-400 truncate">
            {activeAiLabel ? (
              <>
                Vision AI:{' '}
                <span className="font-mono text-amber-300">{activeAiLabel}</span>
              </>
            ) : (
              'Snap a photo or scan EAN/ISBN — AI fills English & Italian search terms'
            )}
          </p>
        </div>
        <Link
          to={
            locationId
              ? `/bulk-import?locationId=${encodeURIComponent(locationId)}`
              : '/bulk-import'
          }
          className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-amber-500/40 text-xs font-semibold text-amber-300 shrink-0"
        >
          Bulk Import →
        </Link>
      </div>

      {/* Duplicate Barcode Alert */}
      {duplicateItem && (
        <div className="p-3 rounded-xl bg-amber-950/50 border border-amber-600/50 text-xs text-amber-200 flex items-center justify-between gap-2">
          <span>
            Already in inventory: <strong>{duplicateItem.name}</strong> ({duplicateItem.breadcrumb})
          </span>
          <Link
            to={`/items/${encodeURIComponent(duplicateItem.id)}`}
            className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-semibold shrink-0"
          >
            Open It
          </Link>
        </div>
      )}

      {/* AI Status Banner */}
      {(aiAnalyzing || aiMessage) && (
        <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-amber-300">
            {aiAnalyzing ? (
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            ) : (
              <Sparkles className="w-4 h-4 shrink-0" />
            )}
            <span>{aiMessage}</span>
          </div>
          {!aiAnalyzing && (photos.length > 0 || name.trim()) && (
            <button
              type="button"
              onClick={() => runAiExtraction(photos, name)}
              className="text-amber-400 underline shrink-0"
            >
              Re-run AI
            </button>
          )}
        </div>
      )}

      <div className="space-y-4 lg:space-y-0 lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start">
        {/* Left Column on Desktop: Camera / iPhone Companion & Staged Photos */}
        <div className="space-y-4 lg:col-span-5 min-w-0">
          {/* Primary Camera, iPhone Companion & Barcode Capture Buttons */}
          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold cursor-pointer active:scale-95 transition">
              <Camera className="w-6 h-6" />
              <span className="text-xs">Snap Photo</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => handlePhotoSelect(e, true)}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={() => setPhoneCamOpen((v) => !v)}
              className={`flex flex-col items-center justify-center gap-1.5 p-4 rounded-2xl border font-medium transition ${
                phoneCamOpen
                  ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                  : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-200'
              }`}
            >
              <Smartphone className="w-6 h-6 text-emerald-400" />
              <span className="text-xs">From iPhone</span>
            </button>

            <label className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 font-medium cursor-pointer">
              <ImageIcon className="w-6 h-6 text-amber-400" />
              <span className="text-xs">Pick Photos</span>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => handlePhotoSelect(e, true)}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={() => setScannerMode('barcode')}
              className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 font-medium"
            >
              <Barcode className="w-6 h-6 text-sky-400" />
              <span className="text-xs">Scan EAN/ISBN</span>
            </button>
          </div>

          <PhoneCameraPanel
            open={phoneCamOpen}
            label={name.trim() ? `Quick Add: ${name.trim()}` : 'Quick Add Item'}
            onShotReceived={handleCompanionShot}
            onClose={() => setPhoneCamOpen(false)}
          />

          {/* Staged Photo Thumbnails */}
          {photos.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5 pb-1">
              {photos.map((p) => (
                <div key={p.id} className="relative shrink-0">
                  <img
                    src={p.dataUrl}
                    alt="Preview"
                    className="w-20 h-20 md:w-24 md:h-24 rounded-xl object-cover border border-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setPhotos((prev) => prev.filter((x) => x.id !== p.id))
                    }
                    className="absolute -top-1.5 -right-1.5 p-1 rounded-full bg-rose-600 text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Column on Desktop: Item Details, Purchase Info, AI Cloud & Save */}
        <div className="space-y-4 lg:col-span-7 min-w-0">

      {/* Core Item Details */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3.5">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs text-slate-400">Item Name *</label>
            {!aiAnalyzing && (photos.length > 0 || name.trim()) && (
              <button
                type="button"
                onClick={() => runAiExtraction(photos, name)}
                className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:underline"
              >
                <Sparkles className="w-3 h-3" />
                Auto-Fill with AI
              </button>
            )}
          </div>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={handleSuggestFromTitle}
            placeholder="e.g. Phillips #2 Screwdriver"
            className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-base text-slate-100"
          />
        </div>

        <div>
          <label className="block text-xs text-slate-400 mb-1">
            Where is it stored? (Room / Closet / Box)
          </label>
          <LocationPicker
            locations={locations}
            value={locationId}
            onChange={setLocationId}
            suggestions={suggestions}
            onLocationCreated={(loc) => setLocations((prev) => [...prev, loc])}
          />
        </div>

        <div>
          <label className="block text-xs text-slate-400 mb-1">
            Description &amp; Notes (saved in Obsidian Markdown)
          </label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional description, specs, serial number..."
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100"
          />
        </div>

        {/* Quantity & Consumable Alert */}
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Quantity
            </label>
            <input
              type="number"
              step="any"
              min="0"
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
              className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Unit</label>
            <input
              type="text"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              placeholder="pcs"
              className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Low-Stock Alert ≤
            </label>
            <input
              type="number"
              step="any"
              value={minQuantity}
              onChange={(e) => setMinQuantity(e.target.value)}
              placeholder="Optional"
              className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
            />
          </div>
        </div>
      </div>

      {/* Manuals, Receipts & Purchase / Warranty Metadata */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-300">
            Manuals, Receipts &amp; Warranty (Optional)
          </span>
          <div className="flex gap-1.5">
            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 text-xs text-sky-300 cursor-pointer">
              <FileText className="w-3.5 h-3.5" />
              + Manual PDF
              <input
                type="file"
                accept="application/pdf,image/*"
                onChange={(e) => handleDocSelect(e, 'manual')}
                className="hidden"
              />
            </label>
            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 text-xs text-emerald-300 cursor-pointer">
              <Receipt className="w-3.5 h-3.5" />
              + Receipt
              <input
                type="file"
                accept="image/*,application/pdf"
                onChange={(e) => handleDocSelect(e, 'invoice')}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {docs.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {docs.map((d) => (
              <span
                key={d.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200"
              >
                {d.type === 'invoice' ? '🧾' : '📄'} {d.originalName}
                <button
                  type="button"
                  onClick={() =>
                    setDocs((prev) => prev.filter((x) => x.id !== d.id))
                  }
                  className="text-slate-500 hover:text-rose-400"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Vendor
            </label>
            <input
              type="text"
              value={vendor}
              onChange={(e) => setVendor(e.target.value)}
              placeholder="Store"
              className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Price ({currency})
            </label>
            <input
              type="number"
              step="0.01"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="0.00"
              className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Purchased
            </label>
            <input
              type="date"
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
              className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Warranty Until
            </label>
            <input
              type="date"
              value={warrantyUntil}
              onChange={(e) => setWarrantyUntil(e.target.value)}
              className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
            />
          </div>
        </div>
      </div>

      {/* Bilingual Noun Cloud & Optional Sticker Preview */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-300">
            Search Synonyms (EN + IT) &amp; Optional Stickers
          </span>
          <button
            type="button"
            onClick={() => setScannerMode('sticker')}
            className="text-xs text-amber-400 hover:underline"
          >
            + Link QR Sticker
          </button>
        </div>

        {(tagCodes.length > 0 || productBarcodes.length > 0) && (
          <div className="flex flex-wrap gap-1.5">
            {tagCodes.map((c) => (
              <span
                key={c}
                className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-700/50 font-mono text-xs text-amber-300"
              >
                Sticker: {c}
              </span>
            ))}
            {productBarcodes.map((b) => (
              <span
                key={b}
                className="px-2 py-0.5 rounded bg-sky-950/60 border border-sky-700/50 font-mono text-xs text-sky-300"
              >
                EAN: {b}
              </span>
            ))}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {nounCloud.map((t) => (
            <span
              key={t}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-950 border border-slate-800 text-xs text-slate-300"
            >
              {t}
              <button
                type="button"
                onClick={() =>
                  setNounCloud((prev) => prev.filter((x) => x !== t))
                }
                className="text-slate-500 hover:text-rose-400"
              >
                ×
              </button>
            </span>
          ))}
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={newSynonym}
            onChange={(e) => setNewSynonym(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const v = newSynonym.trim().toLowerCase();
                if (v) {
                  setNounCloud((prev) => Array.from(new Set([...prev, v])));
                  setNewSynonym('');
                }
              }
            }}
            placeholder="Add extra English or Italian keyword..."
            className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
          />
          <button
            type="button"
            onClick={() => {
              const v = newSynonym.trim().toLowerCase();
              if (v) {
                setNounCloud((prev) => Array.from(new Set([...prev, v])));
                setNewSynonym('');
              }
            }}
            className="px-3 py-2 rounded-xl bg-slate-800 text-xs text-slate-200"
          >
            Add
          </button>
        </div>
      </div>

      <button
        type="submit"
        disabled={saving || !name.trim()}
        className="w-full py-3.5 rounded-2xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-base flex items-center justify-center gap-2 shadow-lg"
      >
        <Check className="w-5 h-5" />
        {saving ? 'Saving to Vault...' : 'Save Item'}
      </button>
        </div>
      </div>

      <ScannerModal
        open={scannerMode !== null}
        onClose={() => setScannerMode(null)}
        title={
          scannerMode === 'sticker'
            ? 'Scan Item QR Sticker'
            : 'Scan Product EAN / UPC / ISBN Barcode'
        }
        onScan={(code) => {
          void handleBarcodeScanned(code);
        }}
      />
    </form>
  );
};
