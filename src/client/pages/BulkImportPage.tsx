import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpLeft,
  Check,
  CheckCircle2,
  FolderSearch,
  Images,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Smartphone,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  compressImageFile,
  isLikelyImageFile,
  type CompressedImagePayload,
} from '../lib/image';
import { flushOutboxAndSync, getLocationsOfflineSafe } from '../db/offline';
import { LocationPicker } from '../components/LocationPicker';
import { PhoneCameraPanel } from '../components/PhoneCameraPanel';
import type {
  AIAnalyzeResult,
  AttachmentRef,
  CompanionShot,
  ItemRecord,
  LocationRecord,
  LocationSuggestion,
} from '../../shared/types';

interface PreUploadedRef {
  filename: string;
  relativePath: string;
  name: string;
}

interface StagedSourcePhoto {
  id: string;
  file?: File;
  fileSize?: number;
  companion?: CompressedImagePayload;
  preUploaded?: PreUploadedRef;
  previewUrl: string;
  isObjectUrl?: boolean;
  previewStatus?: 'ok' | 'converting' | 'zero_bytes' | 'failed';
  previewNote?: string;
  originalName: string;
}

interface BulkEntry {
  uid: string;
  sources: StagedSourcePhoto[];
  state: 'queued' | 'analyzing' | 'saved' | 'approved' | 'error';
  errorMsg?: string;
  savedItem?: ItemRecord;
  originalAiTitle?: string;
  editTitle: string;
  editLocationId: string | null;
  approving?: boolean;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return '';
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function revokeEntryObjectUrls(sources: StagedSourcePhoto[]): void {
  for (const s of sources) {
    if (s.isObjectUrl && s.previewUrl.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(s.previewUrl);
      } catch {
        // ignore
      }
    }
  }
}

