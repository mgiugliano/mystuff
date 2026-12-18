import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  Edit3,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Images,
  Layers,
  MapPin,
  Package,
  Plus,
  Printer,
  QrCode,
  Search,
  Smartphone,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { compressImageFile } from '../lib/image';
import {
  flushOutboxAndSync,
  getCachedPublicUrl,
  getLocationDetailOfflineSafe,
  getLocationsOfflineSafe,
  searchInventoryOfflineSafe,
} from '../db/offline';
import { ScannerModal } from '../components/ScannerModal';
import { LabelSheetPrint } from '../components/LabelSheetPrint';
import { StatusBadges } from '../components/StatusBadges';
import {
  guessLocationIconFromName,
  LOCATION_ICON_OPTIONS,
  LocationIcon,
} from '../components/LocationIcon';
import { LocationPicker } from '../components/LocationPicker';
import { PhoneCameraPanel } from '../components/PhoneCameraPanel';
import type {
  CompanionShot,
  ItemRecord,
  LocationIconKey,
  LocationRecord,
} from '../../shared/types';

export const LocationsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get('id');

  const [locations, setLocations] = useState<LocationRecord[]>([]);
  const [publicUrl, setPublicUrl] = useState('');
  const [loading, setLoading] = useState(true);
  // Collapsible tree state: default everything collapsed (empty set)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  // Selected location detail
  const [selectedLoc, setSelectedLoc] = useState<LocationRecord | null>(null);
  const [childLocs, setChildLocs] = useState<LocationRecord[]>([]);
  const [directItems, setDirectItems] = useState<ItemRecord[]>([]);
  const [recursiveItems, setRecursiveItems] = useState<ItemRecord[]>([]);
  const [showNestedItems, setShowNestedItems] = useState(true);

  // Box-to-box Bulk Reorganize / Move state inside a location
  const [reorgMode, setReorgMode] = useState(false);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(
    () => new Set()
  );
  const [targetMoveLocId, setTargetMoveLocId] = useState<string | null>(null);
  const [movingBulk, setMovingBulk] = useState(false);

  // Desktop Browser Drag-and-Drop state + Quick Find & Drag Organizer
  const [draggingItemIds, setDraggingItemIds] = useState<string[]>([]);
  const [draggingLabel, setDraggingLabel] = useState<string>('');
  const [dragOverLocId, setDragOverLocId] = useState<string | null>(null);
  const hoverExpandTimerRef = useRef<{
    nodeId: string;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);

  const [orgQuery, setOrgQuery] = useState('');
  const [orgUnassignedOnly, setOrgUnassignedOnly] = useState(false);
  const [orgItems, setOrgItems] = useState<ItemRecord[]>([]);
  const [orgLoading, setOrgLoading] = useState(false);

  // Create / Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingLoc, setEditingLoc] = useState<LocationRecord | null>(null);
  const [formName, setFormName] = useState('');
  const [formIcon, setFormIcon] = useState<LocationIconKey>('folder');
  const [iconManuallyPicked, setIconManuallyPicked] = useState(false);
  const [formParentId, setFormParentId] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formTagCodes, setFormTagCodes] = useState<string[]>([]);
  const [formPhotos, setFormPhotos] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState('');
  const [saving, setSaving] = useState(false);

  // Helpers
  const [scanForFormTag, setScanForFormTag] = useState(false);
  const [phoneCamForSpot, setPhoneCamForSpot] = useState(false);
  const [batchScanOpen, setBatchScanOpen] = useState(false);
  const [batchMovedMsg, setBatchMovedMsg] = useState<string | null>(null);
  const [printLabels, setPrintLabels] = useState<
    Array<{ code: string; title?: string; subtitle?: string; url: string }>
  >([]);
  const [copiedNfc, setCopiedNfc] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [locRes, pubUrl] = await Promise.all([
        getLocationsOfflineSafe(),
        getCachedPublicUrl(),
      ]);
      setLocations(locRes.locations);
      setPublicUrl(pubUrl);

      if (selectedId) {
        const detail = await getLocationDetailOfflineSafe(selectedId);
        setSelectedLoc(detail.location);
        setChildLocs(detail.children);
        setDirectItems(detail.directItems);
        setRecursiveItems(detail.recursiveItems);
      } else {
        setSelectedLoc(null);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    setReorgMode(false);
    setSelectedItemIds(new Set());
    void loadAll();
  }, [loadAll]);

  const loadOrganizerItems = useCallback(async (q: string) => {
    setOrgLoading(true);
    try {
      const res = await searchInventoryOfflineSafe({ q, filter: 'all' });
      setOrgItems(res.items);
    } catch (err) {
      console.error(err);
    } finally {
      setOrgLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) return;
    const t = setTimeout(
      () => {
        void loadOrganizerItems(orgQuery);
      },
      orgQuery ? 160 : 0
    );
    return () => clearTimeout(t);
  }, [selectedId, orgQuery, loadOrganizerItems]);

  const clearHoverExpandTimer = () => {
    if (hoverExpandTimerRef.current) {
      clearTimeout(hoverExpandTimerRef.current.timer);
      hoverExpandTimerRef.current = null;
    }
  };

  const handleItemDragStart = (
    e: React.DragEvent,
    item: ItemRecord
  ) => {
    const ids =
      reorgMode && selectedItemIds.has(item.id) && selectedItemIds.size > 1
        ? Array.from(selectedItemIds)
        : [item.id];
    const label =
      ids.length > 1 ? `${ids.length} selected items` : item.name;
    setDraggingItemIds(ids);
    setDraggingLabel(label);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(
      'application/x-mystuff-items',
      JSON.stringify({ ids, label })
    );
    e.dataTransfer.setData('text/plain', label);
  };

  const handleItemDragEnd = () => {
    clearHoverExpandTimer();
    setDraggingItemIds([]);
    setDraggingLabel('');
    setDragOverLocId(null);
  };

  const handleLocationDragOver = (
    e: React.DragEvent,
    targetLocId: string | null,
    autoExpandNodeId?: string
  ) => {
    if (
      draggingItemIds.length === 0 &&
      !Array.from(e.dataTransfer.types).includes('application/x-mystuff-items')
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const key = targetLocId ?? '__UNASSIGNED__';
    if (dragOverLocId !== key) {
      setDragOverLocId(key);
    }

    if (
      autoExpandNodeId &&
      !expandedIds.has(autoExpandNodeId) &&
      hoverExpandTimerRef.current?.nodeId !== autoExpandNodeId
    ) {
      clearHoverExpandTimer();
      hoverExpandTimerRef.current = {
        nodeId: autoExpandNodeId,
        timer: setTimeout(() => {
          setExpandedIds((prev) => {
            const next = new Set(prev);
            next.add(autoExpandNodeId);
            return next;
          });
          hoverExpandTimerRef.current = null;
        }, 480),
      };
    }
  };

  const handleDropOnLocation = async (
    e: React.DragEvent,
    targetLocId: string | null
  ) => {
    e.preventDefault();
    e.stopPropagation();
    clearHoverExpandTimer();
    setDragOverLocId(null);

    let ids = draggingItemIds;
    let label = draggingLabel;
    try {
      const raw = e.dataTransfer.getData('application/x-mystuff-items');
      if (raw) {
        const parsed = JSON.parse(raw) as { ids?: string[]; label?: string };
        if (Array.isArray(parsed.ids) && parsed.ids.length > 0) {
          ids = parsed.ids;
        }
        if (parsed.label) label = parsed.label;
      }
    } catch {
      // use state fallback
    }

    setDraggingItemIds([]);
    setDraggingLabel('');
    if (ids.length === 0) return;

    try {
      await apiFetch('/api/items/bulk-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'move',
          itemIds: ids,
          locationId: targetLocId,
        }),
      });
      const destName = targetLocId
        ? locations.find((l) => l.id === targetLocId)?.breadcrumb || 'Location'
        : 'Unassigned';
      setBatchMovedMsg(
        `✓ Moved ${label || `${ids.length} item(s)`} → ${destName}`
      );
      if (reorgMode) {
        setSelectedItemIds(new Set());
      }
      void flushOutboxAndSync();
      await loadAll();
      if (!selectedId) {
        await loadOrganizerItems(orgQuery);
      }
      setTimeout(() => setBatchMovedMsg(null), 4500);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const openCreateModal = (parentId: string | null = null) => {
    setEditingLoc(null);
    setFormName('');
    setFormIcon('folder');
    setIconManuallyPicked(false);
    setFormParentId(parentId || '');
    setFormDescription('');
    setFormNotes('');
    setFormTagCodes([]);
    setFormPhotos([]);
    setNewTagInput('');
    setModalOpen(true);
  };

  const openEditModal = (loc: LocationRecord) => {
    setEditingLoc(loc);
    setFormName(loc.name);
    setFormIcon(loc.icon || 'folder');
    setIconManuallyPicked(true);
    setFormParentId(loc.parent_id || '');
    setFormDescription(loc.description);
    setFormNotes(loc.notes);
    setFormTagCodes(loc.tag_codes || []);
    setFormPhotos(loc.photos || []);
    setNewTagInput('');
    setModalOpen(true);
  };

  const handleUploadClosetPhoto = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file);
      const uploaded = await apiFetch<{ filename: string }>(
        '/api/attachments/upload',
        {
          method: 'POST',
          body: JSON.stringify({
            base64: compressed.base64,
            mimeType: compressed.mimeType,
            originalName: compressed.originalName,
            prefix: 'loc',
          }),
        }
      );
      setFormPhotos((prev) => [...prev, uploaded.filename]);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) return;
    setSaving(true);
    try {
      const payload = {
        name: formName.trim(),
        icon: formIcon,
        parent_id: formParentId || null,
        description: formDescription.trim(),
        notes: formNotes.trim(),
        tag_codes: formTagCodes,
        photos: formPhotos,
      };
      if (editingLoc) {
        await apiFetch(`/api/locations/${encodeURIComponent(editingLoc.id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        const created = await apiFetch<{ location: LocationRecord }>(
          '/api/locations',
          {
            method: 'POST',
            body: JSON.stringify(payload),
          }
        );
        setSearchParams({ id: created.location.id });
      }
      setModalOpen(false);
      void flushOutboxAndSync();
      await loadAll();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLocation = async (loc: LocationRecord) => {
    if (
      !confirm(
        `Delete "${loc.breadcrumb}"? Items inside will become Unassigned (never deleted).`
      )
    ) {
      return;
    }
    try {
      await apiFetch(`/api/locations/${encodeURIComponent(loc.id)}`, {
        method: 'DELETE',
      });
      setSearchParams(loc.parent_id ? { id: loc.parent_id } : {});
      void flushOutboxAndSync();
      await loadAll();
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const handleBatchScanItemIntoHere = async (scannedCode: string) => {
    if (!selectedLoc) return;
    try {
      const res = await apiFetch<{
        movedCount: number;
        movedItems: ItemRecord[];
        unmatchedCodes: string[];
      }>('/api/tags/batch-move', {
        method: 'POST',
        body: JSON.stringify({
          locationId: selectedLoc.id,
          codes: [scannedCode],
        }),
      });
      if (res.movedCount > 0) {
        setBatchMovedMsg(
          `Moved "${res.movedItems[0].name}" into ${selectedLoc.name}`
        );
        void flushOutboxAndSync();
        await loadAll();
      } else {
        setBatchMovedMsg(
          `Code "${scannedCode}" is not assigned to any item yet.`
        );
      }
    } catch (err) {
      setBatchMovedMsg((err as Error).message);
    }
  };

  const toggleSelectItem = (itemId: string) => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const handleBulkReassignItems = async () => {
    if (selectedItemIds.size === 0) return;
    setMovingBulk(true);
    try {
      await apiFetch('/api/items/bulk-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'move',
          itemIds: Array.from(selectedItemIds),
          locationId: targetMoveLocId,
        }),
      });
      const destName =
        locations.find((l) => l.id === targetMoveLocId)?.breadcrumb ||
        'Unassigned';
      setBatchMovedMsg(
        `✓ Moved ${selectedItemIds.size} item(s) to ${destName}.`
      );
      setSelectedItemIds(new Set());
      setReorgMode(false);
      void flushOutboxAndSync();
      await loadAll();
      setTimeout(() => setBatchMovedMsg(null), 4000);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setMovingBulk(false);
    }
  };

  const baseOrigin = publicUrl || window.location.origin;

  const formatValues = (vals?: Record<string, number>) => {
    if (!vals) return null;
    const entries = Object.entries(vals).filter(([, v]) => v > 0);
    if (entries.length === 0) return null;
    return entries.map(([cur, v]) => `${v.toFixed(2)} ${cur}`).join(' + ');
  };

  // Build hierarchical tree
  const rootLocations = locations.filter((l) => !l.parent_id);
  const childrenByParent = new Map<string, LocationRecord[]>();
  for (const l of locations) {
    if (l.parent_id) {
      const arr = childrenByParent.get(l.parent_id) || [];
      arr.push(l);
      childrenByParent.set(l.parent_id, arr);
    }
  }

  const allExpandableIds = Array.from(childrenByParent.keys());
  const allExpanded =
    allExpandableIds.length > 0 &&
    allExpandableIds.every((id) => expandedIds.has(id));
  const noneExpanded = expandedIds.size === 0;

  const toggleNodeExpand = (nodeId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        const removeSubtree = (id: string) => {
          next.delete(id);
          for (const child of childrenByParent.get(id) || []) {
            removeSubtree(child.id);
          }
        };
        removeSubtree(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  };

  const expandEverything = () => {
    setExpandedIds(new Set(allExpandableIds));
  };

  const collapseEverything = () => {
    setExpandedIds(new Set());
  };

  const renderTreeNodes = (nodes: LocationRecord[], depth = 0) =>
    nodes.map((node) => {
      const kids = childrenByParent.get(node.id) || [];
      const hasKids = kids.length > 0;
      const isExpanded = hasKids && expandedIds.has(node.id);
      const isSelectedNode = selectedLoc?.id === node.id;
      const valText = formatValues(node.total_value_by_currency);

      const isDropTarget = dragOverLocId === node.id;

      return (
        <div key={node.id} className="space-y-1.5 min-w-0">
          <div
            role="button"
            tabIndex={0}
            onClick={() => {
              if (hasKids) {
                toggleNodeExpand(node.id);
              } else {
                setSearchParams({ id: node.id });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (hasKids) toggleNodeExpand(node.id);
                else setSearchParams({ id: node.id });
              }
            }}
            onDragOver={(e) =>
              handleLocationDragOver(
                e,
                node.id,
                hasKids ? node.id : undefined
              )
            }
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                if (dragOverLocId === node.id) setDragOverLocId(null);
                if (hoverExpandTimerRef.current?.nodeId === node.id) {
                  clearHoverExpandTimer();
                }
              }
            }}
            onDrop={(e) => void handleDropOnLocation(e, node.id)}
            className={`w-full flex items-center justify-between gap-2.5 p-3 rounded-2xl border text-left transition cursor-pointer select-none min-w-0 ${
              isDropTarget
                ? 'bg-amber-500/20 border-amber-400 ring-2 ring-amber-400/80 shadow-lg'
                : isSelectedNode
                  ? 'bg-amber-950/30 border-amber-500/70'
                  : 'bg-slate-900 border-slate-800 hover:border-amber-500/50'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              {hasKids ? (
                <span
                  className="w-6 h-6 rounded-lg bg-slate-800/90 flex items-center justify-center text-amber-400 shrink-0"
                  title={isExpanded ? 'Collapse children' : 'Expand children'}
                >
                  {isExpanded ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                </span>
              ) : (
                <span className="w-6 h-6 flex items-center justify-center text-slate-700 shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-slate-700" />
                </span>
              )}

              {node.photos?.[0] ? (
                <img
                  src={`/api/attachments/thumb/${encodeURIComponent(
                    node.photos[0]
                  )}`}
                  alt={node.name}
                  className="w-10 h-10 rounded-xl object-cover bg-slate-800 shrink-0"
                />
              ) : (
                <div className="w-10 h-10 rounded-xl bg-slate-800/90 flex items-center justify-center shrink-0">
                  <LocationIcon
                    icon={node.icon}
                    isOpen={isExpanded}
                    className="w-5 h-5 text-amber-400"
                  />
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-slate-100 whitespace-normal break-words leading-snug">
                  {node.name}
                </div>
                {node.description && (
                  <div className="text-xs text-slate-400 truncate">
                    {node.description}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 mt-0.5">
                  <span className="text-amber-400 font-medium">
                    {node.recursive_item_count ?? 0} items
                  </span>
                  {hasKids && (
                    <span>
                      • {kids.length}{' '}
                      {kids.length === 1 ? 'sub-place' : 'sub-places'}
                    </span>
                  )}
                  {valText && <span>• {valText}</span>}
                  {node.tag_codes.length > 0 && (
                    <span className="font-mono text-slate-300 bg-slate-950 px-1.5 py-0.2 rounded">
                      {node.tag_codes[0]}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {isDropTarget ? (
              <span className="px-2.5 py-1 rounded-lg bg-amber-400 text-slate-950 text-[11px] font-bold shrink-0">
                Drop here
              </span>
            ) : hasKids ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSearchParams({ id: node.id });
                }}
                className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 hover:text-white inline-flex items-center gap-1 shrink-0"
                title={`Open ${node.name} details & manifest`}
              >
                Open
                <ChevronRight className="w-3.5 h-3.5 text-amber-400" />
              </button>
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
            )}
          </div>

          {hasKids && isExpanded && (
            <div
              className={`space-y-1.5 pl-3.5 ml-3 border-l border-slate-800/90 ${
                depth >= 4 ? 'ml-1.5 pl-2' : ''
              }`}
            >
              {renderTreeNodes(kids, depth + 1)}
            </div>
          )}
        </div>
      );
    });

  const manifestItems = showNestedItems ? recursiveItems : directItems;
  const visibleOrgItems = orgUnassignedOnly
    ? orgItems.filter((i) => !i.location_id)
    : orgItems;

  return (
    <div className="space-y-4 pb-8 min-w-0">
      {/* Live Dragging Helper Banner on Desktop */}
      {draggingItemIds.length > 0 && (
        <div className="hidden lg:flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-amber-500/15 border border-amber-400/60 text-xs text-amber-200">
          <span>
            Dragging <strong>{draggingLabel}</strong> — drop onto any room,
            closet, or box in the tree (hover over a collapsed folder to
            auto-expand it).
          </span>
        </div>
      )}

      {/* Adaptive Layout: Single view on Mobile, 2-Pane Split View on Desktop (lg+) */}
      <div className="lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start">
        {/* LEFT PANE: Hierarchical Collapsible Tree */}
        <div
          className={`no-print space-y-4 min-w-0 lg:col-span-5 ${
            selectedLoc ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-slate-100">
                Rooms, Closets &amp; Boxes
              </h1>
              <p className="text-xs text-slate-400">
                Click parents to expand tree, or open any place to inspect &amp;
                reorganize
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {locations.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setPrintLabels(
                      locations.map((l) => {
                        const code = l.tag_codes[0] || l.id;
                        return {
                          code,
                          title: l.name,
                          subtitle: l.breadcrumb,
                          url: `${baseOrigin}/t/${encodeURIComponent(code)}`,
                        };
                      })
                    )
                  }
                  className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white"
                  title="Print QR labels for all locations"
                >
                  <Printer className="w-4 h-4 text-amber-400" />
                </button>
              )}
              <button
                type="button"
                onClick={() => openCreateModal(null)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
              >
                <FolderPlus className="w-4 h-4" />
                New Place
              </button>
            </div>
          </div>

          {loading && locations.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-400">
              Loading locations...
            </div>
          ) : locations.length === 0 ? (
            <div className="py-14 px-6 rounded-3xl bg-slate-900/50 border border-slate-800 text-center space-y-3">
              <FolderOpen className="w-10 h-10 text-amber-400 mx-auto" />
              <div className="text-base font-semibold text-slate-200">
                No rooms or closets yet
              </div>
              <p className="text-xs text-slate-400 max-w-xs mx-auto">
                Add natural places like &ldquo;Kitchen &gt; Gray Closet&rdquo; or
                &ldquo;Bathroom &gt; Below the Sink&rdquo;. QR and NFC stickers
                are completely optional.
              </p>
              <button
                type="button"
                onClick={() => openCreateModal(null)}
                className="px-4 py-2.5 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm"
              >
                + Create First Room / Closet
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {allExpandableIds.length > 0 && (
                <div className="flex items-center justify-end gap-1.5">
                  {!allExpanded && (
                    <button
                      type="button"
                      onClick={expandEverything}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] font-medium text-slate-300 hover:text-white transition"
                    >
                      <ChevronsUpDown className="w-3.5 h-3.5 text-amber-400" />
                      Expand everything
                    </button>
                  )}
                  {!noneExpanded && (
                    <button
                      type="button"
                      onClick={collapseEverything}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] font-medium text-slate-300 hover:text-white transition"
                    >
                      <ChevronsDownUp className="w-3.5 h-3.5 text-amber-400" />
                      Collapse everything
                    </button>
                  )}
                </div>
              )}
              <div className="space-y-2">{renderTreeNodes(rootLocations)}</div>
            </div>
          )}
        </div>

        {/* RIGHT PANE: Selected Location Manifest OR Desktop Drag-and-Drop Item Organizer */}
        <div
          className={`min-w-0 lg:col-span-7 ${
            selectedLoc ? 'block' : 'hidden lg:block'
          }`}
        >
          {!selectedLoc ? (
            <div className="hidden lg:block space-y-3.5 p-4 rounded-3xl bg-slate-900/50 border border-slate-800/90 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-100">
                    Drag &amp; Drop Item Organizer
                  </h2>
                  <p className="text-xs text-slate-400">
                    Search any item below and drag it onto a room, closet, or
                    box on the left — or click any place on the left to open its
                    manifest.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOrgUnassignedOnly((v) => !v)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition shrink-0 ${
                    orgUnassignedOnly
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-500/50'
                  }`}
                >
                  Unassigned Only
                </button>
              </div>

              {batchMovedMsg && (
                <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-700/50 text-xs text-emerald-200">
                  {batchMovedMsg}
                </div>
              )}

              <div className="relative flex items-center">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
                <input
                  type="search"
                  value={orgQuery}
                  onChange={(e) => setOrgQuery(e.target.value)}
                  placeholder="Filter items to drag into locations (e.g. 'radio', 'cable', 'battery')..."
                  className="w-full pl-10 pr-9 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
                {orgQuery && (
                  <button
                    type="button"
                    onClick={() => setOrgQuery('')}
                    className="absolute right-2.5 p-1 text-slate-400 hover:text-slate-200"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {orgLoading && visibleOrgItems.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  Loading items...
                </div>
              ) : visibleOrgItems.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  No matching items found.
                </div>
              ) : (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-2 max-h-[68vh] overflow-y-auto pr-1">
                  {visibleOrgItems.map((item) => {
                    const photo = item.attachments.find(
                      (a) => a.type === 'photo'
                    );
                    const isBeingDragged = draggingItemIds.includes(item.id);
                    return (
                      <Link
                        key={item.id}
                        to={`/items/${encodeURIComponent(item.id)}`}
                        draggable
                        onDragStart={(e) => handleItemDragStart(e, item)}
                        onDragEnd={handleItemDragEnd}
                        title="Drag onto any location in the tree on the left, or click to open item"
                        className={`group flex items-start gap-2.5 p-3 rounded-2xl bg-slate-900 border border-slate-800 hover:border-amber-500/50 transition min-w-0 cursor-grab active:cursor-grabbing ${
                          isBeingDragged ? 'opacity-45 border-amber-400' : ''
                        }`}
                      >
                        <GripVertical className="w-4 h-4 text-slate-600 group-hover:text-amber-400 shrink-0 mt-3.5" />
                        {photo ? (
                          <img
                            src={`/api/attachments/thumb/${encodeURIComponent(
                              photo.filename
                            )}`}
                            alt={item.name}
                            draggable={false}
                            className="w-12 h-12 rounded-xl object-cover bg-slate-800 shrink-0"
                          />
                        ) : (
                          <div className="w-12 h-12 rounded-xl bg-slate-800 flex items-center justify-center shrink-0">
                            <Package className="w-5 h-5 text-slate-500" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-sm font-semibold text-slate-100 leading-snug line-clamp-2">
                            {item.name}
                          </div>
                          <div className="flex items-start gap-1 text-[11px] text-amber-400 leading-snug">
                            <MapPin className="w-3 h-3 shrink-0 mt-0.5" />
                            <span className="whitespace-normal break-words">
                              {item.breadcrumb || 'Unassigned'}
                            </span>
                          </div>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4 min-w-0">
              <div className="no-print flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setSearchParams(
                        selectedLoc.parent_id ? { id: selectedLoc.parent_id } : {}
                      )
                    }
                    onDragOver={(e) => {
                      if (selectedLoc.parent_id) {
                        handleLocationDragOver(e, selectedLoc.parent_id);
                      }
                    }}
                    onDragLeave={() => {
                      if (
                        selectedLoc.parent_id &&
                        dragOverLocId === selectedLoc.parent_id
                      ) {
                        setDragOverLocId(null);
                      }
                    }}
                    onDrop={(e) => {
                      if (selectedLoc.parent_id) {
                        void handleDropOnLocation(e, selectedLoc.parent_id);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 text-sm px-2.5 py-1 rounded-xl transition ${
                      selectedLoc.parent_id &&
                      dragOverLocId === selectedLoc.parent_id
                        ? 'bg-amber-500/20 text-amber-200 ring-2 ring-amber-400'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    <ArrowLeft className="w-4 h-4" />
                    {selectedLoc.parent_id ? 'Up One Level' : 'All Locations'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setSearchParams({})}
                    className="hidden lg:inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-900 border border-slate-800 hover:border-slate-700 text-xs text-slate-400 hover:text-amber-300"
                  >
                    <Search className="w-3 h-3" />
                    Find &amp; Drag All Items
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openEditModal(selectedLoc)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteLocation(selectedLoc)}
                    className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-rose-300"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Closet / Box Header Card */}
              <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3 print:bg-white print:text-black print:border-gray-300">
                <div className="flex gap-3.5 items-start">
                  {selectedLoc.photos?.[0] ? (
                    <a
                      href={`/api/attachments/file/${encodeURIComponent(
                        selectedLoc.photos[0]
                      )}`}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0"
                    >
                      <img
                        src={`/api/attachments/thumb/${encodeURIComponent(
                          selectedLoc.photos[0]
                        )}`}
                        alt={selectedLoc.name}
                        className="w-20 h-20 rounded-xl object-cover border border-slate-700"
                      />
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openEditModal(selectedLoc)}
                      title="Tap to change icon or details"
                      className="no-print w-14 h-14 rounded-2xl bg-slate-800/90 hover:bg-slate-800 border border-slate-700/70 flex items-center justify-center shrink-0 transition"
                    >
                      <LocationIcon
                        icon={selectedLoc.icon}
                        isOpen
                        className="w-7 h-7 text-amber-400"
                      />
                    </button>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-amber-400 font-medium print:text-gray-600">
                      {selectedLoc.breadcrumb}
                    </div>
                    <h2 className="text-xl font-bold text-slate-100 mt-0.5 print:text-black">
                      {selectedLoc.name}
                    </h2>
                    {selectedLoc.description && (
                      <p className="text-xs text-slate-300 mt-1 print:text-gray-700">
                        {selectedLoc.description}
                      </p>
                    )}
                  </div>
                </div>

                {selectedLoc.notes && (
                  <div className="text-xs text-slate-400 whitespace-pre-wrap border-t border-slate-800 pt-2">
                    {selectedLoc.notes}
                  </div>
                )}

                {/* Manifest Value & Counts Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                  <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 print:bg-gray-100 print:border-gray-300">
                    <div className="text-[11px] text-slate-400 print:text-gray-600">
                      Total Items Inside
                    </div>
                    <div className="text-base font-bold text-slate-100 print:text-black">
                      {recursiveItems.length}
                      {directItems.length !== recursiveItems.length && (
                        <span className="text-xs font-normal text-slate-400 ml-1">
                          ({directItems.length} direct)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 print:bg-gray-100 print:border-gray-300">
                    <div className="text-[11px] text-slate-400 print:text-gray-600">
                      Value (Declared / Est.)
                    </div>
                    <div className="text-sm font-bold text-emerald-400 print:text-black">
                      {formatValues(selectedLoc.total_value_by_currency) ||
                        '0.00 EUR'}
                    </div>
                    {formatValues(selectedLoc.estimated_value_by_currency) &&
                      formatValues(selectedLoc.estimated_value_by_currency) !==
                        formatValues(selectedLoc.total_value_by_currency) && (
                        <div className="text-[11px] text-teal-300 font-medium print:text-gray-700">
                          Est. total:{' '}
                          {formatValues(
                            selectedLoc.estimated_value_by_currency
                          )}
                        </div>
                      )}
                  </div>

                  <div className="col-span-2 sm:col-span-1 p-2.5 rounded-xl bg-slate-950 border border-slate-800 print:bg-gray-100 print:border-gray-300">
                    <div className="text-[11px] text-slate-400 print:text-gray-600">
                      Sticker / NFC Code
                    </div>
                    <div className="text-xs font-mono font-semibold text-amber-300 truncate mt-0.5 print:text-black">
                      {selectedLoc.tag_codes.length > 0
                        ? selectedLoc.tag_codes.join(', ')
                        : `Optional (${selectedLoc.id})`}
                    </div>
                  </div>
                </div>

                {/* Action Toolbar */}
                <div className="no-print flex flex-wrap gap-2 pt-1">
                  <Link
                    to={`/quick-add?locationId=${encodeURIComponent(
                      selectedLoc.id
                    )}`}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 text-slate-950 font-semibold text-xs"
                  >
                    <Plus className="w-4 h-4" />
                    Add Item Here
                  </Link>

                  <Link
                    to={`/bulk-import?locationId=${encodeURIComponent(
                      selectedLoc.id
                    )}`}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-amber-300"
                  >
                    <Images className="w-3.5 h-3.5" />
                    Bulk Import
                  </Link>

                  {manifestItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setReorgMode((v) => !v);
                        setSelectedItemIds(new Set());
                      }}
                      className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition ${
                        reorgMode
                          ? 'bg-amber-500 text-slate-950 border-amber-400'
                          : 'bg-slate-800 hover:bg-slate-700 border-amber-500/40 text-amber-200'
                      }`}
                    >
                      <FolderInput className="w-3.5 h-3.5" />
                      {reorgMode ? 'Done Moving' : 'Move / Reassign Items'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => openCreateModal(selectedLoc.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-amber-400" />
                    + Sub-Place
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setBatchMovedMsg(null);
                      setBatchScanOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                    title="Rapidly scan item stickers to move them all into this location"
                  >
                    <Layers className="w-3.5 h-3.5 text-sky-400" />
                    Batch Put-Away
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const code = selectedLoc.tag_codes[0] || selectedLoc.id;
                      const url = `${baseOrigin}/t/${encodeURIComponent(code)}`;
                      navigator.clipboard.writeText(url);
                      setCopiedNfc(true);
                      setTimeout(() => setCopiedNfc(false), 2000);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                  >
                    {copiedNfc ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedNfc ? 'Copied!' : 'NFC URL'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const code = selectedLoc.tag_codes[0] || selectedLoc.id;
                      setPrintLabels([
                        {
                          code,
                          title: selectedLoc.name,
                          subtitle: selectedLoc.breadcrumb,
                          url: `${baseOrigin}/t/${encodeURIComponent(code)}`,
                        },
                      ]);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                  >
                    <QrCode className="w-3.5 h-3.5 text-amber-400" />
                    QR Sticker
                  </button>

                  <a
                    href={`/api/locations/${encodeURIComponent(
                      selectedLoc.id
                    )}/manifest.csv`}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-400" />
                    CSV
                  </a>

                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Print
                  </button>
                </div>
              </div>

              {batchMovedMsg && (
                <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-700/50 text-xs text-emerald-200">
                  {batchMovedMsg}
                </div>
              )}

              {/* Inline Box-to-Box Bulk Reassign Panel */}
              {reorgMode && (
                <div className="no-print p-4 rounded-2xl bg-amber-950/25 border border-amber-500/50 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-amber-200">
                      Tick items below to move them to another box or room (
                      {selectedItemIds.size} selected)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedItemIds(
                          selectedItemIds.size === manifestItems.length
                            ? new Set()
                            : new Set(manifestItems.map((i) => i.id))
                        )
                      }
                      className="text-xs text-amber-400 hover:underline font-semibold"
                    >
                      {selectedItemIds.size === manifestItems.length
                        ? 'Clear all'
                        : `Select all (${manifestItems.length})`}
                    </button>
                  </div>

                  <LocationPicker
                    locations={locations}
                    value={targetMoveLocId}
                    onChange={setTargetMoveLocId}
                    onLocationCreated={(newLoc) =>
                      setLocations((prev) => [...prev, newLoc])
                    }
                  />

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setReorgMode(false);
                        setSelectedItemIds(new Set());
                      }}
                      className="px-3.5 py-2 rounded-xl bg-slate-800 text-xs text-slate-300"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={movingBulk || selectedItemIds.size === 0}
                      onClick={() => void handleBulkReassignItems()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold text-xs"
                    >
                      <FolderInput className="w-3.5 h-3.5" />
                      {movingBulk
                        ? 'Moving...'
                        : `Move ${selectedItemIds.size} Selected Item(s)`}
                    </button>
                  </div>
                </div>
              )}

              {/* Nested Drawers / Boxes inside this location (also Drop Targets!) */}
              {childLocs.length > 0 && (
                <div className="no-print space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 px-1">
                    Sub-Places Inside {selectedLoc.name}
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {childLocs.map((child) => {
                      const isChildDrop = dragOverLocId === child.id;
                      return (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => setSearchParams({ id: child.id })}
                          onDragOver={(e) =>
                            handleLocationDragOver(e, child.id)
                          }
                          onDragLeave={(e) => {
                            if (
                              !e.currentTarget.contains(
                                e.relatedTarget as Node | null
                              ) &&
                              dragOverLocId === child.id
                            ) {
                              setDragOverLocId(null);
                            }
                          }}
                          onDrop={(e) => void handleDropOnLocation(e, child.id)}
                          className={`flex items-center justify-between p-3 rounded-2xl border text-left min-w-0 transition ${
                            isChildDrop
                              ? 'bg-amber-500/20 border-amber-400 ring-2 ring-amber-400/80'
                              : 'bg-slate-900 border-slate-800 hover:border-amber-500/50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <LocationIcon
                              icon={child.icon}
                              className="w-5 h-5 text-amber-400 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-slate-100 whitespace-normal break-words leading-snug">
                                {child.name}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {child.recursive_item_count ?? 0} items
                              </div>
                            </div>
                          </div>
                          {isChildDrop ? (
                            <span className="px-2 py-0.5 rounded-lg bg-amber-400 text-slate-950 text-[11px] font-bold shrink-0">
                              Drop here
                            </span>
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Items Manifest List */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Contents Manifest ({manifestItems.length})
                    </h3>
                    {manifestItems.length > 0 && (
                      <span className="hidden lg:inline text-[11px] text-slate-500">
                        • Drag any item onto the tree to move
                      </span>
                    )}
                  </div>
                  {childLocs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowNestedItems((v) => !v)}
                      className="no-print text-xs text-amber-400 hover:underline"
                    >
                      {showNestedItems
                        ? `Showing all nested (${recursiveItems.length})`
                        : `Showing direct only (${directItems.length})`}
                    </button>
                  )}
                </div>

                {manifestItems.length === 0 ? (
                  <div className="py-10 rounded-2xl bg-slate-900/50 border border-slate-800 text-center text-xs text-slate-400">
                    Nothing stored in {selectedLoc.name} yet.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-2">
                    {manifestItems.map((item) => {
                      const photo = item.attachments.find(
                        (a) => a.type === 'photo'
                      );
                      const checked = selectedItemIds.has(item.id);
                      const isBeingDragged = draggingItemIds.includes(item.id);
                      const showUnitCount =
                        item.quantity !== 1 ||
                        (item.unit && item.unit.toLowerCase() !== 'pcs');

                      const inner = (
                        <>
                          <div className="flex items-start gap-2.5 min-w-0">
                            <GripVertical className="hidden lg:block w-4 h-4 text-slate-600 group-hover:text-amber-400 shrink-0 mt-3.5 no-print cursor-grab active:cursor-grabbing" />
                            {reorgMode && (
                              <div className="shrink-0 mt-3">
                                {checked ? (
                                  <CheckSquare className="w-5 h-5 text-amber-400" />
                                ) : (
                                  <Square className="w-5 h-5 text-slate-600" />
                                )}
                              </div>
                            )}
                            {photo ? (
                              <img
                                src={`/api/attachments/thumb/${encodeURIComponent(
                                  photo.filename
                                )}`}
                                alt={item.name}
                                draggable={false}
                                className="w-12 h-12 rounded-xl object-cover bg-slate-800 shrink-0 no-print"
                              />
                            ) : (
                              <div className="w-12 h-12 rounded-xl bg-slate-800 flex items-center justify-center shrink-0 no-print">
                                <Package className="w-5 h-5 text-slate-500" />
                              </div>
                            )}
                            <div className="min-w-0 space-y-0.5">
                              <div className="text-sm font-semibold text-slate-100 whitespace-normal break-words leading-snug print:text-black">
                                {item.name}
                              </div>
                              {item.location_id !== selectedLoc.id && (
                                <div className="text-[11px] text-amber-400 whitespace-normal break-words leading-snug print:text-gray-600">
                                  {item.breadcrumb}
                                </div>
                              )}
                              <StatusBadges item={item} compact />
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            {showUnitCount && (
                              <div className="text-xs font-semibold text-slate-300 print:text-black">
                                {item.unit && item.unit.toLowerCase() !== 'pcs'
                                  ? `${item.quantity} ${item.unit}`
                                  : `×${item.quantity}`}
                              </div>
                            )}
                            {item.purchase_price !== null ? (
                              <div className="text-[11px] text-slate-400 print:text-gray-600">
                                {item.purchase_price.toFixed(2)}{' '}
                                {item.purchase_currency}
                              </div>
                            ) : item.estimated_price !== null ? (
                              <div className="text-[11px] text-teal-300 print:text-gray-600">
                                ~{item.estimated_price.toFixed(2)}{' '}
                                {item.purchase_currency}
                              </div>
                            ) : null}
                          </div>
                        </>
                      );

                      if (reorgMode) {
                        return (
                          <div
                            key={item.id}
                            role="button"
                            tabIndex={0}
                            draggable
                            onDragStart={(e) => handleItemDragStart(e, item)}
                            onDragEnd={handleItemDragEnd}
                            onClick={() => toggleSelectItem(item.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleSelectItem(item.id);
                              }
                            }}
                            className={`group flex items-start justify-between gap-3 p-3 rounded-2xl border cursor-pointer select-none min-w-0 transition ${
                              isBeingDragged
                                ? 'opacity-45 border-amber-400'
                                : checked
                                  ? 'bg-amber-950/25 border-amber-500/70'
                                  : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                            }`}
                          >
                            {inner}
                          </div>
                        );
                      }

                      return (
                        <Link
                          key={item.id}
                          to={`/items/${encodeURIComponent(item.id)}`}
                          draggable
                          onDragStart={(e) => handleItemDragStart(e, item)}
                          onDragEnd={handleItemDragEnd}
                          title="Drag onto any room, closet, or box on the left to move"
                          className={`group flex items-start justify-between gap-3 p-3 rounded-2xl bg-slate-900 border border-slate-800 hover:border-amber-500/50 print:bg-white print:border-gray-300 min-w-0 transition ${
                            isBeingDragged ? 'opacity-45 border-amber-400' : ''
                          }`}
                        >
                          {inner}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Create / Edit Location Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-3 overflow-y-auto">
          <form
            onSubmit={handleSaveLocation}
            className="w-full max-w-md p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-3.5"
          >
            <h3 className="text-base font-semibold text-slate-100">
              {editingLoc
                ? `Edit "${editingLoc.name}"`
                : 'New Room, Closet or Box'}
            </h3>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Name *
              </label>
              <input
                type="text"
                required
                autoFocus
                value={formName}
                onChange={(e) => {
                  const val = e.target.value;
                  setFormName(val);
                  if (!editingLoc && !iconManuallyPicked) {
                    setFormIcon(guessLocationIconFromName(val));
                  }
                }}
                placeholder="e.g. Gray Closet, Bedside Table, Red Toolbox"
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">
                Icon
              </label>
              <div className="grid grid-cols-4 gap-1.5 max-h-48 overflow-y-auto pr-0.5">
                {LOCATION_ICON_OPTIONS.map((opt) => {
                  const active = formIcon === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        setFormIcon(opt.key);
                        setIconManuallyPicked(true);
                      }}
                      className={`flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl border text-[11px] transition ${
                        active
                          ? 'bg-amber-500/20 border-amber-400 text-amber-200 font-semibold'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <LocationIcon
                        icon={opt.key}
                        className={`w-4 h-4 ${
                          active ? 'text-amber-400' : 'text-slate-400'
                        }`}
                      />
                      <span className="truncate max-w-full">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Inside Parent Location (optional)
              </label>
              <select
                value={formParentId}
                onChange={(e) => setFormParentId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              >
                <option value="">(Top-level Room / Area)</option>
                {locations
                  .filter((l) => l.id !== editingLoc?.id)
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.breadcrumb}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Natural Description (optional)
              </label>
              <input
                type="text"
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="e.g. Tall gray cabinet next to kitchen fridge"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Reference Photo of Closet / Spot (optional)
              </label>
              <div className="flex items-center gap-2 flex-wrap">
                {formPhotos.map((p) => (
                  <div key={p} className="relative">
                    <img
                      src={`/api/attachments/thumb/${encodeURIComponent(p)}`}
                      alt="Closet"
                      className="w-14 h-14 rounded-xl object-cover"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setFormPhotos((prev) => prev.filter((x) => x !== p))
                      }
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-600 text-white text-xs"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer">
                  <Camera className="w-3.5 h-3.5 text-amber-400" />
                  Snap Spot Photo
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleUploadClosetPhoto}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setPhoneCamForSpot((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-emerald-300"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  From iPhone
                </button>
              </div>
              <div className="mt-2">
                <PhoneCameraPanel
                  open={phoneCamForSpot}
                  label={`Location Photo: ${formName || 'Closet / Spot'}`}
                  onShotReceived={async (shot: CompanionShot) => {
                    if (!shot.base64) return;
                    const uploaded = await apiFetch<{ filename: string }>(
                      '/api/attachments/upload',
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          base64: shot.base64,
                          mimeType: shot.mimeType || 'image/webp',
                          originalName: shot.originalName || 'closet.webp',
                          prefix: 'loc',
                        }),
                      }
                    );
                    setFormPhotos((prev) => [...prev, uploaded.filename]);
                  }}
                  onClose={() => setPhoneCamForSpot(false)}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Optional QR / Barcode / NFC Sticker Code(s)
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {formTagCodes.map((code) => (
                  <span
                    key={code}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 font-mono text-xs text-amber-300"
                  >
                    {code}
                    <button
                      type="button"
                      onClick={() =>
                        setFormTagCodes((prev) =>
                          prev.filter((c) => c !== code)
                        )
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
                  value={newTagInput}
                  onChange={(e) => setNewTagInput(e.target.value)}
                  placeholder="e.g. MS-0001 (completely optional)"
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
                />
                <button
                  type="button"
                  onClick={() => setScanForFormTag(true)}
                  className="px-2.5 py-2 rounded-xl bg-slate-800 text-amber-400 text-xs"
                >
                  Scan
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const c = newTagInput.trim();
                    if (!c) return;
                    setFormTagCodes((prev) =>
                      Array.from(new Set([...prev, c]))
                    );
                    setNewTagInput('');
                  }}
                  className="px-3 py-2 rounded-xl bg-slate-800 text-slate-200 text-xs"
                >
                  Add
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Obsidian Markdown Notes (optional)
              </label>
              <textarea
                rows={2}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-semibold text-xs"
              >
                {saving ? 'Saving...' : 'Save Location'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ScannerModal
        open={scanForFormTag}
        onClose={() => setScanForFormTag(false)}
        title="Scan Closet Sticker"
        onScan={(code) =>
          setFormTagCodes((prev) => Array.from(new Set([...prev, code])))
        }
      />

      <ScannerModal
        open={batchScanOpen}
        continuous
        onClose={() => setBatchScanOpen(false)}
        title={`Batch Put-Away -> ${selectedLoc?.name || ''}`}
        subtitle="Scan item stickers continuously to move them into this location"
        onScan={(code) => {
          void handleBatchScanItemIntoHere(code);
        }}
      />

      <LabelSheetPrint
        open={printLabels.length > 0}
        labels={printLabels}
        onClose={() => setPrintLabels([])}
      />
    </div>
  );
};
