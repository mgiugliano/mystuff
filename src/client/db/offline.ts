import Dexie, { type Table } from 'dexie';
import MiniSearch from 'minisearch';
import {
  apiFetch,
  OfflineNetworkError,
  setServerReachable,
} from '../lib/api';
import type {
  AttachmentRef,
  AttachmentType,
  ItemFilterType,
  ItemRecord,
  ItemStatus,
  LocationRecord,
  SyncSnapshot,
  TagResolution,
} from '../../shared/types';

export interface OutboxEntry {
  id?: number;
  createdAt: string;
  kind: 'quick_patch' | 'create_item';
  itemId?: string;
  patchPayload?: {
    name?: string;
    quantityDelta?: number;
    quantity?: number;
    status?: ItemStatus;
    loaned_to?: string | null;
    loaned_at?: string | null;
    loan_note?: string | null;
    location_id?: string | null;
    needs_review?: boolean;
  };
  createPayload?: {
    item: Partial<ItemRecord>;
    pendingFiles: Array<{
      type: AttachmentType;
      base64: string;
      mimeType: string;
      originalName: string;
    }>;
  };
}

class MyStuffOfflineDB extends Dexie {
  locations!: Table<LocationRecord, string>;
  items!: Table<ItemRecord, string>;
  meta!: Table<{ key: string; value: string }, string>;
  outbox!: Table<OutboxEntry, number>;

  constructor() {
    super('MyStuffOfflineDB');
    this.version(1).stores({
      locations: 'id, parent_id, breadcrumb',
      items: 'id, location_id, status, updated_at',
      meta: 'key',
      outbox: '++id, createdAt, kind',
    });
  }
}

export const offlineDb = new MyStuffOfflineDB();

