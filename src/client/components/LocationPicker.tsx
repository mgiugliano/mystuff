import React, { useState } from 'react';
import { FolderPlus, MapPin, Sparkles } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { guessLocationIconFromName } from './LocationIcon';
import type { LocationRecord, LocationSuggestion } from '../../shared/types';

interface LocationPickerProps {
  locations: LocationRecord[];
  value: string | null;
  onChange: (locationId: string | null) => void;
  suggestions?: LocationSuggestion[];
  onLocationCreated?: (loc: LocationRecord) => void;
}

export const LocationPicker: React.FC<LocationPickerProps> = ({
  locations,
  value,
  onChange,
  suggestions = [],
  onLocationCreated,
}) => {
  const [creatingQuick, setCreatingQuick] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [quickParent, setQuickParent] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const handleQuickCreate = async () => {
    if (!quickName.trim()) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ location: LocationRecord }>('/api/locations', {
        method: 'POST',
        body: JSON.stringify({
          name: quickName.trim(),
          icon: guessLocationIconFromName(quickName.trim()),
          parent_id: quickParent || null,
        }),
      });
      onLocationCreated?.(res.location);
      onChange(res.location.id);
      setQuickName('');
      setCreatingQuick(false);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {suggestions.length > 0 && (
        <div className="p-3 rounded-xl bg-amber-950/30 border border-amber-500/30 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-amber-300">
            <Sparkles className="w-3.5 h-3.5" />
            Suggested places (similar items already stored here):
          </div>
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((s) => {
              const active = value === s.location.id;
              return (
                <button
                  key={s.location.id}
                  type="button"
                  onClick={() => onChange(s.location.id)}
                  className={`text-left px-3 py-1.5 rounded-xl text-xs border transition ${
                    active
                      ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                      : 'bg-slate-900/90 text-slate-200 border-slate-700 hover:border-amber-500/60'
                  }`}
                >
                  <div className="flex items-center gap-1">
                    <MapPin className="w-3 h-3 shrink-0" />
                    <span>{s.location.breadcrumb}</span>
                  </div>
                  {s.sample_items.length > 0 && (
                    <div
                      className={`text-[10px] mt-0.5 truncate max-w-[240px] ${
                        active ? 'text-slate-800' : 'text-slate-400'
                      }`}
                    >
                      Has: {s.sample_items.join(', ')}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <select
          value={value || ''}
          onChange={(e) => onChange(e.target.value || null)}
          className="flex-1 px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
        >
          <option value="">— Unassigned / Choose room or closet —</option>
          {locations.map((loc) => (
            <option key={loc.id} value={loc.id}>
              {loc.breadcrumb}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => setCreatingQuick((v) => !v)}
          title="Quickly add a new room, closet, or box"
          className="px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
        >
          <FolderPlus className="w-4 h-4 text-amber-400" />
          New Spot
        </button>
      </div>

      {creatingQuick && (
        <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
          <div className="text-xs font-medium text-slate-300">
            Create New Room / Closet / Box
          </div>
          <select
            value={quickParent}
            onChange={(e) => setQuickParent(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200"
          >
            <option value="">(Top-level Room, e.g. Kitchen, Garage)</option>
            {locations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                Inside: {loc.breadcrumb}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <input
              type="text"
              value={quickName}
              onChange={(e) => setQuickName(e.target.value)}
              placeholder="e.g. Gray Closet or Below the Sink"
              className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100"
            />
            <button
              type="button"
              disabled={busy || !quickName.trim()}
              onClick={handleQuickCreate}
              className="px-3 py-2 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs disabled:opacity-50"
            >
              Add
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
