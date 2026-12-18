import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Camera,
  FolderOpen,
  FolderPlus,
  Link2,
  Package,
  Plus,
  QrCode,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  flushOutboxAndSync,
  getLocationsOfflineSafe,
  resolveTagOfflineSafe,
  searchInventoryOfflineSafe,
} from '../db/offline';
import { ScannerModal } from '../components/ScannerModal';
import type { ItemRecord, LocationRecord } from '../../shared/types';

export const TagResolvePage: React.FC = () => {
  const { code } = useParams<{ code?: string }>();
  const navigate = useNavigate();

  const [resolving, setResolving] = useState(Boolean(code));
  const [unassignedCode, setUnassignedCode] = useState<string | null>(null);
  const [offlineUnassigned, setOfflineUnassigned] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(!code);

  // Assignment form options when sticker is unassigned
  const [locations, setLocations] = useState<LocationRecord[]>([]);
  const [items, setItems] = useState<ItemRecord[]>([]);
  const [targetLocId, setTargetLocId] = useState('');
  const [targetItemId, setTargetItemId] = useState('');
  const [newLocName, setNewLocName] = useState('');
  const [newLocParent, setNewLocParent] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!code) {
      setResolving(false);
      setUnassignedCode(null);
      setScannerOpen(true);
      return;
    }

    setResolving(true);
    resolveTagOfflineSafe(code)
      .then(async ({ resolution, offline }) => {
        if (resolution.found) {
          if (resolution.entity_type === 'location' && resolution.location) {
            navigate(
              `/locations?id=${encodeURIComponent(resolution.location.id)}`,
              { replace: true }
            );
            return;
          }
          if (resolution.entity_type === 'item' && resolution.item) {
            navigate(`/items/${encodeURIComponent(resolution.item.id)}`, {
              replace: true,
            });
            return;
          }
        }

        // Unassigned code! Load locations and items so the user can link it in 1 tap
        setUnassignedCode(resolution.code || code);
        setOfflineUnassigned(offline);
        const [locRes, itemRes] = await Promise.all([
          getLocationsOfflineSafe(),
          searchInventoryOfflineSafe({ q: '', filter: 'all' }),
        ]);
        setLocations(locRes.locations);
        setItems(itemRes.items);
      })
      .finally(() => setResolving(false));
  }, [code, navigate]);

  const handleAssignExistingLocation = async () => {
    if (!unassignedCode || !targetLocId) return;
    setBusy(true);
    try {
      await apiFetch('/api/tags/assign', {
        method: 'POST',
        body: JSON.stringify({
          code: unassignedCode,
          entityType: 'location',
          entityId: targetLocId,
        }),
      });
      void flushOutboxAndSync();
      navigate(`/locations?id=${encodeURIComponent(targetLocId)}`, {
        replace: true,
      });
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLocationWithTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unassignedCode || !newLocName.trim()) return;
    setBusy(true);
    try {
      const created = await apiFetch<{ location: LocationRecord }>(
        '/api/locations',
        {
          method: 'POST',
          body: JSON.stringify({
            name: newLocName.trim(),
            parent_id: newLocParent || null,
            tag_codes: [unassignedCode],
          }),
        }
      );
      void flushOutboxAndSync();
      navigate(`/locations?id=${encodeURIComponent(created.location.id)}`, {
        replace: true,
      });
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAssignExistingItem = async () => {
    if (!unassignedCode || !targetItemId) return;
    setBusy(true);
    try {
      await apiFetch('/api/tags/assign', {
        method: 'POST',
        body: JSON.stringify({
          code: unassignedCode,
          entityType: 'item',
          entityId: targetItemId,
        }),
      });
      void flushOutboxAndSync();
      navigate(`/items/${encodeURIComponent(targetItemId)}`, { replace: true });
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (resolving) {
    return (
      <div className="py-16 text-center text-sm text-slate-400">
        Looking up tag <span className="font-mono text-amber-300">{code}</span>...
      </div>
    );
  }

  if (!code || !unassignedCode) {
    return (
      <div className="space-y-4 py-6 text-center">
        <div className="w-16 h-16 rounded-3xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
          <QrCode className="w-8 h-8 text-amber-400" />
        </div>
        <h1 className="text-xl font-bold text-slate-100">
          Scan Closet Sticker or Barcode
        </h1>
        <p className="text-xs text-slate-400 max-w-xs mx-auto">
          Scan any QR sticker on a closet or box to open its contents, or scan an
          unassigned sticker to link it on the spot. (NFC stickers open
          automatically when tapped!)
        </p>
        <button
          type="button"
          onClick={() => setScannerOpen(true)}
          className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-amber-500 text-slate-950 font-bold text-sm"
        >
          <Camera className="w-4 h-4" />
          Open Camera Scanner
        </button>

        <ScannerModal
          open={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onScan={(scanned) => {
            navigate(`/t/${encodeURIComponent(scanned)}`);
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-8">
      <div className="p-4 rounded-2xl bg-amber-950/30 border border-amber-500/40 space-y-1">
        <div className="text-xs text-amber-300 uppercase tracking-wider font-semibold">
          Unassigned Sticker / Code
        </div>
        <div className="text-xl font-mono font-bold text-slate-100">
          {unassignedCode}
        </div>
        <p className="text-xs text-slate-300">
          {offlineUnassigned
            ? 'Your laptop is currently asleep/offline. Wake it to link this new sticker.'
            : 'This code is not linked yet. Choose what you stuck it onto:'}
        </p>
      </div>

      {!offlineUnassigned && (
        <>
          {/* Option 1: Create new Item with this sticker */}
          <Link
            to={`/quick-add?tagCode=${encodeURIComponent(unassignedCode)}`}
            className="flex items-center justify-between p-4 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold"
          >
            <span className="flex items-center gap-2.5 text-sm">
              <Plus className="w-5 h-5" />
              Add a New Item with Sticker {unassignedCode}
            </span>
          </Link>

          {/* Option 2: Link to existing Closet / Box */}
          <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2.5">
            <div className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-amber-400" />
              Link to Existing Room, Closet or Box
            </div>
            <div className="flex gap-2">
              <select
                value={targetLocId}
                onChange={(e) => setTargetLocId(e.target.value)}
                className="flex-1 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              >
                <option value="">Choose location...</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.breadcrumb}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || !targetLocId}
                onClick={handleAssignExistingLocation}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold text-amber-300"
              >
                Link
              </button>
            </div>
          </div>

          {/* Option 3: Create brand-new Closet / Box with this sticker */}
          <form
            onSubmit={handleCreateLocationWithTag}
            className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2.5"
          >
            <div className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <FolderPlus className="w-4 h-4 text-emerald-400" />
              Create New Closet or Box with Sticker {unassignedCode}
            </div>
            <select
              value={newLocParent}
              onChange={(e) => setNewLocParent(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
            >
              <option value="">(Top-level Room)</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  Inside: {l.breadcrumb}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <input
                type="text"
                value={newLocName}
                onChange={(e) => setNewLocName(e.target.value)}
                placeholder="e.g. Moving Box #4 or Gray Closet"
                className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm"
              />
              <button
                type="submit"
                disabled={busy || !newLocName.trim()}
                className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-semibold text-xs disabled:opacity-40"
              >
                Create
              </button>
            </div>
          </form>

          {/* Option 4: Link to existing Item */}
          {items.length > 0 && (
            <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2.5">
              <div className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Package className="w-4 h-4 text-sky-400" />
                Link to Existing Item
              </div>
              <div className="flex gap-2">
                <select
                  value={targetItemId}
                  onChange={(e) => setTargetItemId(e.target.value)}
                  className="flex-1 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm"
                >
                  <option value="">Choose item...</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name} ({it.breadcrumb})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy || !targetItemId}
                  onClick={handleAssignExistingItem}
                  className="inline-flex items-center gap-1 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold text-sky-300"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  Link
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