export const BulkImportPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const initialLocationId = searchParams.get('locationId');

  const [locations, setLocations] = useState<LocationRecord[]>([]);
  const [defaultLocationId, setDefaultLocationId] = useState<string | null>(
    initialLocationId
  );
  const [useAiSuggestedLoc, setUseAiSuggestedLoc] = useState(
    !initialLocationId
  );
  const [entries, setEntries] = useState<BulkEntry[]>([]);
  const [running, setRunning] = useState(false);
  const [phoneCamOpen, setPhoneCamOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [stageNotice, setStageNotice] = useState<string | null>(null);
  const [macFolderPath, setMacFolderPath] = useState('');
  const [folderLoading, setFolderLoading] = useState(false);
  const [showFolderInput, setShowFolderInput] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stopRequestedRef = useRef(false);
  const entriesRef = useRef<BulkEntry[]>(entries);
  entriesRef.current = entries;

  const defaultLocRef = useRef<string | null>(defaultLocationId);
  defaultLocRef.current = defaultLocationId;
  const useAiLocRef = useRef<boolean>(useAiSuggestedLoc);
  useAiLocRef.current = useAiSuggestedLoc;

  // Throttled background queue to convert any images that the browser's <img> couldn't preview natively
  // (e.g. Apple HEIC/HEIF even with .png/.jpg extension, 16-bit/CMYK PNG, TIFF, or Safari blob quirks)
  const previewConvertQueueRef = useRef<
    Array<{ entryUid: string; sourceId: string; file: File }>
  >([]);
  const activePreviewWorkersRef = useRef(0);
  const queuedPreviewIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    getLocationsOfflineSafe().then((res) => setLocations(res.locations));
    return () => {
      for (const e of entriesRef.current) {
        revokeEntryObjectUrls(e.sources);
      }
    };
  }, []);

  const pumpPreviewConversionWorkers = () => {
    while (
      activePreviewWorkersRef.current < 2 &&
      previewConvertQueueRef.current.length > 0
    ) {
      const job = previewConvertQueueRef.current.shift()!;
      activePreviewWorkersRef.current++;

      void (async () => {
        try {
          const fd = new FormData();
          fd.append('file', job.file);
          fd.append('prefix', 'itm');
          const up = await apiFetch<{
            filename: string;
            relativePath: string;
          }>('/api/attachments/upload', {
            method: 'POST',
            timeoutMs: 45000,
            body: fd,
          });

          const thumbUrl = `/api/attachments/thumb/${encodeURIComponent(
            up.filename
          )}`;
          setEntries((prev) =>
            prev.map((entry) => {
              if (entry.uid !== job.entryUid) return entry;
              return {
                ...entry,
                sources: entry.sources.map((src) => {
                  if (src.id !== job.sourceId) return src;
                  if (src.isObjectUrl && src.previewUrl.startsWith('blob:')) {
                    try {
                      URL.revokeObjectURL(src.previewUrl);
                    } catch {}
                  }
                  return {
                    ...src,
                    file: undefined,
                    preUploaded: {
                      filename: up.filename,
                      relativePath: up.relativePath,
                      name: src.originalName,
                    },
                    previewUrl: thumbUrl,
                    isObjectUrl: false,
                    previewStatus: 'ok',
                    previewNote: undefined,
                  };
                }),
              };
            })
          );
        } catch (err) {
          setEntries((prev) =>
            prev.map((entry) => {
              if (entry.uid !== job.entryUid) return entry;
              return {
                ...entry,
                sources: entry.sources.map((src) =>
                  src.id === job.sourceId
                    ? {
                        ...src,
                        previewStatus: 'failed',
                        previewNote: (err as Error).message,
                      }
                    : src
                ),
              };
            })
          );
        } finally {
          activePreviewWorkersRef.current--;
          pumpPreviewConversionWorkers();
        }
      })();
    }
  };

  const handlePreviewImgError = (entryUid: string, src: StagedSourcePhoto) => {
    if (!src.file) return;
    if (src.file.size === 0) {
      setEntries((prev) =>
        prev.map((e) =>
          e.uid === entryUid
            ? {
                ...e,
                sources: e.sources.map((s) =>
                  s.id === src.id
                    ? {
                        ...s,
                        previewStatus: 'zero_bytes',
                        previewNote:
                          '0 bytes — Online-Only cloud file (Dropbox/iCloud). Download in Finder or use "Load Mac Folder" above.',
                      }
                    : s
                ),
              }
            : e
        )
      );
      return;
    }

    if (queuedPreviewIdsRef.current.has(src.id)) return;
    queuedPreviewIdsRef.current.add(src.id);

    setEntries((prev) =>
      prev.map((e) =>
        e.uid === entryUid
          ? {
              ...e,
              sources: e.sources.map((s) =>
                s.id === src.id
                  ? {
                      ...s,
                      previewStatus: 'converting',
                      previewNote: 'Converting preview via macOS decoder...',
                    }
                  : s
              ),
            }
          : e
      )
    );

    previewConvertQueueRef.current.push({
      entryUid,
      sourceId: src.id,
      file: src.file,
    });
    pumpPreviewConversionWorkers();
  };

  const stageRawFiles = (fileList: File[]) => {
    if (fileList.length === 0) return;

    const added: BulkEntry[] = [];
    let skipped = 0;
    let zeroByteCount = 0;

    for (const file of fileList) {
      if (!isLikelyImageFile(file)) {
        skipped++;
        continue;
      }
      const isZero = file.size === 0;
      if (isZero) zeroByteCount++;

      const previewUrl = isZero ? '' : URL.createObjectURL(file);
      added.push({
        uid: 'blk_' + Math.random().toString(36).slice(2, 10),
        sources: [
          {
            id: 'src_' + Math.random().toString(36).slice(2, 9),
            file,
            fileSize: file.size,
            previewUrl,
            isObjectUrl: !isZero,
            previewStatus: isZero ? 'zero_bytes' : 'ok',
            previewNote: isZero
              ? '0 bytes — Online-Only cloud file (Dropbox/iCloud). Download in Finder or use "Load Mac Folder" above.'
              : undefined,
            originalName: file.name || 'photo.jpg',
          },
        ],
        state: isZero ? 'error' : 'queued',
        errorMsg: isZero
          ? 'File is 0 bytes (Online-Only in Dropbox/iCloud). Right-click in Finder -> Make Available Offline, or use "Load from Mac Folder Path" above.'
          : undefined,
        editTitle: '',
        editLocationId: defaultLocRef.current,
      });
    }

    if (added.length > 0) {
      setEntries((prev) => [...prev, ...added]);
      setStageNotice(
        `Added ${added.length} ${added.length === 1 ? 'photo' : 'photos'} to queue${
          zeroByteCount > 0
            ? ` ⚠️ (${zeroByteCount} are 0-byte Online-Only cloud files — use "Load from Mac Folder" below to auto-hydrate them!)`
            : ''
        }${skipped > 0 ? ` (${skipped} non-image skipped)` : ''}.`
      );
      if (zeroByteCount > 0) {
        setShowFolderInput(true);
      }
    } else if (skipped > 0) {
      setStageNotice(
        `Skipped ${skipped} file(s) — select JPG, PNG, WebP, or HEIC images.`
      );
    }
  };

  const handleImportFromMacFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!macFolderPath.trim()) return;
    setFolderLoading(true);
    setStageNotice('Reading & converting images directly from Mac folder...');
    try {
      const res = await apiFetch<{
        imported: Array<{
          filename: string;
          relativePath: string;
          originalName: string;
        }>;
        skipped: Array<{ file: string; reason: string }>;
      }>('/api/attachments/import-folder', {
        method: 'POST',
        timeoutMs: 180000,
        body: JSON.stringify({ folderPath: macFolderPath.trim() }),
      });

      const added: BulkEntry[] = res.imported.map((imp) => ({
        uid: 'blk_' + Math.random().toString(36).slice(2, 10),
        sources: [
          {
            id: 'src_' + Math.random().toString(36).slice(2, 9),
            preUploaded: {
              filename: imp.filename,
              relativePath: imp.relativePath,
              name: imp.originalName,
            },
            previewUrl: `/api/attachments/thumb/${encodeURIComponent(
              imp.filename
            )}`,
            isObjectUrl: false,
            previewStatus: 'ok',
            originalName: imp.originalName,
          },
        ],
        state: 'queued',
        editTitle: '',
        editLocationId: defaultLocRef.current,
      }));

      setEntries((prev) => [...prev, ...added]);
      setStageNotice(
        `Loaded ${added.length} photos with previews from Mac folder${
          res.skipped.length > 0 ? ` (${res.skipped.length} skipped)` : ''
        }.`
      );
    } catch (err) {
      setStageNotice(`Folder error: ${(err as Error).message}`);
    } finally {
      setFolderLoading(false);
    }
  };

  const handleSelectFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    stageRawFiles(files);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files || []);
    stageRawFiles(files);
  };

  const handleCompanionShot = (shot: CompanionShot) => {
    if (!shot.base64 || shot.kind === 'barcode') return;
    const mimeType = shot.mimeType || 'image/webp';
    const comp: CompressedImagePayload = {
      base64: shot.base64,
      mimeType,
      dataUrl: `data:${mimeType};base64,${shot.base64}`,
      originalName: shot.originalName || `iphone_${Date.now()}.webp`,
    };
    setEntries((prev) => [
      ...prev,
      {
        uid: 'blk_' + Math.random().toString(36).slice(2, 10),
        sources: [
          {
            id: shot.id,
            companion: comp,
            previewUrl: comp.dataUrl,
            isObjectUrl: false,
            previewStatus: 'ok',
            originalName: comp.originalName,
          },
        ],
        state: 'queued',
        editTitle: '',
        editLocationId: defaultLocRef.current,
      },
    ]);
  };

  const uploadSingleStagedSource = async (
    src: StagedSourcePhoto
  ): Promise<{ filename: string; relativePath: string; name: string }> => {
    if (src.preUploaded) {
      return src.preUploaded;
    }

    if (src.companion) {
      const up = await apiFetch<{ filename: string; relativePath: string }>(
        '/api/attachments/upload',
        {
          method: 'POST',
          body: JSON.stringify({
            base64: src.companion.base64,
            mimeType: src.companion.mimeType,
            originalName: src.companion.originalName,
            prefix: 'itm',
          }),
        }
      );
      return {
        filename: up.filename,
        relativePath: up.relativePath,
        name: src.companion.originalName,
      };
    }

    if (!src.file) {
      throw new Error('Missing photo file reference');
    }

    try {
      const comp = await compressImageFile(src.file);
      const up = await apiFetch<{ filename: string; relativePath: string }>(
        '/api/attachments/upload',
        {
          method: 'POST',
          body: JSON.stringify({
            base64: comp.base64,
            mimeType: comp.mimeType,
            originalName: comp.originalName,
            prefix: 'itm',
          }),
        }
      );
      return {
        filename: up.filename,
        relativePath: up.relativePath,
        name: comp.originalName,
      };
    } catch {
      const fd = new FormData();
      fd.append('file', src.file);
      fd.append('prefix', 'itm');
      const up = await apiFetch<{ filename: string; relativePath: string }>(
        '/api/attachments/upload',
        {
          method: 'POST',
          timeoutMs: 45000,
          body: fd,
        }
      );
      return {
        filename: up.filename,
        relativePath: up.relativePath,
        name: src.file.name || up.filename,
      };
    }
  };

  const handleMergeIntoPrevious = async (index: number) => {
    if (index <= 0) return;
    const prevEntry = entries[index - 1];
    const currEntry = entries[index];

    if (currEntry.savedItem && prevEntry.savedItem) {
      try {
        const res = await apiFetch<{ item: ItemRecord }>(
          '/api/items/bulk-action',
          {
            method: 'POST',
            body: JSON.stringify({
              action: 'merge_into',
              targetItemId: prevEntry.savedItem.id,
              sourceItemId: currEntry.savedItem.id,
            }),
          }
        );
        setEntries((list) =>
          list
            .map((e, i) =>
              i === index - 1
                ? {
                    ...e,
                    sources: [...e.sources, ...currEntry.sources],
                    savedItem: res.item,
                  }
                : e
            )
            .filter((_, i) => i !== index)
        );
        void flushOutboxAndSync();
      } catch (err) {
        alert((err as Error).message);
      }
      return;
    }

    if (currEntry.state === 'queued' && prevEntry.state === 'queued') {
      setEntries((list) =>
        list
          .map((e, i) =>
            i === index - 1
              ? { ...e, sources: [...e.sources, ...currEntry.sources] }
              : e
          )
          .filter((_, i) => i !== index)
      );
    }
  };

  const handleRemoveEntry = async (index: number) => {
    const target = entries[index];
    if (target.savedItem) {
      if (!confirm(`Delete imported draft "${target.editTitle}" from vault?`))
        return;
      await apiFetch(`/api/items/${encodeURIComponent(target.savedItem.id)}`, {
        method: 'DELETE',
      }).catch(() => {});
      void flushOutboxAndSync();
    }
    revokeEntryObjectUrls(target.sources);
    setEntries((prev) => prev.filter((_, i) => i !== index));
  };

  const handleClearCompleted = () => {
    setEntries((prev) => {
      const keep: BulkEntry[] = [];
      for (const e of prev) {
        if (e.state === 'saved' || e.state === 'approved') {
          revokeEntryObjectUrls(e.sources);
        } else {
          keep.push(e);
        }
      }
      return keep;
    });
    setStageNotice(null);
  };

  const startQueue = async (retryErrors = true) => {
    if (running) return;
    stopRequestedRef.current = false;
    setRunning(true);

    if (retryErrors) {
      setEntries((prev) =>
        prev.map((e) =>
          e.state === 'error' &&
          !e.sources.some((s) => s.previewStatus === 'zero_bytes')
            ? { ...e, state: 'queued', errorMsg: undefined }
            : e
        )
      );
      await new Promise((r) => setTimeout(r, 25));
    }

    while (!stopRequestedRef.current) {
      const nextEntry = entriesRef.current.find((e) => e.state === 'queued');
      if (!nextEntry) break;

      setEntries((prev) =>
        prev.map((e) =>
          e.uid === nextEntry.uid
            ? { ...e, state: 'analyzing', errorMsg: undefined }
            : e
        )
      );

      try {
        // Re-fetch latest entry sources from entriesRef in case background preview conversion finished!
        const liveEntry =
          entriesRef.current.find((e) => e.uid === nextEntry.uid) || nextEntry;

        const uploadedAtts: AttachmentRef[] = [];
        for (const src of liveEntry.sources) {
          const up = await uploadSingleStagedSource(src);
          uploadedAtts.push({
            type: 'photo',
            filename: up.filename,
            path: up.relativePath,
            name: up.name,
          });
        }

        const aiRes = await apiFetch<{
          result: AIAnalyzeResult;
          suggestions: LocationSuggestion[];
        }>('/api/ai/analyze-item', {
          method: 'POST',
          timeoutMs: 95000,
          body: JSON.stringify({
            attachmentFilenames: uploadedAtts.map((a) => a.filename),
          }),
        });

        const chosenLoc =
          defaultLocRef.current ||
          (useAiLocRef.current && aiRes.suggestions?.[0]?.location.id) ||
          null;

        const created = await apiFetch<{ item: ItemRecord }>('/api/items', {
          method: 'POST',
          body: JSON.stringify({
            name: aiRes.result.name,
            location_id: chosenLoc,
            notes: aiRes.result.description,
            noun_cloud: aiRes.result.noun_cloud,
            purchase_vendor: aiRes.result.purchase_vendor,
            purchase_price: aiRes.result.purchase_price,
            purchase_currency: aiRes.result.purchase_currency || 'EUR',
            purchase_date: aiRes.result.purchase_date,
            warranty_until: aiRes.result.warranty_until,
            quantity: aiRes.result.quantity || 1,
            unit: aiRes.result.unit || 'pcs',
            needs_review: true,
            attachments: uploadedAtts,
          }),
        });

        revokeEntryObjectUrls(liveEntry.sources);
        const serverThumbSources: StagedSourcePhoto[] = uploadedAtts.map(
          (att, idx) => ({
            id: `${nextEntry.uid}_saved_${idx}`,
            preUploaded: {
              filename: att.filename,
              relativePath: att.path,
              name: att.name,
            },
            previewUrl: `/api/attachments/thumb/${encodeURIComponent(
              att.filename
            )}`,
            isObjectUrl: false,
            previewStatus: 'ok',
            originalName: att.name,
          })
        );

        setEntries((prev) =>
          prev.map((e) =>
            e.uid === nextEntry.uid
              ? {
                  ...e,
                  sources: serverThumbSources,
                  state: 'saved',
                  savedItem: created.item,
                  originalAiTitle: created.item.name,
                  editTitle: created.item.name,
                  editLocationId: created.item.location_id,
                }
              : e
          )
        );
      } catch (err) {
        setEntries((prev) =>
          prev.map((e) =>
            e.uid === nextEntry.uid
              ? {
                  ...e,
                  state: 'error',
                  errorMsg: (err as Error).message,
                }
              : e
          )
        );
      }

      await new Promise((r) => setTimeout(r, 30));
    }

    setRunning(false);
    void flushOutboxAndSync();
  };

  const handleApproveOne = async (uid: string) => {
    const entry = entries.find((e) => e.uid === uid);
    if (!entry?.savedItem) return;

    setEntries((prev) =>
      prev.map((e) => (e.uid === uid ? { ...e, approving: true } : e))
    );

    try {
      const cleanTitle = entry.editTitle.trim() || entry.savedItem.name;
      const titleChanged =
        entry.originalAiTitle &&
        cleanTitle.toLowerCase() !== entry.originalAiTitle.toLowerCase();

      let updatedNounCloud = entry.savedItem.noun_cloud;
      if (titleChanged) {
        const rev = await apiFetch<{ noun_cloud: string[] }>(
          '/api/ai/revise-keywords',
          {
            method: 'POST',
            body: JSON.stringify({
              name: cleanTitle,
              notes: entry.savedItem.notes,
              save: false,
            }),
          }
        );
        updatedNounCloud = rev.noun_cloud;
      }

      const res = await apiFetch<{ item: ItemRecord }>(
        `/api/items/${encodeURIComponent(entry.savedItem.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            ...entry.savedItem,
            name: cleanTitle,
            location_id: entry.editLocationId,
            noun_cloud: updatedNounCloud,
            needs_review: false,
          }),
        }
      );

      setEntries((prev) =>
        prev.map((e) =>
          e.uid === uid
            ? {
                ...e,
                state: 'approved',
                approving: false,
                savedItem: res.item,
                originalAiTitle: res.item.name,
              }
            : e
        )
      );
      void flushOutboxAndSync();
    } catch (err) {
      alert((err as Error).message);
      setEntries((prev) =>
        prev.map((e) => (e.uid === uid ? { ...e, approving: false } : e))
      );
    }
  };

  const queuedCount = entries.filter(
    (e) =>
      e.state === 'queued' ||
      (e.state === 'error' &&
        !e.sources.some((s) => s.previewStatus === 'zero_bytes'))
  ).length;
  const doneCount = entries.filter(
    (e) => e.state === 'saved' || e.state === 'approved'
  ).length;

  return (
    <div className="space-y-4 pb-10">
      <div className="flex items-center justify-between">
        <Link
          to="/quick-add"
          className="inline-flex items-center gap-1.5 text-sm text-slate-300 hover:text-white"
        >
          <ArrowLeft className="w-4 h-4" />
          Single Quick Add
        </Link>
        <Link
          to="/?filter=needs_review"
          className="text-xs text-amber-400 hover:underline"
        >
          Open All Needs-Review Items →
        </Link>
      </div>

      <div>
        <h1 className="text-xl font-bold text-slate-100">
          Bulk Photo Import &amp; Review
        </h1>
        <p className="text-xs text-slate-400">
          Pick or drag-and-drop dozens of JPG, PNG, WebP, or HEIC photos, load a
          Mac folder directly, or shoot rapid-fire from iPhone.
        </p>
      </div>

      {/* Batch Target Location & Dropzone Controls */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragActive(false);
        }}
        onDrop={handleDrop}
        className={`p-4 rounded-2xl border space-y-3 transition ${
          dragActive
            ? 'bg-amber-950/30 border-amber-400 border-dashed'
            : 'bg-slate-900 border-slate-800'
        }`}
      >
        <div>
          <label className="block text-xs text-slate-400 mb-1">
            Default Storage Location for Batch (optional)
          </label>
          <LocationPicker
            locations={locations}
            value={defaultLocationId}
            onChange={(locId) => {
              setDefaultLocationId(locId);
              setEntries((prev) =>
                prev.map((e) =>
                  e.state === 'queued' ? { ...e, editLocationId: locId } : e
                )
              );
            }}
            onLocationCreated={(loc) => setLocations((prev) => [...prev, loc])}
          />
        </div>

        {!defaultLocationId && (
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={useAiSuggestedLoc}
              onChange={(e) => setUseAiSuggestedLoc(e.target.checked)}
              className="rounded accent-amber-500"
            />
            Auto-assign AI&rsquo;s top thematic storage suggestion when unassigned
          </label>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.jpg,.jpeg,.png,.webp,.heic,.heif,.gif,.bmp,.tiff,.avif"
          onChange={handleSelectFiles}
          className="sr-only"
        />

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              if (fileInputRef.current) {
                fileInputRef.current.value = '';
                fileInputRef.current.click();
              }
            }}
            className="flex items-center justify-center gap-2 py-3 px-4 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
          >
            <Images className="w-4 h-4" />
            Pick Photos / Drop
          </button>

          <button
            type="button"
            onClick={() => setShowFolderInput((v) => !v)}
            className={`flex items-center justify-center gap-2 py-3 px-4 rounded-2xl border font-semibold text-xs ${
              showFolderInput
                ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-sky-300'
            }`}
            title="Reads images directly from a Mac folder (auto-downloads Dropbox/iCloud online-only files & decodes HEIC via macOS!)"
          >
            <FolderSearch className="w-4 h-4" />
            Load Mac Folder
          </button>

          <button
            type="button"
            onClick={() => setPhoneCamOpen((v) => !v)}
            className={`flex items-center justify-center gap-2 py-3 px-4 rounded-2xl border font-semibold text-xs ${
              phoneCamOpen
                ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                : 'bg-slate-950 hover:bg-slate-800 border-slate-800 text-emerald-300'
            }`}
          >
            <Smartphone className="w-4 h-4" />
            Shoot from iPhone
          </button>
        </div>

        {showFolderInput && (
          <form
            onSubmit={(e) => void handleImportFromMacFolder(e)}
            className="flex gap-2 pt-1"
          >
            <input
              type="text"
              value={macFolderPath}
              onChange={(e) => setMacFolderPath(e.target.value)}
              placeholder="Mac folder path, e.g. ~/Desktop/my-photos or /Users/you/Pictures/..."
              className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100"
            />
            <button
              type="submit"
              disabled={folderLoading || !macFolderPath.trim()}
              className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 font-bold text-xs shrink-0"
            >
              {folderLoading ? 'Loading...' : 'Load All'}
            </button>
          </form>
        )}

        {stageNotice && (
          <div className="text-xs text-amber-300 pt-0.5">{stageNotice}</div>
        )}

        <PhoneCameraPanel
          open={phoneCamOpen}
          label="Bulk Photo Import Queue"
          onShotReceived={handleCompanionShot}
          onClose={() => setPhoneCamOpen(false)}
        />
      </div>

      {/* Queue Execution Bar */}
      {entries.length > 0 && (
        <div className="sticky top-2 z-20 p-3.5 rounded-2xl bg-slate-900/95 backdrop-blur-md border border-slate-700 shadow-lg flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-300">
            <strong>{doneCount}</strong> / <strong>{entries.length}</strong>{' '}
            analyzed &amp; saved to vault
            {queuedCount > 0 && (
              <span className="text-amber-300 ml-1.5">
                ({queuedCount} waiting)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {doneCount > 0 && !running && (
              <button
                type="button"
                onClick={handleClearCompleted}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Clear Finished ({doneCount})
              </button>
            )}

            {running ? (
              <button
                type="button"
                onClick={() => {
                  stopRequestedRef.current = true;
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 text-white font-semibold text-xs"
              >
                <Pause className="w-3.5 h-3.5" />
                Pause After Current
              </button>
            ) : (
              queuedCount > 0 && (
                <button
                  type="button"
                  onClick={() => void startQueue(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs"
                >
                  <Play className="w-3.5 h-3.5" />
                  Analyze {queuedCount} Queued{' '}
                  {queuedCount === 1 ? 'Item' : 'Items'}
                </button>
              )
            )}
          </div>
        </div>
      )}

      {/* Staged & Analyzed Cards */}
      <div className="space-y-2.5">
        {entries.map((entry, idx) => (
          <div
            key={entry.uid}
            className={`p-3.5 rounded-2xl border space-y-2.5 ${
              entry.state === 'approved'
                ? 'bg-emerald-950/20 border-emerald-800/50'
                : entry.state === 'error'
                  ? 'bg-rose-950/20 border-rose-800/60'
                  : 'bg-slate-900 border-slate-800'
            }`}
          >
            <div className="flex gap-3 items-start">
              <div className="flex gap-1.5 shrink-0">
                {entry.sources.map((src) =>
                  src.previewStatus === 'converting' ? (
                    <div
                      key={src.id}
                      className="w-16 h-16 rounded-xl bg-slate-800 border border-slate-700 flex flex-col items-center justify-center text-[9px] text-amber-300 gap-1"
                    >
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Preview</span>
                    </div>
                  ) : src.previewStatus === 'zero_bytes' || !src.previewUrl ? (
                    <div
                      key={src.id}
                      className="w-16 h-16 rounded-xl bg-rose-950/50 border border-rose-700/60 flex flex-col items-center justify-center text-[9px] text-rose-300 gap-0.5 p-1 text-center"
                    >
                      <AlertTriangle className="w-4 h-4" />
                      <span>0 Bytes</span>
                    </div>
                  ) : (
                    <img
                      key={src.id}
                      src={src.previewUrl}
                      alt={src.originalName}
                      onError={() => handlePreviewImgError(entry.uid, src)}
                      className="w-16 h-16 rounded-xl object-cover bg-slate-800 border border-slate-700"
                    />
                  )
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                {entry.state === 'queued' && (
                  <div className="text-xs text-slate-300 pt-1">
                    <div className="font-medium text-slate-200 truncate">
                      {entry.sources.map((s) => s.originalName).join(' + ')}
                      {entry.sources[0]?.fileSize !== undefined && (
                        <span className="text-slate-500 font-normal ml-1.5">
                          ({formatBytes(entry.sources[0].fileSize)})
                        </span>
                      )}
                    </div>
                    <div className="text-slate-400 mt-0.5">
                      {entry.sources[0]?.previewNote ||
                        `Queued (${entry.sources.length} ${
                          entry.sources.length === 1 ? 'photo' : 'photos'
                        }) — ready for AI analysis`}
                    </div>
                  </div>
                )}

                {entry.state === 'analyzing' && (
                  <div className="flex items-center gap-2 text-xs text-amber-300 pt-1">
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span>
                      Uploading &amp; analyzing{' '}
                      <strong>{entry.sources[0]?.originalName}</strong> with
                      Vision AI...
                    </span>
                  </div>
                )}

                {entry.state === 'error' && (
                  <div className="text-xs text-rose-300 space-y-1">
                    <div className="font-semibold">
                      {entry.sources[0]?.originalName}{' '}
                      {entry.sources[0]?.fileSize !== undefined &&
                        `(${formatBytes(entry.sources[0].fileSize)})`}
                    </div>
                    <div>{entry.errorMsg}</div>
                  </div>
                )}

                {(entry.state === 'saved' || entry.state === 'approved') &&
                  entry.savedItem && (
                    <div className="space-y-2">
                      <div className="flex flex-col lg:flex-row lg:items-center gap-2">
                        <input
                          type="text"
                          value={entry.editTitle}
                          onChange={(e) =>
                            setEntries((prev) =>
                              prev.map((x) =>
                                x.uid === entry.uid
                                  ? { ...x, editTitle: e.target.value }
                                  : x
                              )
                            )
                          }
                          className="w-full lg:flex-1 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-sm font-semibold text-slate-100"
                        />

                        <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
                          <select
                            value={entry.editLocationId || ''}
                            onChange={(e) =>
                              setEntries((prev) =>
                                prev.map((x) =>
                                  x.uid === entry.uid
                                    ? {
                                        ...x,
                                        editLocationId: e.target.value || null,
                                      }
                                    : x
                                )
                              )
                            }
                            className="flex-1 lg:w-64 min-w-[160px] px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200"
                          >
                            <option value="">— Unassigned —</option>
                            {locations.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.breadcrumb}
                              </option>
                            ))}
                          </select>

                          {entry.state === 'approved' ? (
                            <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-500/20 text-emerald-300 text-xs font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Approved
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={entry.approving}
                              onClick={() => void handleApproveOne(entry.uid)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs"
                            >
                              {entry.approving ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              {entry.originalAiTitle &&
                              entry.editTitle.trim().toLowerCase() !==
                                entry.originalAiTitle.toLowerCase()
                                ? 'Approve + Refresh Keywords'
                                : 'Approve'}
                            </button>
                          )}

                          <Link
                            to={`/items/${encodeURIComponent(entry.savedItem.id)}`}
                            className="text-xs text-amber-400 hover:underline px-1"
                          >
                            Details
                          </Link>
                        </div>
                      </div>

                      {entry.originalAiTitle &&
                        entry.editTitle.trim().toLowerCase() !==
                          entry.originalAiTitle.toLowerCase() &&
                        entry.state !== 'approved' && (
                          <div className="flex items-center gap-1 text-[11px] text-amber-300">
                            <Sparkles className="w-3 h-3" />
                            Title changed — approving will auto-regenerate EN/IT
                            keywords via fast text AI!
                          </div>
                        )}
                    </div>
                  )}
              </div>

              <div className="flex flex-col gap-1 shrink-0">
                {idx > 0 &&
                  ((entry.state === 'queued' &&
                    entries[idx - 1].state === 'queued') ||
                    (entry.savedItem && entries[idx - 1].savedItem)) && (
                    <button
                      type="button"
                      onClick={() => void handleMergeIntoPrevious(idx)}
                      title="Same object as previous photo? Merge into previous item"
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] inline-flex items-center gap-1"
                    >
                      <ArrowUpLeft className="w-3.5 h-3.5 text-amber-400" />
                    </button>
                  )}
                {entry.state !== 'analyzing' && (
                  <button
                    type="button"
                    onClick={() => void handleRemoveEntry(idx)}
                    className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-rose-950 text-slate-400 hover:text-rose-300"
                    title="Remove"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
