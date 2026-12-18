import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Camera,
  Check,
  Coins,
  Copy,
  Edit3,
  FileText,
  MapPin,
  Minus,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  RotateCcw,
  Save,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { compressImageFile, fileToBase64Payload } from '../lib/image';
import {
  flushOutboxAndSync,
  getCachedPublicUrl,
  getItemOfflineSafe,
  getLocationsOfflineSafe,
  quickPatchItemOfflineSafe,
} from '../db/offline';
import { StatusBadges } from '../components/StatusBadges';
import { LocationPicker } from '../components/LocationPicker';
import { LabelSheetPrint } from '../components/LabelSheetPrint';
import { ScannerModal } from '../components/ScannerModal';
import { LocationIcon } from '../components/LocationIcon';
import { PhoneCameraPanel } from '../components/PhoneCameraPanel';
import type {
  AIAnalyzeResult,
  AttachmentType,
  CompanionShot,
  ItemRecord,
  ItemStatus,
  LocationRecord,
  PriceEstimateResult,
} from '../../shared/types';

export const ItemDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [item, setItem] = useState<ItemRecord | null>(null);
  const [locations, setLocations] = useState<LocationRecord[]>([]);
  const [publicUrl, setPublicUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ItemRecord | null>(null);
  const [newSynonym, setNewSynonym] = useState('');
  const [newTagCode, setNewTagCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [reviseBusy, setReviseBusy] = useState(false);
  const [estimateBusy, setEstimateBusy] = useState(false);
  const [autoRefreshKeywordsOnRename, setAutoRefreshKeywordsOnRename] =
    useState(true);
  const [copiedNfc, setCopiedNfc] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [scanForTag, setScanForTag] = useState(false);
  const [phoneCamOpen, setPhoneCamOpen] = useState(false);

  // Quick Loan modal state
  const [loanModalOpen, setLoanModalOpen] = useState(false);
  const [loanTo, setLoanTo] = useState('');
  const [loanNote, setLoanNote] = useState('');

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    Promise.all([
      getItemOfflineSafe(id),
      getLocationsOfflineSafe(),
      getCachedPublicUrl(),
    ])
      .then(([itemRes, locRes, pubUrl]) => {
        setItem(itemRes.item);
        setDraft(itemRes.item);
        setLocations(locRes.locations);
        setPublicUrl(pubUrl);
      })
      .catch((err) => {
        console.error(err);
      })
      .finally(() => setLoading(false));
  }, [id]);

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-slate-400">
        Loading item...
      </div>
    );
  }

  if (!item || !draft) {
    return (
      <div className="py-16 text-center space-y-3">
        <p className="text-slate-300">Item not found.</p>
        <Link to="/" className="text-amber-400 text-sm underline">
          Back to Search
        </Link>
      </div>
    );
  }

  const baseOrigin = publicUrl || window.location.origin;
  const primaryCode = item.tag_codes[0] || item.id;
  const tagDeepLink = `${baseOrigin}/t/${encodeURIComponent(primaryCode)}`;

  const handleQuickQty = async (delta: number) => {
    const res = await quickPatchItemOfflineSafe(item.id, {
      quantityDelta: delta,
    });
    setItem(res.item);
    setDraft(res.item);
  };

  const handleMarkLent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loanTo.trim()) return;
    const res = await quickPatchItemOfflineSafe(item.id, {
      status: 'lent_out',
      loaned_to: loanTo.trim(),
      loaned_at: new Date().toISOString().slice(0, 10),
      loan_note: loanNote.trim() || null,
    });
    setItem(res.item);
    setDraft(res.item);
    setLoanModalOpen(false);
    setLoanTo('');
    setLoanNote('');
  };

  const handleMarkReturned = async () => {
    const res = await quickPatchItemOfflineSafe(item.id, {
      status: 'available',
      loaned_to: null,
      loaned_at: null,
      loan_note: null,
    });
    setItem(res.item);
    setDraft(res.item);
  };

  const handleSaveEdit = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      let payloadDraft = { ...draft };
      const titleChanged =
        draft.name.trim().toLowerCase() !== item.name.trim().toLowerCase();

      if (titleChanged && autoRefreshKeywordsOnRename) {
        try {
          const rev = await apiFetch<{ noun_cloud: string[] }>(
            '/api/ai/revise-keywords',
            {
              method: 'POST',
              timeoutMs: 60000,
              body: JSON.stringify({
                name: draft.name.trim(),
                notes: draft.notes,
                save: false,
              }),
            }
          );
          payloadDraft = {
            ...payloadDraft,
            noun_cloud: rev.noun_cloud,
            needs_review: false,
          };
        } catch (err) {
          console.warn('Keyword auto-refresh skipped:', err);
        }
      }

      const res = await apiFetch<{ item: ItemRecord }>(
        `/api/items/${encodeURIComponent(item.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify(payloadDraft),
        }
      );
      setItem(res.item);
      setDraft(res.item);
      setEditing(false);
      void flushOutboxAndSync();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleReviseKeywordsFromTitle = async () => {
    setReviseBusy(true);
    try {
      const targetName = (editing ? draft.name : item.name).trim();
      if (editing) {
        const res = await apiFetch<{ noun_cloud: string[] }>(
          '/api/ai/revise-keywords',
          {
            method: 'POST',
            timeoutMs: 60000,
            body: JSON.stringify({
              name: targetName,
              notes: draft.notes,
              save: false,
            }),
          }
        );
        setDraft({ ...draft, noun_cloud: res.noun_cloud });
      } else {
        const res = await apiFetch<{ item: ItemRecord }>(
          '/api/ai/revise-keywords',
          {
            method: 'POST',
            timeoutMs: 60000,
            body: JSON.stringify({ itemId: item.id }),
          }
        );
        setItem(res.item);
        setDraft(res.item);
        void flushOutboxAndSync();
      }
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setReviseBusy(false);
    }
  };

  const handleEstimateValue = async () => {
    setEstimateBusy(true);
    try {
      const res = await apiFetch<{
        item: ItemRecord;
        estimate: PriceEstimateResult;
      }>('/api/ai/estimate-value', {
        method: 'POST',
        timeoutMs: 60000,
        body: JSON.stringify({ itemId: item.id }),
      });
      setItem(res.item);
      setDraft(res.item);
      void flushOutboxAndSync();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setEstimateBusy(false);
    }
  };

  const handleUseEstimateAsPrice = async () => {
    if (item.estimated_price === null) return;
    const res = await quickPatchItemOfflineSafe(item.id, {
      // @ts-expect-error purchase_price supported on server quick patch
      purchase_price: item.estimated_price,
    });
    setItem(res.item);
    setDraft(res.item);
  };

  const handleApproveReview = async () => {
    const res = await quickPatchItemOfflineSafe(item.id, {
      needs_review: false,
    });
    setItem(res.item);
    setDraft(res.item);
  };

  const handleDelete = async () => {
    if (!confirm(`Delete "${item.name}" and its Markdown note?`)) return;
    try {
      await apiFetch(`/api/items/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      void flushOutboxAndSync();
      navigate('/');
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const handleCompanionShot = async (shot: CompanionShot) => {
    if (shot.kind === 'barcode' && shot.barcode) {
      const nextDraft = {
        ...draft,
        product_barcodes: Array.from(
          new Set([...draft.product_barcodes, shot.barcode])
        ),
      };
      setDraft(nextDraft);
      if (!editing) {
        const res = await apiFetch<{ item: ItemRecord }>(
          `/api/items/${encodeURIComponent(item.id)}`,
          { method: 'PUT', body: JSON.stringify(nextDraft) }
        );
        setItem(res.item);
        setDraft(res.item);
      }
      return;
    }
    if (!shot.base64) return;
    const attType: AttachmentType = shot.kind === 'invoice' ? 'invoice' : 'photo';
    const uploaded = await apiFetch<{
      filename: string;
      name: string;
      relativePath: string;
    }>('/api/attachments/upload', {
      method: 'POST',
      body: JSON.stringify({
        base64: shot.base64,
        mimeType: shot.mimeType || 'image/webp',
        originalName: shot.originalName || 'iphone.webp',
        prefix: 'itm',
      }),
    });

    const nextDraft = {
      ...draft,
      attachments: [
        ...draft.attachments,
        {
          type: attType,
          filename: uploaded.filename,
          path: uploaded.relativePath,
          name: shot.originalName || uploaded.filename,
        },
      ],
    };
    setDraft(nextDraft);
    if (!editing) {
      const res = await apiFetch<{ item: ItemRecord }>(
        `/api/items/${encodeURIComponent(item.id)}`,
        { method: 'PUT', body: JSON.stringify(nextDraft) }
      );
      setItem(res.item);
      setDraft(res.item);
    }
  };

  const handleUploadAttachment = async (
    e: React.ChangeEvent<HTMLInputElement>,
    attType: AttachmentType
  ) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    try {
      const added = [...draft.attachments];
      for (const file of files) {
        const payload =
          attType === 'photo' && file.type.startsWith('image/')
            ? await compressImageFile(file)
            : await fileToBase64Payload(file);

        const uploaded = await apiFetch<{
          filename: string;
          name: string;
          relativePath: string;
        }>('/api/attachments/upload', {
          method: 'POST',
          body: JSON.stringify({
            base64: payload.base64,
            mimeType: payload.mimeType,
            originalName: payload.originalName,
            prefix: 'itm',
          }),
        });

        added.push({
          type: attType,
          filename: uploaded.filename,
          path: uploaded.relativePath,
          name: file.name,
        });
      }

      const updatedDraft = { ...draft, attachments: added };
      setDraft(updatedDraft);
      if (!editing) {
        const res = await apiFetch<{ item: ItemRecord }>(
          `/api/items/${encodeURIComponent(item.id)}`,
          {
            method: 'PUT',
            body: JSON.stringify(updatedDraft),
          }
        );
        setItem(res.item);
        setDraft(res.item);
      }
    } catch (err) {
      alert((err as Error).message);
    } finally {
      e.target.value = '';
    }
  };

  const handleReanalyzeWithAI = async () => {
    const photoNames = draft.attachments
      .filter((a) => a.type === 'photo')
      .map((a) => a.filename);
    setAiBusy(true);
    try {
      const res = await apiFetch<{ result: AIAnalyzeResult }>(
        '/api/ai/analyze-item',
        {
          method: 'POST',
          timeoutMs: 90000,
          body: JSON.stringify({
            attachmentFilenames: photoNames,
            hint: draft.name,
          }),
        }
      );
      const mergedCloud = Array.from(
        new Set([...draft.noun_cloud, ...res.result.noun_cloud])
      );
      setDraft({
        ...draft,
        name: draft.name || res.result.name,
        notes: draft.notes || res.result.description,
        noun_cloud: mergedCloud,
        purchase_vendor: draft.purchase_vendor || res.result.purchase_vendor,
        purchase_price: draft.purchase_price ?? res.result.purchase_price,
        purchase_date: draft.purchase_date || res.result.purchase_date,
        warranty_until: draft.warranty_until || res.result.warranty_until,
      });
      setEditing(true);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setAiBusy(false);
    }
  };

  const photos = (editing ? draft : item).attachments.filter(
    (a) => a.type === 'photo'
  );
  const docs = (editing ? draft : item).attachments.filter(
    (a) => a.type !== 'photo'
  );
  const itemLocation = locations.find((l) => l.id === item.location_id);

  return (
    <div className="space-y-4 pb-8">
      {/* Top Bar */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 text-sm text-slate-300 hover:text-white py-1.5"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>

        <div className="flex items-center gap-2">
          {!editing ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setDraft(item);
                  setEditing(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit
              </button>
              <button
                type="button"
                onClick={handleDelete}
                className="p-2 rounded-xl bg-slate-900 hover:bg-rose-950/70 text-slate-400 hover:text-rose-300 border border-slate-800"
                title="Delete item"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setDraft(item);
                  setEditing(false);
                }}
                className="px-3 py-1.5 rounded-xl bg-slate-800 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleSaveEdit}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-semibold text-xs"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Needs Review Banner */}
      {item.needs_review && !editing && (
        <div className="p-3.5 rounded-2xl bg-amber-950/40 border border-amber-500/50 flex items-center justify-between gap-3">
          <div className="text-xs text-amber-200">
            <strong>Needs Review</strong> — verify the AI title &amp; storage
            location (editing the title will auto-refresh keywords!).
          </div>
          <button
            type="button"
            onClick={() => void handleApproveReview()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs shrink-0"
          >
            <Check className="w-3.5 h-3.5" />
            Approve
          </button>
        </div>
      )}

      <div className="space-y-4 lg:space-y-0 lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start">
        {/* Left Column on Desktop: Photos, Title/Location/Notes */}
        <div className="space-y-4 lg:col-span-7 min-w-0">
          {/* Photos Gallery */}
          {photos.length > 0 && (
            <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1">
              {photos.map((p) => (
                <div key={p.filename} className="relative shrink-0">
                  <a
                    href={`/api/attachments/file/${encodeURIComponent(p.filename)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <img
                      src={`/api/attachments/file/${encodeURIComponent(p.filename)}`}
                      alt={item.name}
                      className="h-52 md:h-72 w-auto max-w-[82vw] md:max-w-md rounded-2xl object-cover bg-slate-900 border border-slate-800"
                    />
                  </a>
                  {editing && (
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          attachments: draft.attachments.filter(
                            (a) => a.filename !== p.filename
                          ),
                        })
                      }
                      className="absolute top-2 right-2 p-1.5 rounded-full bg-black/75 text-rose-300"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

      {/* Main Title & Location Card */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        {editing ? (
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Item Name
              </label>
              <input
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-base text-slate-100"
              />
              {draft.name.trim().toLowerCase() !==
                item.name.trim().toLowerCase() && (
                <label className="flex items-center gap-2 mt-2 text-xs text-amber-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoRefreshKeywordsOnRename}
                    onChange={(e) =>
                      setAutoRefreshKeywordsOnRename(e.target.checked)
                    }
                    className="rounded accent-amber-500"
                  />
                  Auto-refresh EN/IT keywords from new title (fast text-only AI)
                </label>
              )}
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Storage Location (Room / Closet / Box)
              </label>
              <LocationPicker
                locations={locations}
                value={draft.location_id}
                onChange={(locId) => setDraft({ ...draft, location_id: locId })}
                onLocationCreated={(newLoc) =>
                  setLocations((prev) => [...prev, newLoc])
                }
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Description &amp; Obsidian Markdown Notes
              </label>
              <textarea
                rows={4}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                placeholder="Specs, usage notes, serial numbers (synced bidirectionally with the .md file)..."
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100"
              />
            </div>
          </div>
        ) : (
          <>
            <h1 className="text-xl font-bold text-slate-100 leading-snug">
              {item.name}
            </h1>

            <StatusBadges item={item} />

            {/* Location Card with Reference Closet Photo */}
            <div className="p-3 rounded-xl bg-slate-950/90 border border-slate-800/90 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {itemLocation?.photos?.[0] ? (
                  <img
                    src={`/api/attachments/thumb/${encodeURIComponent(
                      itemLocation.photos[0]
                    )}`}
                    alt={item.breadcrumb}
                    className="w-11 h-11 rounded-lg object-cover shrink-0"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-lg bg-amber-500/15 flex items-center justify-center shrink-0">
                    {itemLocation?.icon ? (
                      <LocationIcon
                        icon={itemLocation.icon}
                        className="w-5 h-5 text-amber-400"
                      />
                    ) : (
                      <MapPin className="w-5 h-5 text-amber-400" />
                    )}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-[11px] uppercase tracking-wider text-slate-400">
                    Stored In
                  </div>
                  {item.location_id ? (
                    <Link
                      to={`/locations?id=${encodeURIComponent(item.location_id)}`}
                      className="text-sm font-semibold text-amber-400 hover:underline block whitespace-normal break-words leading-snug"
                    >
                      {item.breadcrumb}
                    </Link>
                  ) : (
                    <span className="text-sm text-slate-400">Unassigned</span>
                  )}
                  {itemLocation?.description && (
                    <div className="text-xs text-slate-400 truncate">
                      {itemLocation.description}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {item.notes && (
              <div className="text-sm text-slate-300 whitespace-pre-wrap leading-relaxed pt-1">
                {item.notes}
              </div>
            )}
          </>
        )}
      </div>
      </div>

      {/* Right Column on Desktop: Status/Units, Attachments/Value, QR/Barcodes, AI Cloud */}
      <div className="space-y-4 lg:col-span-5 min-w-0">
      {/* Units, Status & Loan Controls */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400">Units &amp; Status</div>
            <div className="text-base font-semibold text-slate-100">
              {item.quantity} {item.unit}
              {item.min_quantity !== null && (
                <span className="text-xs text-slate-400 font-normal ml-2">
                  (Low-stock alert ≤ {item.min_quantity})
                </span>
              )}
            </div>
          </div>

          {!editing && item.min_quantity !== null && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleQuickQty(-1)}
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200"
                title="Decrease consumable count"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleQuickQty(1)}
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200"
                title="Increase consumable count"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {editing && (
          <div className="grid grid-cols-3 gap-2 pt-1">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Qty</label>
              <input
                type="number"
                step="any"
                value={draft.quantity}
                onChange={(e) =>
                  setDraft({ ...draft, quantity: Number(e.target.value) })
                }
                className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Unit</label>
              <input
                type="text"
                value={draft.unit}
                onChange={(e) => setDraft({ ...draft, unit: e.target.value })}
                placeholder="pcs, rolls, m"
                className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                Min Alert
              </label>
              <input
                type="number"
                step="any"
                value={draft.min_quantity ?? ''}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    min_quantity:
                      e.target.value === '' ? null : Number(e.target.value),
                  })
                }
                placeholder="Optional"
                className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              />
            </div>
          </div>
        )}

        <div className="border-t border-slate-800 pt-3 flex flex-wrap items-center justify-between gap-2">
          {editing ? (
            <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Status
                </label>
                <select
                  value={draft.status}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      status: e.target.value as ItemStatus,
                    })
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
                >
                  <option value="available">Available (In Place)</option>
                  <option value="in_use">In Use</option>
                  <option value="lent_out">Lent Out</option>
                  <option value="in_repair">In Repair</option>
                  <option value="missing">Missing</option>
                  <option value="disposed">Disposed</option>
                </select>
              </div>
              {draft.status === 'lent_out' && (
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Lent To
                  </label>
                  <input
                    type="text"
                    value={draft.loaned_to || ''}
                    onChange={(e) =>
                      setDraft({ ...draft, loaned_to: e.target.value })
                    }
                    placeholder="Person's name"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
                  />
                </div>
              )}
            </div>
          ) : item.status === 'lent_out' ? (
            <div className="w-full flex items-center justify-between gap-2 bg-purple-950/40 border border-purple-800/50 rounded-xl p-3">
              <div className="text-xs text-purple-200">
                <div>
                  Lent to <strong>{item.loaned_to || 'someone'}</strong>
                  {item.loaned_at ? ` on ${item.loaned_at}` : ''}
                </div>
                {item.loan_note && (
                  <div className="text-purple-300/80 mt-0.5">{item.loan_note}</div>
                )}
              </div>
              <button
                type="button"
                onClick={handleMarkReturned}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-500 text-slate-950 font-semibold text-xs shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Returned
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setLoanModalOpen(true)}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 font-medium"
            >
              Lend to someone...
            </button>
          )}
        </div>
      </div>

      {/* Manuals, Invoices & Extra Photos */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-200">
            Attachments, Manuals &amp; Invoices
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPhoneCamOpen((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs cursor-pointer ${
                phoneCamOpen
                  ? 'bg-emerald-500/20 border border-emerald-400 text-emerald-200'
                  : 'bg-slate-800 hover:bg-slate-700 text-emerald-300'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              + iPhone
            </button>
            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer">
              <Camera className="w-3.5 h-3.5 text-amber-400" />
              + Photo
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => handleUploadAttachment(e, 'photo')}
                className="hidden"
              />
            </label>
            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer">
              <FileText className="w-3.5 h-3.5 text-sky-400" />
              + Manual
              <input
                type="file"
                accept="application/pdf,image/*"
                onChange={(e) => handleUploadAttachment(e, 'manual')}
                className="hidden"
              />
            </label>
            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer">
              <Receipt className="w-3.5 h-3.5 text-emerald-400" />
              + Invoice
              <input
                type="file"
                accept="application/pdf,image/*"
                onChange={(e) => handleUploadAttachment(e, 'invoice')}
                className="hidden"
              />
            </label>
          </div>
        </div>

        <PhoneCameraPanel
          open={phoneCamOpen}
          label={`Item: ${item.name}`}
          onShotReceived={(shot) => {
            void handleCompanionShot(shot);
          }}
          onClose={() => setPhoneCamOpen(false)}
        />

        {docs.length === 0 ? (
          <p className="text-xs text-slate-500">
            No PDF manuals or purchase receipts attached yet.
          </p>
        ) : (
          <div className="space-y-1.5">
            {docs.map((doc) => (
              <div
                key={doc.filename}
                className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950 border border-slate-800"
              >
                <a
                  href={`/api/attachments/file/${encodeURIComponent(
                    doc.filename
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-2.5 min-w-0 flex-1 hover:underline"
                >
                  {doc.type === 'invoice' ? (
                    <Receipt className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <FileText className="w-4 h-4 text-sky-400 shrink-0" />
                  )}
                  <span className="text-xs text-slate-200 truncate">
                    {doc.name}
                  </span>
                  <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                    {doc.type}
                  </span>
                </a>
                {editing && (
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        attachments: draft.attachments.filter(
                          (a) => a.filename !== doc.filename
                        ),
                      })
                    }
                    className="p-1 text-rose-400"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Purchase, Estimated Value & Warranty Metadata */}
        <div className="border-t border-slate-800 pt-3 space-y-3">
          {editing ? (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Vendor / Store
                </label>
                <input
                  type="text"
                  value={draft.purchase_vendor || ''}
                  onChange={(e) =>
                    setDraft({ ...draft, purchase_vendor: e.target.value })
                  }
                  placeholder="Amazon, IKEA..."
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Receipt Price ({draft.purchase_currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={draft.purchase_price ?? ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      purchase_price:
                        e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                  placeholder="0.00"
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Est. Value ({draft.purchase_currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={draft.estimated_price ?? ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      estimated_price:
                        e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                  placeholder="Optional"
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Purchase Date
                </label>
                <input
                  type="date"
                  value={draft.purchase_date || ''}
                  onChange={(e) =>
                    setDraft({ ...draft, purchase_date: e.target.value || null })
                  }
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Warranty Until
                </label>
                <input
                  type="date"
                  value={draft.warranty_until || ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      warranty_until: e.target.value || null,
                    })
                  }
                  className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
                />
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div>
                  <span className="text-slate-500 block">Vendor</span>
                  <span className="text-slate-200">
                    {item.purchase_vendor || '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Receipt Price</span>
                  <span className="text-slate-200">
                    {item.purchase_price !== null
                      ? `${item.purchase_price.toFixed(2)} ${item.purchase_currency}`
                      : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Estimated Value</span>
                  <span className="text-teal-300 font-medium">
                    {item.estimated_price !== null
                      ? `~${item.estimated_price.toFixed(2)} ${item.purchase_currency}`
                      : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Purchased</span>
                  <span className="text-slate-200">
                    {item.purchase_date || '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Warranty Until</span>
                  <span className="text-slate-200">
                    {item.warranty_until || '—'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="text-[11px] text-slate-400">
                  {item.price_source && <span>Est. basis: {item.price_source}</span>}
                </div>
                <div className="flex items-center gap-2">
                  {item.purchase_price === null &&
                    item.estimated_price !== null && (
                      <button
                        type="button"
                        onClick={() => void handleUseEstimateAsPrice()}
                        className="text-[11px] text-teal-300 hover:underline"
                      >
                        Copy to Receipt Price
                      </button>
                    )}
                  <button
                    type="button"
                    disabled={estimateBusy}
                    onClick={() => void handleEstimateValue()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-teal-300"
                  >
                    <Coins className="w-3.5 h-3.5" />
                    {estimateBusy ? 'Estimating...' : 'Estimate Cost'}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Optional Physical QR / NFC / Barcode Tags */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-200">
              Optional QR, NFC &amp; Product Barcodes
            </h2>
            <p className="text-[11px] text-slate-400">
              Link a physical sticker or commercial EAN/ISBN barcode to this item
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(tagDeepLink);
                setCopiedNfc(true);
                setTimeout(() => setCopiedNfc(false), 2000);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
              title="Copy URL to write onto an NTAG213/215 NFC sticker"
            >
              {copiedNfc ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedNfc ? 'Copied URL' : 'NFC URL'}
            </button>
            <button
              type="button"
              onClick={() => setPrintOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
            >
              <Printer className="w-3.5 h-3.5 text-amber-400" />
              QR Label
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(editing ? draft : item).tag_codes.map((code) => (
            <span
              key={code}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 font-mono text-xs text-amber-300"
            >
              <QrCode className="w-3 h-3" />
              {code}
              {editing && (
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      tag_codes: draft.tag_codes.filter((c) => c !== code),
                    })
                  }
                  className="ml-1 text-slate-500 hover:text-rose-400"
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {(editing ? draft : item).product_barcodes.map((ean) => (
            <span
              key={ean}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 font-mono text-xs text-sky-300"
            >
              EAN: {ean}
              {editing && (
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      product_barcodes: draft.product_barcodes.filter(
                        (c) => c !== ean
                      ),
                    })
                  }
                  className="ml-1 text-slate-500 hover:text-rose-400"
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {item.tag_codes.length === 0 &&
            item.product_barcodes.length === 0 &&
            !editing && (
              <span className="text-xs text-slate-500">
                No physical sticker attached (uses ID {item.id} if printed).
              </span>
            )}
        </div>

        {editing && (
          <div className="flex gap-2">
            <input
              type="text"
              value={newTagCode}
              onChange={(e) => setNewTagCode(e.target.value)}
              placeholder="Add sticker code (e.g. MS-0012) or EAN..."
              className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
            />
            <button
              type="button"
              onClick={() => setScanForTag(true)}
              className="px-3 py-2 rounded-xl bg-slate-800 text-amber-400 text-xs inline-flex items-center gap-1"
            >
              <QrCode className="w-3.5 h-3.5" />
              Scan
            </button>
            <button
              type="button"
              onClick={() => {
                const c = newTagCode.trim();
                if (!c) return;
                setDraft({
                  ...draft,
                  tag_codes: Array.from(new Set([...draft.tag_codes, c])),
                });
                setNewTagCode('');
              }}
              className="px-3 py-2 rounded-xl bg-amber-500 text-slate-950 font-semibold text-xs"
            >
              Add
            </button>
          </div>
        )}
      </div>

      {/* Bilingual AI Noun Cloud (EN + IT Search Synonyms) */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-200">
              AI Search Cloud (English + Italian)
            </h2>
            <p className="text-[11px] text-slate-400">
              Colloquial &amp; functional synonyms that make vague searches find this item
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={reviseBusy}
              onClick={() => void handleReviseKeywordsFromTitle()}
              title="Regenerate EN/IT keywords purely from the item's Title & Notes (no photo needed — fixes misclassified keywords!)"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-amber-200"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${reviseBusy ? 'animate-spin' : ''}`}
              />
              {reviseBusy ? 'Refreshing...' : 'Refresh from Title'}
            </button>
            <button
              type="button"
              disabled={aiBusy}
              onClick={handleReanalyzeWithAI}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs text-amber-300"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {aiBusy ? 'Analyzing...' : 'Vision AI'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(editing ? draft : item).noun_cloud.map((term) => (
            <span
              key={term}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-950 border border-slate-800 text-xs text-slate-300"
            >
              {term}
              {editing && (
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      noun_cloud: draft.noun_cloud.filter((t) => t !== term),
                    })
                  }
                  className="text-slate-500 hover:text-rose-400 ml-0.5"
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {(editing ? draft : item).noun_cloud.length === 0 && (
            <span className="text-xs text-slate-500">
              No synonyms yet — tap &ldquo;Enrich with AI&rdquo; or add terms manually.
            </span>
          )}
        </div>

        {editing && (
          <div className="flex gap-2">
            <input
              type="text"
              value={newSynonym}
              onChange={(e) => setNewSynonym(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const val = newSynonym.trim().toLowerCase();
                  if (val) {
                    setDraft({
                      ...draft,
                      noun_cloud: Array.from(
                        new Set([...draft.noun_cloud, val])
                      ),
                    });
                    setNewSynonym('');
                  }
                }
              }}
              placeholder="Add synonym (EN or IT)..."
              className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
            />
              <button
                type="button"
                onClick={() => {
                  const val = newSynonym.trim().toLowerCase();
                  if (!val) return;
                  setDraft({
                    ...draft,
                    noun_cloud: Array.from(new Set([...draft.noun_cloud, val])),
                  });
                  setNewSynonym('');
                }}
                className="px-3 py-2 rounded-xl bg-slate-800 text-slate-200 text-xs"
              >
                Add
              </button>
            </div>
          )}
        </div>
      </div>
      </div>

      {/* Quick Lend Modal */}
      {loanModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleMarkLent}
            className="w-full max-w-sm p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-3"
          >
            <h3 className="text-base font-semibold text-slate-100">
              Lend &ldquo;{item.name}&rdquo;
            </h3>
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Who borrowed it?
              </label>
              <input
                type="text"
                required
                autoFocus
                value={loanTo}
                onChange={(e) => setLoanTo(e.target.value)}
                placeholder="e.g. Marco"
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Optional Note / Expected Return
              </label>
              <input
                type="text"
                value={loanNote}
                onChange={(e) => setLoanNote(e.target.value)}
                placeholder="e.g. For weekend move"
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setLoanModalOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-semibold text-xs"
              >
                Mark Lent Out
              </button>
            </div>
          </form>
        </div>
      )}

      <LabelSheetPrint
        open={printOpen}
        onClose={() => setPrintOpen(false)}
        labels={[
          {
            code: primaryCode,
            title: item.name,
            subtitle: item.breadcrumb,
            url: tagDeepLink,
          },
        ]}
      />

      <ScannerModal
        open={scanForTag}
        onClose={() => setScanForTag(false)}
        title="Scan Sticker or Product Barcode"
        onScan={(code) => {
          setDraft({
            ...draft,
            tag_codes: Array.from(new Set([...draft.tag_codes, code])),
          });
        }}
      />
    </div>
  );
};
