import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Check,
  CheckSquare,
  Coins,
  FileText,
  FolderInput,
  Images,
  Loader2,
  MapPin,
  Package,
  QrCode,
  Receipt,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  flushOutboxAndSync,
  getLocationsOfflineSafe,
  quickPatchItemOfflineSafe,
  searchInventoryOfflineSafe,
} from '../db/offline';
import { StatusBadges } from '../components/StatusBadges';
import { ScannerModal } from '../components/ScannerModal';
import { LocationIcon } from '../components/LocationIcon';
import { LocationPicker } from '../components/LocationPicker';
import type {
  AskInventoryResponse,
  ItemFilterType,
  ItemRecord,
  LocationRecord,
} from '../../shared/types';

export const SearchPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlFilter = (searchParams.get('filter') as ItemFilterType) || 'all';

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ItemFilterType>(urlFilter);
  const [locationFilter, setLocationFilter] = useState<string>('__ALL__');
  const [items, setItems] = useState<ItemRecord[]>([]);
  const [matchedLocations, setMatchedLocations] = useState<LocationRecord[]>(
    []
  );
  const [allLocations, setAllLocations] = useState<LocationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [usedSemantic, setUsedSemantic] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Multi-select & bulk operations state
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [bulkTargetLocId, setBulkTargetLocId] = useState<string | null>(null);
  const [bulkStatus, setBulkStatus] = useState<string | null>(null);
  const [bulkRunning, setBulkRunning] = useState(false);
  const bulkStopRef = useRef(false);

  // Natural-language Ask AI (Gemma 4 / configured provider) state
  const [askLoading, setAskLoading] = useState(false);
  const [askResult, setAskResult] = useState<AskInventoryResponse | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [showAiMatchedItems, setShowAiMatchedItems] = useState(true);
  const [applyingAiMove, setApplyingAiMove] = useState(false);
  const [aiMoveApplied, setAiMoveApplied] = useState(false);

  useEffect(() => {
    getLocationsOfflineSafe().then((res) => setAllLocations(res.locations));
  }, []);

  useEffect(() => {
    if (urlFilter !== filter) {
      setFilter(urlFilter);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlFilter]);

  const changeFilter = (next: ItemFilterType) => {
    setFilter(next);
    if (next === 'all') {
      setSearchParams({});
    } else {
      setSearchParams({ filter: next });
    }
  };

  const runSearch = useCallback(async (q: string, f: ItemFilterType) => {
    setLoading(true);
    try {
      const res = await searchInventoryOfflineSafe({ q, filter: f });
      setItems(res.items);
      setMatchedLocations(res.matchedLocations);
      setUsedSemantic(Boolean(res.usedSemantic));
    } catch (err) {
      console.error('Search error:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(
      () => {
        void runSearch(query, filter);
      },
      query ? 180 : 0
    );
    return () => clearTimeout(timer);
  }, [query, filter, runSearch]);

  // Apply optional room/box filter (including __UNASSIGNED__ or recursive subtree),
  // or display Gemma 4's matchedItems when an Ask AI answer with matched items is active!
  const visibleItems = React.useMemo(() => {
    const baseList =
      askResult &&
      showAiMatchedItems &&
      askResult.matchedItems.length > 0
        ? askResult.matchedItems
        : items;

    if (locationFilter === '__ALL__') return baseList;
    if (locationFilter === '__UNASSIGNED__') {
      return baseList.filter((i) => !i.location_id);
    }
    const subtree = new Set<string>();
    const walk = (id: string) => {
      if (subtree.has(id)) return;
      subtree.add(id);
      for (const l of allLocations) {
        if (l.parent_id === id) walk(l.id);
      }
    };
    walk(locationFilter);
    return baseList.filter(
      (i) => i.location_id && subtree.has(i.location_id)
    );
  }, [items, askResult, showAiMatchedItems, locationFilter, allLocations]);

  const handleAskAi = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = query.trim();
    if (!q || askLoading) return;
    setAskLoading(true);
    setAskError(null);
    setAiMoveApplied(false);
    setShowAiMatchedItems(true);
    try {
      const res = await apiFetch<AskInventoryResponse>('/api/ai/ask', {
        method: 'POST',
        timeoutMs: 60000,
        body: JSON.stringify({ question: q }),
      });
      setAskResult(res);
    } catch (err) {
      setAskError((err as Error).message || 'Could not reach AI model');
    } finally {
      setAskLoading(false);
    }
  };

  const handleConfirmAiMove = async () => {
    if (!askResult?.proposedMove || applyingAiMove) return;
    setApplyingAiMove(true);
    try {
      await apiFetch('/api/items/bulk-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'move',
          itemIds: askResult.proposedMove.item_ids,
          locationId: askResult.proposedMove.target_location_id,
        }),
      });
      setAiMoveApplied(true);
      void flushOutboxAndSync();
      const locRes = await getLocationsOfflineSafe();
      setAllLocations(locRes.locations);
      await runSearch(query, filter);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setApplyingAiMove(false);
    }
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleQuickApprove = async (e: React.MouseEvent, item: ItemRecord) => {
    e.preventDefault();
    e.stopPropagation();
    const res = await quickPatchItemOfflineSafe(item.id, {
      needs_review: false,
    });
    setItems((prev) =>
      filter === 'needs_review'
        ? prev.filter((it) => it.id !== item.id)
        : prev.map((it) => (it.id === item.id ? res.item : it))
    );
  };

  const openBulkMoveModal = async () => {
    const res = await getLocationsOfflineSafe();
    setAllLocations(res.locations);
    setMoveModalOpen(true);
  };

  const handleBulkMove = async () => {
    if (selectedIds.size === 0) return;
    setBulkRunning(true);
    try {
      await apiFetch('/api/items/bulk-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'move',
          itemIds: Array.from(selectedIds),
          locationId: bulkTargetLocId,
        }),
      });
      setMoveModalOpen(false);
      setSelectedIds(new Set());
      setSelectMode(false);
      void flushOutboxAndSync();
      const locRes = await getLocationsOfflineSafe();
      setAllLocations(locRes.locations);
      await runSearch(query, filter);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBulkRunning(false);
    }
  };

  const handleBulkApprove = async () => {
    if (selectedIds.size === 0) return;
    setBulkRunning(true);
    try {
      await apiFetch('/api/items/bulk-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'approve_review',
          itemIds: Array.from(selectedIds),
        }),
      });
      setSelectedIds(new Set());
      setSelectMode(false);
      void flushOutboxAndSync();
      await runSearch(query, filter);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBulkRunning(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;
    if (
      !confirm(
        `Delete ${selectedIds.size} selected item(s) and their Markdown notes?`
      )
    ) {
      return;
    }
    setBulkRunning(true);
    try {
      await apiFetch('/api/items/bulk-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'delete',
          itemIds: Array.from(selectedIds),
        }),
      });
      setSelectedIds(new Set());
      setSelectMode(false);
      void flushOutboxAndSync();
      await runSearch(query, filter);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBulkRunning(false);
    }
  };

  const handleBulkRefreshKeywords = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    bulkStopRef.current = false;
    setBulkRunning(true);
    let done = 0;

    for (const itemId of ids) {
      if (bulkStopRef.current) break;
      const it = items.find((x) => x.id === itemId);
      setBulkStatus(
        `Refreshing keywords from title (${done + 1}/${ids.length}): ${
          it?.name || itemId
        }...`
      );
      try {
        await apiFetch('/api/ai/revise-keywords', {
          method: 'POST',
          timeoutMs: 60000,
          body: JSON.stringify({ itemId }),
        });
        done++;
      } catch (err) {
        console.warn('Keyword refresh failed for', itemId, err);
      }
    }

    setBulkStatus(`✓ Refreshed EN/IT keywords for ${done} item(s)`);
    setBulkRunning(false);
    void flushOutboxAndSync();
    await runSearch(query, filter);
    setTimeout(() => setBulkStatus(null), 4000);
  };

  const handleBulkEstimateCost = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    bulkStopRef.current = false;
    setBulkRunning(true);
    let done = 0;

    for (const itemId of ids) {
      if (bulkStopRef.current) break;
      const it = items.find((x) => x.id === itemId);
      setBulkStatus(
        `Estimating market cost (${done + 1}/${ids.length}): ${
          it?.name || itemId
        }...`
      );
      try {
        await apiFetch('/api/ai/estimate-value', {
          method: 'POST',
          timeoutMs: 60000,
          body: JSON.stringify({ itemId }),
        });
        done++;
      } catch (err) {
        console.warn('Cost estimate failed for', itemId, err);
      }
    }

    setBulkStatus(`✓ Estimated market value for ${done} item(s)`);
    setBulkRunning(false);
    void flushOutboxAndSync();
    await runSearch(query, filter);
    setTimeout(() => setBulkStatus(null), 4000);
  };

  const filters: Array<{ key: ItemFilterType; label: string }> = [
    { key: 'all', label: 'All Stuff' },
    { key: 'needs_review', label: 'Needs Review' },
    { key: 'lent_out', label: 'Lent Out' },
    { key: 'low_stock', label: 'Low Stock' },
    { key: 'warranty_expiring', label: 'Warranty' },
  ];

  return (
    <div className="space-y-4 min-w-0">
      {/* Search & Filter Toolbar */}
      <div className="sticky top-0 z-20 pt-2 pb-2.5 bg-slate-950/95 backdrop-blur-md space-y-2.5">
        <div className="flex flex-col md:flex-row gap-2.5">
          <form
            onSubmit={(e) => void handleAskAi(e)}
            className="relative flex-1 flex items-center min-w-0"
          >
            <Search className="w-5 h-5 text-slate-400 absolute left-3.5 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!e.target.value.trim()) {
                  setAskResult(null);
                  setAskError(null);
                }
              }}
              placeholder="Search items or ask AI (e.g. 'how many radios?', 'what's in the bathroom?')..."
              className="w-full pl-11 pr-36 py-3 rounded-2xl bg-slate-900 border border-slate-800 text-base text-slate-100 placeholder-slate-500 shadow-lg focus:outline-none focus:border-amber-500"
            />
            <div className="absolute right-2 flex items-center gap-1">
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setAskResult(null);
                    setAskError(null);
                  }}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-200"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
              {query.trim() && (
                <button
                  type="submit"
                  disabled={askLoading}
                  title="Ask your remote Gemma 4 AI model in natural language (Enter)"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-bold text-xs shadow-sm"
                >
                  {askLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>Ask AI</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                title="Scan QR sticker or product barcode"
                className="p-2 rounded-xl bg-amber-500/15 text-amber-400 hover:bg-amber-500/25 border border-amber-500/30"
              >
                <QrCode className="w-5 h-5" />
              </button>
            </div>
          </form>

          {/* Room / Box Quick Filter (ideal for reorganizing boxes!) */}
          <select
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
            className="md:w-64 px-3.5 py-3 rounded-2xl bg-slate-900 border border-slate-800 text-sm text-slate-200 focus:outline-none focus:border-amber-500"
          >
            <option value="__ALL__">All Places &amp; Boxes</option>
            <option value="__UNASSIGNED__">Unassigned Items Only</option>
            {allLocations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                {loc.breadcrumb}
              </option>
            ))}
          </select>
        </div>

        {/* Filter Chips + Bulk Move / Select Toggle */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 py-0.5">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => changeFilter(f.key)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition ${
                  filter === f.key
                    ? 'bg-amber-500 text-slate-950 font-semibold'
                    : 'bg-slate-900 text-slate-300 border border-slate-800 hover:border-slate-700'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {usedSemantic && query && (
              <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-amber-400">
                <Sparkles className="w-3 h-3" />
                Hybrid AI
              </span>
            )}
            {visibleItems.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectMode((v) => !v);
                  setSelectedIds(new Set());
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                  selectMode
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-slate-900 border-slate-700 text-amber-300 hover:border-amber-500/60'
                }`}
              >
                <FolderInput className="w-3.5 h-3.5" />
                {selectMode ? 'Exit Bulk Mode' : 'Bulk Move / Edit'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Live Bulk Progress Banner */}
      {bulkStatus && (
        <div className="p-3 rounded-2xl bg-slate-900 border border-amber-500/40 flex items-center justify-between gap-2 text-xs text-amber-200">
          <span className="flex items-center gap-2 min-w-0 truncate">
            {bulkRunning && (
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            )}
            <span className="truncate">{bulkStatus}</span>
          </span>
          {bulkRunning && (
            <button
              type="button"
              onClick={() => {
                bulkStopRef.current = true;
              }}
              className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold shrink-0"
            >
              Stop
            </button>
          )}
        </div>
      )}

      {/* Natural-Language Ask AI (Gemma 4) Grounded Answer Card */}
      {(askLoading || askError || askResult) && (
        <div className="p-4 rounded-2xl bg-slate-900/95 border border-amber-500/50 shadow-lg space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-300 min-w-0">
              {askLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>Asking AI across your full inventory...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    AI Answer
                    {askResult?.meta
                      ? ` • ${askResult.meta.model} (${(
                          askResult.meta.elapsedMs / 1000
                        ).toFixed(1)}s)`
                      : ''}
                  </span>
                </>
              )}
            </div>
            {!askLoading && (
              <button
                type="button"
                onClick={() => {
                  setAskResult(null);
                  setAskError(null);
                }}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-200"
                title="Dismiss AI answer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {askError && (
            <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-800/50 rounded-xl p-3">
              {askError}
            </div>
          )}

          {!askLoading && askResult && (
            <>
              <div className="text-sm text-slate-100 whitespace-pre-line leading-relaxed">
                {askResult.answer}
              </div>

              {askResult.matchedLocations.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {askResult.matchedLocations.map((loc) => (
                    <Link
                      key={loc.id}
                      to={`/locations?id=${encodeURIComponent(loc.id)}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs text-amber-300"
                    >
                      <LocationIcon icon={loc.icon} className="w-3.5 h-3.5" />
                      <span>{loc.breadcrumb}</span>
                    </Link>
                  ))}
                </div>
              )}

              {askResult.proposedMove && (
                <div className="p-3 rounded-xl bg-amber-950/40 border border-amber-500/40 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-amber-200">
                    Move{' '}
                    <strong>
                      {askResult.proposedMove.item_names.join(', ')}
                    </strong>{' '}
                    →{' '}
                    <strong>
                      {askResult.proposedMove.target_location_breadcrumb}
                    </strong>
                    ?
                  </div>
                  {aiMoveApplied ? (
                    <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-500/20 text-emerald-300 text-xs font-bold">
                      <Check className="w-3.5 h-3.5" />
                      Moved!
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={applyingAiMove}
                      onClick={() => void handleConfirmAiMove()}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs"
                    >
                      <FolderInput className="w-3.5 h-3.5" />
                      {applyingAiMove ? 'Moving...' : 'Confirm Move'}
                    </button>
                  )}
                </div>
              )}

              {askResult.matchedItems.length > 0 && (
                <div className="flex items-center justify-between text-[11px] text-slate-400 border-t border-slate-800/90 pt-2">
                  <span>
                    {showAiMatchedItems
                      ? `Showing ${askResult.matchedItems.length} AI-referenced item(s) below`
                      : `Showing literal keyword matches (${items.length})`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAiMatchedItems((v) => !v)}
                    className="text-amber-400 hover:underline font-medium"
                  >
                    {showAiMatchedItems
                      ? 'Switch to keyword filter'
                      : `Show AI-referenced items (${askResult.matchedItems.length})`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Bidirectional Location Matches ("gray closet", "below sink", etc.) */}
      {!selectMode && matchedLocations.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 px-1">
            Matching Rooms, Closets &amp; Boxes
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {matchedLocations.map((loc) => (
              <Link
                key={loc.id}
                to={`/locations?id=${encodeURIComponent(loc.id)}`}
                className="flex items-center gap-3 p-3 rounded-2xl bg-slate-900/90 border border-slate-800 hover:border-amber-500/50 transition min-w-0"
              >
                {loc.photos?.[0] ? (
                  <img
                    src={`/api/attachments/thumb/${encodeURIComponent(
                      loc.photos[0]
                    )}`}
                    alt={loc.name}
                    className="w-12 h-12 rounded-xl object-cover bg-slate-800 shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-xl bg-slate-800 flex items-center justify-center shrink-0">
                    <LocationIcon
                      icon={loc.icon}
                      className="w-5 h-5 text-amber-400"
                    />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-slate-100 whitespace-normal break-words leading-snug">
                    {loc.breadcrumb}
                  </div>
                  {loc.description && (
                    <div className="text-xs text-slate-400 truncate">
                      {loc.description}
                    </div>
                  )}
                  <div className="text-[11px] text-amber-400 mt-0.5">
                    {loc.recursive_item_count ?? 0} item(s) inside
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Item Results */}
      {loading && visibleItems.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-400">
          Searching your inventory...
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="py-14 px-6 rounded-3xl bg-slate-900/50 border border-slate-800/80 text-center space-y-3">
          <div className="w-14 h-14 rounded-2xl bg-slate-800/80 flex items-center justify-center mx-auto">
            <Package className="w-7 h-7 text-amber-400" />
          </div>
          <div className="text-base font-semibold text-slate-200">
            {query || filter !== 'all' || locationFilter !== '__ALL__'
              ? 'No matching items found'
              : 'Your inventory is empty'}
          </div>
          <p className="text-xs text-slate-400 max-w-xs mx-auto">
            {query
              ? 'No exact keyword hit — tap "Ask AI" below to let Gemma 4 answer your question (including voice typos or counting questions).'
              : filter === 'needs_review'
                ? 'All imported items have been reviewed!'
                : 'Tap "+ Add" to snap a photo, or use Bulk Import for a batch of photos.'}
          </p>
          {query.trim() && !askLoading && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => void handleAskAi()}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-md"
              >
                <Sparkles className="w-4 h-4" />
                Ask AI: &ldquo;{query.trim()}&rdquo;
              </button>
            </div>
          )}
          {!query && filter === 'all' && locationFilter === '__ALL__' && (
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <Link
                to="/quick-add"
                className="px-4 py-2.5 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm"
              >
                + Quick Add Item
              </Link>
              <Link
                to="/bulk-import"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-800 text-amber-300 font-medium text-sm"
              >
                <Images className="w-4 h-4" />
                Bulk Import Photos
              </Link>
            </div>
          )}
        </div>
      ) : (
        <div
          className={`space-y-3 ${
            selectMode && selectedIds.size > 0 ? 'pb-24' : ''
          }`}
        >
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {selectMode
                ? `${selectedIds.size} of ${visibleItems.length} selected`
                : `${visibleItems.length} ${
                    visibleItems.length === 1 ? 'Item' : 'Items'
                  }`}
            </span>

            {selectMode ? (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      selectedIds.size === visibleItems.length
                        ? new Set()
                        : new Set(visibleItems.map((i) => i.id))
                    )
                  }
                  className="text-xs text-amber-400 hover:underline font-medium"
                >
                  {selectedIds.size === visibleItems.length
                    ? 'Clear selection'
                    : `Select all (${visibleItems.length})`}
                </button>
              </div>
            ) : (
              <Link
                to="/bulk-import"
                className="inline-flex items-center gap-1 text-xs text-amber-400 hover:underline"
              >
                <Images className="w-3.5 h-3.5" />
                Bulk Import
              </Link>
            )}
          </div>

          {/* Adaptive Grid: 1 col on phone, 2 cols on tablet/small laptop, 3 cols on wide laptop */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {visibleItems.map((item) => {
              const firstPhoto = item.attachments.find(
                (a) => a.type === 'photo'
              );
              const manuals = item.attachments.filter(
                (a) => a.type === 'manual'
              );
              const invoices = item.attachments.filter(
                (a) => a.type === 'invoice'
              );
              const isSelected = selectedIds.has(item.id);
              const showUnitCount =
                item.quantity !== 1 ||
                (item.unit && item.unit.toLowerCase() !== 'pcs');

              const cardContent = (
                <div className="flex gap-3.5 items-start min-w-0">
                  {selectMode && (
                    <div className="pt-6 shrink-0">
                      {isSelected ? (
                        <CheckSquare className="w-5 h-5 text-amber-400" />
                      ) : (
                        <Square className="w-5 h-5 text-slate-600" />
                      )}
                    </div>
                  )}

                  {firstPhoto ? (
                    <img
                      src={`/api/attachments/thumb/${encodeURIComponent(
                        firstPhoto.filename
                      )}`}
                      alt={item.name}
                      loading="lazy"
                      className="w-20 h-20 md:w-24 md:h-24 rounded-xl object-cover bg-slate-800 shrink-0"
                    />
                  ) : (
                    <div className="w-20 h-20 md:w-24 md:h-24 rounded-xl bg-slate-800/80 flex items-center justify-center shrink-0">
                      <Package className="w-7 h-7 text-slate-500" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm md:text-base font-semibold text-slate-100 leading-snug line-clamp-2">
                        {item.name}
                      </h3>
                      {/* Quiet read-only count badge only when >1 or custom unit */}
                      {showUnitCount && (
                        <span className="px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-medium text-slate-300 shrink-0">
                          {item.unit && item.unit.toLowerCase() !== 'pcs'
                            ? `${item.quantity} ${item.unit}`
                            : `×${item.quantity}`}
                        </span>
                      )}
                    </div>

                    {/* Prominent Multi-Line Wrapped Location Breadcrumb */}
                    <div className="flex items-start gap-1.5 text-xs text-amber-400 font-medium min-w-0">
                      <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                      <span
                        onClick={(e) => {
                          if (!selectMode && item.location_id) {
                            e.preventDefault();
                            e.stopPropagation();
                            navigate(
                              `/locations?id=${encodeURIComponent(
                                item.location_id
                              )}`
                            );
                          }
                        }}
                        className="whitespace-normal break-words leading-snug hover:underline"
                      >
                        {item.breadcrumb ? (
                          (() => {
                            const parts = item.breadcrumb.split(' > ');
                            if (parts.length <= 1) {
                              return (
                                <span className="font-semibold text-amber-300">
                                  {item.breadcrumb}
                                </span>
                              );
                            }
                            const ancestors = parts.slice(0, -1).join(' › ');
                            const leaf = parts[parts.length - 1];
                            return (
                              <>
                                <span className="text-amber-400/90">
                                  {ancestors} ›{' '}
                                </span>
                                <span className="font-semibold text-amber-200">
                                  {leaf}
                                </span>
                              </>
                            );
                          })()
                        ) : (
                          <span className="text-slate-400">Unassigned</span>
                        )}
                      </span>
                    </div>

                    {item.notes && (
                      <p className="text-xs text-slate-400 line-clamp-1">
                        {item.notes}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadges item={item} compact />
                      {!selectMode && item.needs_review && (
                        <button
                          type="button"
                          onClick={(e) => void handleQuickApprove(e, item)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500 text-slate-950 hover:bg-emerald-400"
                        >
                          <Check className="w-3 h-3" />
                          Approve
                        </button>
                      )}
                    </div>

                    {!selectMode &&
                      (manuals.length > 0 || invoices.length > 0) && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {manuals.map((m) => (
                            <span
                              key={m.filename}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                window.open(
                                  `/api/attachments/file/${encodeURIComponent(
                                    m.filename
                                  )}`,
                                  '_blank'
                                );
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-sky-300"
                            >
                              <FileText className="w-3 h-3" />
                              Manual
                            </span>
                          ))}
                          {invoices.map((inv) => (
                            <span
                              key={inv.filename}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                window.open(
                                  `/api/attachments/file/${encodeURIComponent(
                                    inv.filename
                                  )}`,
                                  '_blank'
                                );
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-emerald-300"
                            >
                              <Receipt className="w-3 h-3" />
                              Invoice
                            </span>
                          ))}
                        </div>
                      )}
                  </div>
                </div>
              );

              if (selectMode) {
                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => toggleSelectId(item.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleSelectId(item.id);
                      }
                    }}
                    className={`block p-3.5 rounded-2xl border cursor-pointer select-none transition min-w-0 ${
                      isSelected
                        ? 'bg-amber-950/25 border-amber-500/70'
                        : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    {cardContent}
                  </div>
                );
              }

              return (
                <Link
                  key={item.id}
                  to={`/items/${encodeURIComponent(item.id)}`}
                  className="block p-3.5 rounded-2xl bg-slate-900 border border-slate-800 hover:border-slate-700 active:scale-[0.995] transition min-w-0"
                >
                  {cardContent}
                </Link>
              );
            })}
          </div>
        </div>
      )}

      {/* Floating Multi-Select Bulk Action Bar */}
      {selectMode && selectedIds.size > 0 && (
        <div className="fixed bottom-16 md:bottom-6 inset-x-0 md:left-60 lg:left-64 z-40 px-3 pb-2 pointer-events-none">
          <div className="pointer-events-auto max-w-2xl mx-auto p-3 rounded-2xl bg-slate-900/95 backdrop-blur-md border border-amber-500/60 shadow-2xl flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-amber-300 px-2">
              {selectedIds.size} selected
            </span>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={bulkRunning}
                onClick={() => void openBulkMoveModal()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs"
              >
                <FolderInput className="w-4 h-4" />
                Move to Place / Box...
              </button>

              <button
                type="button"
                disabled={bulkRunning}
                onClick={() => void handleBulkRefreshKeywords()}
                title="Regenerate EN/IT keywords strictly from each item's current title (fast text-only AI)"
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-amber-200"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Keywords
              </button>

              <button
                type="button"
                disabled={bulkRunning}
                onClick={() => void handleBulkEstimateCost()}
                title="Probe listings & estimate market replacement value"
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-teal-300"
              >
                <Coins className="w-3.5 h-3.5" />
                Est. Cost
              </button>

              <button
                type="button"
                disabled={bulkRunning}
                onClick={() => void handleBulkApprove()}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-emerald-300"
              >
                <Check className="w-3.5 h-3.5" />
                Approve
              </button>

              <button
                type="button"
                disabled={bulkRunning}
                onClick={() => void handleBulkDelete()}
                className="p-2 rounded-xl bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-300"
                title="Delete selected"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Move Modal */}
      {moveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
            <h3 className="text-base font-semibold text-slate-100">
              Move {selectedIds.size} Selected{' '}
              {selectedIds.size === 1 ? 'Item' : 'Items'} to New Location
            </h3>
            <LocationPicker
              locations={allLocations}
              value={bulkTargetLocId}
              onChange={setBulkTargetLocId}
              onLocationCreated={(loc) =>
                setAllLocations((prev) => [...prev, loc])
              }
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setMoveModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={bulkRunning}
                onClick={() => void handleBulkMove()}
                className="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 font-semibold text-xs"
              >
                {bulkRunning ? 'Moving...' : 'Move Items'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScan={(code) => {
          navigate(`/t/${encodeURIComponent(code)}`);
        }}
      />
    </div>
  );
};