function foldDiacritics(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

let miniSearchIndex: MiniSearch<{
  id: string;
  name: string;
  noun_cloud_text: string;
  notes: string;
  breadcrumb: string;
  vendor: string;
  codes: string;
}> | null = null;

async function rebuildMiniSearch(): Promise<void> {
  const allItems = await offlineDb.items.toArray();
  const ms = new MiniSearch({
    fields: ['name', 'noun_cloud_text', 'notes', 'breadcrumb', 'vendor', 'codes'],
    storeFields: ['id'],
    processTerm: (term) => foldDiacritics(term),
    searchOptions: {
      boost: {
        name: 4,
        codes: 4,
        noun_cloud_text: 3,
        breadcrumb: 1.5,
        notes: 1.2,
      },
      prefix: true,
      fuzzy: 0.2,
    },
  });

  ms.addAll(
    allItems.map((i) => ({
      id: i.id,
      name: i.name,
      noun_cloud_text: (i.noun_cloud || []).join(' '),
      notes: i.notes || '',
      breadcrumb: i.breadcrumb || '',
      vendor: i.purchase_vendor || '',
      codes: [...(i.tag_codes || []), ...(i.product_barcodes || [])].join(' '),
    }))
  );

  miniSearchIndex = ms;
}

type OutboxListener = (count: number) => void;
const outboxListeners = new Set<OutboxListener>();

export function onOutboxChange(cb: OutboxListener): () => void {
  outboxListeners.add(cb);
  void getOutboxCount().then(cb);
  return () => outboxListeners.delete(cb);
}

export async function getOutboxCount(): Promise<number> {
  return offlineDb.outbox.count();
}

async function notifyOutbox(): Promise<void> {
  const c = await getOutboxCount();
  outboxListeners.forEach((cb) => cb(c));
}

export async function getLastSyncedAt(): Promise<string | null> {
  const row = await offlineDb.meta.get('synced_at');
  return row?.value || null;
}

export async function getCachedPublicUrl(): Promise<string> {
  const row = await offlineDb.meta.get('public_url');
  return row?.value || '';
}

export async function flushOutboxAndSync(): Promise<{
  synced: boolean;
  flushed: number;
}> {
  let flushed = 0;
  try {
    const entries = await offlineDb.outbox.orderBy('id').toArray();
    for (const entry of entries) {
      if (entry.kind === 'quick_patch' && entry.itemId && entry.patchPayload) {
        await apiFetch(`/api/items/${encodeURIComponent(entry.itemId)}/quick`, {
          method: 'PATCH',
          body: JSON.stringify(entry.patchPayload),
        });
        await offlineDb.outbox.delete(entry.id!);
        flushed++;
      } else if (entry.kind === 'create_item' && entry.createPayload) {
        const uploadedAttachments: AttachmentRef[] = [
          ...(entry.createPayload.item.attachments || []),
        ];
        for (const pf of entry.createPayload.pendingFiles) {
          const up = await apiFetch<{
            filename: string;
            name: string;
            relativePath: string;
          }>('/api/attachments/upload', {
            method: 'POST',
            body: JSON.stringify({
              base64: pf.base64,
              mimeType: pf.mimeType,
              originalName: pf.originalName,
              prefix: 'itm',
            }),
          });
          uploadedAttachments.push({
            type: pf.type,
            filename: up.filename,
            path: up.relativePath,
            name: pf.originalName,
          });
        }
        await apiFetch('/api/items', {
          method: 'POST',
          body: JSON.stringify({
            ...entry.createPayload.item,
            attachments: uploadedAttachments,
          }),
        });
        await offlineDb.outbox.delete(entry.id!);
        flushed++;
      }
    }

    const snapshot = await apiFetch<SyncSnapshot>('/api/sync/snapshot', {
      timeoutMs: 10000,
    });

    await offlineDb.transaction(
      'rw',
      offlineDb.locations,
      offlineDb.items,
      offlineDb.meta,
      async () => {
        await offlineDb.locations.clear();
        await offlineDb.locations.bulkPut(snapshot.locations);
        await offlineDb.items.clear();
        await offlineDb.items.bulkPut(snapshot.items);
        await offlineDb.meta.put({
          key: 'synced_at',
          value: snapshot.synced_at,
        });
        await offlineDb.meta.put({
          key: 'vault_id',
          value: snapshot.vault_id,
        });
        await offlineDb.meta.put({
          key: 'public_url',
          value: snapshot.public_url || '',
        });
      }
    );

    await rebuildMiniSearch();
    await notifyOutbox();

    // Warm recent photo thumbnails in SW cache asynchronously
    warmRecentThumbnails(snapshot.items, snapshot.locations);

    return { synced: true, flushed };
  } catch (err) {
    if (err instanceof OfflineNetworkError) {
      setServerReachable(false);
    }
    await notifyOutbox();
    return { synced: false, flushed };
  }
}

function warmRecentThumbnails(
  items: ItemRecord[],
  locations: LocationRecord[]
): void {
  const urls: string[] = [];
  for (const item of items.slice(0, 60)) {
    const firstPhoto = item.attachments.find((a) => a.type === 'photo');
    if (firstPhoto) {
      urls.push(`/api/attachments/thumb/${encodeURIComponent(firstPhoto.filename)}`);
    }
  }
  for (const loc of locations.slice(0, 40)) {
    if (loc.photos?.[0]) {
      urls.push(`/api/attachments/thumb/${encodeURIComponent(loc.photos[0])}`);
    }
  }
  // Fire low-priority background fetches so Service Worker caches thumbnails for offline use
  setTimeout(() => {
    for (const u of urls.slice(0, 40)) {
      fetch(u, { credentials: 'same-origin' }).catch(() => {});
    }
  }, 600);
}

function passesOfflineFilter(
  item: ItemRecord,
  filter: ItemFilterType
): boolean {
  if (filter === 'needs_review') return Boolean(item.needs_review);
  if (filter === 'lent_out') return item.status === 'lent_out';
  if (filter === 'low_stock') {
    return (
      item.min_quantity !== null &&
      item.quantity <= item.min_quantity &&
      item.status !== 'disposed'
    );
  }
  if (filter === 'warranty_expiring') {
    if (!item.warranty_until) return false;
    const days =
      (new Date(item.warranty_until).getTime() - Date.now()) /
      (1000 * 60 * 60 * 24);
    return days >= -30 && days <= 90;
  }
  return true;
}

export async function searchInventoryOfflineSafe(params: {
  q: string;
  filter: ItemFilterType;
}): Promise<{
  items: ItemRecord[];
  matchedLocations: LocationRecord[];
  offline: boolean;
  usedSemantic?: boolean;
}> {
  try {
    const qs = new URLSearchParams();
    if (params.q.trim()) qs.set('q', params.q.trim());
    if (params.filter !== 'all') qs.set('filter', params.filter);
    const data = await apiFetch<{
      items: ItemRecord[];
      matchedLocations: LocationRecord[];
      usedSemantic?: boolean;
    }>(`/api/items?${qs.toString()}`);
    return { ...data, offline: false };
  } catch (err) {
    if (!(err instanceof OfflineNetworkError)) throw err;

    // Offline fallback using IndexedDB + MiniSearch over EN+IT noun_cloud
    if (!miniSearchIndex) {
      await rebuildMiniSearch();
    }
    const allItems = await offlineDb.items.toArray();
    const itemMap = new Map(allItems.map((i) => [i.id, i]));
    const q = params.q.trim();

    let results: ItemRecord[];
    let matchedLocations: LocationRecord[] = [];

    if (!q) {
      results = allItems
        .filter((i) => passesOfflineFilter(i, params.filter))
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    } else {
      const hits = miniSearchIndex!.search(q);
      results = hits
        .map((h) => itemMap.get(String(h.id)))
        .filter(
          (i): i is ItemRecord =>
            Boolean(i) && passesOfflineFilter(i!, params.filter)
        );

      const foldedQ = foldDiacritics(q);
      const allLocs = await offlineDb.locations.toArray();
      matchedLocations = allLocs
        .filter((l) =>
          foldDiacritics(
            `${l.breadcrumb} ${l.description} ${l.notes} ${(l.tag_codes || []).join(' ')}`
          ).includes(foldedQ)
        )
        .slice(0, 8);
    }

    return {
      items: results,
      matchedLocations,
      offline: true,
    };
  }
}

export async function getLocationsOfflineSafe(): Promise<{
  locations: LocationRecord[];
  offline: boolean;
}> {
  try {
    const res = await apiFetch<{ locations: LocationRecord[] }>('/api/locations');
    await offlineDb.locations.bulkPut(res.locations);
    return { locations: res.locations, offline: false };
  } catch (err) {
    if (!(err instanceof OfflineNetworkError)) throw err;
    const locations = await offlineDb.locations.orderBy('breadcrumb').toArray();
    return { locations, offline: true };
  }
}

export async function getLocationDetailOfflineSafe(id: string): Promise<{
  location: LocationRecord;
  children: LocationRecord[];
  directItems: ItemRecord[];
  recursiveItems: ItemRecord[];
  offline: boolean;
}> {
  try {
    const res = await apiFetch<{
      location: LocationRecord;
      children: LocationRecord[];
      directItems: ItemRecord[];
      recursiveItems: ItemRecord[];
    }>(`/api/locations/${encodeURIComponent(id)}`);
    return { ...res, offline: false };
  } catch (err) {
    if (!(err instanceof OfflineNetworkError)) throw err;
    const allLocs = await offlineDb.locations.toArray();
    const location = allLocs.find((l) => l.id === id);
    if (!location) throw new Error('Location not cached offline');

    const children = allLocs.filter((l) => l.parent_id === id);
    const subtree = new Set<string>();
    const walk = (curr: string) => {
      if (subtree.has(curr)) return;
      subtree.add(curr);
      for (const l of allLocs) {
        if (l.parent_id === curr) walk(l.id);
      }
    };
    walk(id);

    const allItems = await offlineDb.items.toArray();
    return {
      location,
      children,
      directItems: allItems.filter((i) => i.location_id === id),
      recursiveItems: allItems.filter(
        (i) => i.location_id && subtree.has(i.location_id)
      ),
      offline: true,
    };
  }
}

export async function getItemOfflineSafe(id: string): Promise<{
  item: ItemRecord;
  offline: boolean;
}> {
  try {
    const res = await apiFetch<{ item: ItemRecord }>(
      `/api/items/${encodeURIComponent(id)}`
    );
    await offlineDb.items.put(res.item);
    return { item: res.item, offline: false };
  } catch (err) {
    if (!(err instanceof OfflineNetworkError)) throw err;
    const item = await offlineDb.items.get(id);
    if (!item) throw new Error('Item not found in offline cache');
    return { item, offline: true };
  }
}

export async function resolveTagOfflineSafe(code: string): Promise<{
  resolution: TagResolution;
  offline: boolean;
}> {
  try {
    const resolution = await apiFetch<TagResolution>(
      `/api/tags/resolve/${encodeURIComponent(code)}`
    );
    return { resolution, offline: false };
  } catch (err) {
    if (!(err instanceof OfflineNetworkError)) throw err;
    const upper = code.toUpperCase();
    const allLocs = await offlineDb.locations.toArray();
    const matchedLoc = allLocs.find(
      (l) =>
        l.id.toUpperCase() === upper ||
        (l.tag_codes || []).some((t) => t.toUpperCase() === upper)
    );

    if (matchedLoc) {
      const detail = await getLocationDetailOfflineSafe(matchedLoc.id);
      return {
        offline: true,
        resolution: {
          found: true,
          code,
          code_kind: 'tag',
          entity_type: 'location',
          location: matchedLoc,
          location_items: detail.recursiveItems,
        },
      };
    }

    const allItems = await offlineDb.items.toArray();
    const matchedItem = allItems.find(
      (i) =>
        i.id.toUpperCase() === upper ||
        (i.tag_codes || []).some((t) => t.toUpperCase() === upper) ||
        (i.product_barcodes || []).some((b) => b.toUpperCase() === upper)
    );

    if (matchedItem) {
      return {
        offline: true,
        resolution: {
          found: true,
          code,
          code_kind: 'tag',
          entity_type: 'item',
          item: matchedItem,
        },
      };
    }

    return {
      offline: true,
      resolution: { found: false, code },
    };
  }
}

export async function quickPatchItemOfflineSafe(
  itemId: string,
  patch: NonNullable<OutboxEntry['patchPayload']>
): Promise<{ item: ItemRecord; queuedOffline: boolean }> {
  try {
    const res = await apiFetch<{ item: ItemRecord }>(
      `/api/items/${encodeURIComponent(itemId)}/quick`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
    await offlineDb.items.put(res.item);
    return { item: res.item, queuedOffline: false };
  } catch (err) {
    if (!(err instanceof OfflineNetworkError)) throw err;
    const cached = await offlineDb.items.get(itemId);
    if (!cached) throw err;

    const nextQty =
      patch.quantity !== undefined
        ? Math.max(0, patch.quantity)
        : patch.quantityDelta !== undefined
          ? Math.max(0, cached.quantity + patch.quantityDelta)
          : cached.quantity;

    const nextStatus = patch.status || cached.status;
    const optimistic: ItemRecord = {
      ...cached,
      quantity: nextQty,
      status: nextStatus,
      loaned_to:
        nextStatus !== 'lent_out'
          ? null
          : patch.loaned_to !== undefined
            ? patch.loaned_to
            : cached.loaned_to,
      loaned_at:
        nextStatus !== 'lent_out'
          ? null
          : patch.loaned_at || cached.loaned_at || new Date().toISOString().slice(0, 10),
      loan_note:
        nextStatus !== 'lent_out'
          ? null
          : patch.loan_note !== undefined
            ? patch.loan_note
            : cached.loan_note,
      location_id:
        patch.location_id !== undefined ? patch.location_id : cached.location_id,
      updated_at: new Date().toISOString(),
    };

    await offlineDb.items.put(optimistic);
    await offlineDb.outbox.add({
      createdAt: new Date().toISOString(),
      kind: 'quick_patch',
      itemId,
      patchPayload: patch,
    });
    await rebuildMiniSearch();
    await notifyOutbox();

    return { item: optimistic, queuedOffline: true };
  }
}

export async function queueCreateItemOffline(
  item: Partial<ItemRecord>,
  pendingFiles: NonNullable<OutboxEntry['createPayload']>['pendingFiles']
): Promise<ItemRecord> {
  const tempId =
    item.id || `itm_${Math.random().toString(36).slice(2, 10)}`;
  const loc = item.location_id
    ? await offlineDb.locations.get(item.location_id)
    : undefined;
  const now = new Date().toISOString();

  const optimistic: ItemRecord = {
    id: tempId,
    name: item.name || 'Queued Offline Item',
    location_id: item.location_id || null,
    breadcrumb: loc?.breadcrumb || 'Unassigned',
    status: item.status || 'available',
    loaned_to: item.loaned_to || null,
    loaned_at: item.loaned_at || null,
    loan_note: item.loan_note || null,
    quantity: item.quantity ?? 1,
    unit: item.unit || 'pcs',
    min_quantity: item.min_quantity ?? null,
    tag_codes: item.tag_codes || [],
    product_barcodes: item.product_barcodes || [],
    noun_cloud: item.noun_cloud || [],
    purchase_vendor: item.purchase_vendor || null,
    purchase_price: item.purchase_price ?? null,
    purchase_currency: item.purchase_currency || 'EUR',
    purchase_date: item.purchase_date || null,
    estimated_price: item.estimated_price ?? null,
    price_source: item.price_source || null,
    warranty_until: item.warranty_until || null,
    needs_review: Boolean(item.needs_review),
    attachments: [],
    notes: item.notes || '',
    created_at: now,
    updated_at: now,
  };

  await offlineDb.items.put(optimistic);
  await offlineDb.outbox.add({
    createdAt: now,
    kind: 'create_item',
    createPayload: {
      item: { ...item, id: tempId },
      pendingFiles,
    },
  });
  await rebuildMiniSearch();
  await notifyOutbox();
  return optimistic;
}
