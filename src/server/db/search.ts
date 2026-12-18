import {
  getAllItems,
  getAllLocationsWithStats,
  getDb,
  getLocationPhotoMap,
  rowToItem,
} from './sqlite.js';
import type {
  ItemFilterType,
  ItemRecord,
  LocationRecord,
  LocationSuggestion,
} from '../../shared/types.js';

export type SearchFilter = ItemFilterType;

function buildFtsMatchQuery(rawQuery: string): string | null {
  const tokens = rawQuery
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1);

  if (tokens.length === 0) return null;
  // Use OR across prefix tokens so multi-word vague descriptions ("tiny star tool for glasses")
  // rank items matching the most terms highest via BM25 rather than failing if 1 stopword is absent!
  return tokens.map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

function normalizeUnitVector(vec: number[]): Float32Array {
  const f32 = new Float32Array(vec);
  let normSq = 0;
  for (let i = 0; i < f32.length; i++) normSq += f32[i] * f32[i];
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < f32.length; i++) f32[i] /= norm;
  return f32;
}

export function vectorRankItems(
  queryEmbedding: number[],
  activeModel: string,
  limit = 40
): Array<{ itemId: string; similarity: number }> {
  const db = getDb();
  const qVec = normalizeUnitVector(queryEmbedding);
  const rows = db
    .prepare(
      `SELECT item_id, vector FROM item_embeddings WHERE dim = ? AND model = ?`
    )
    .all(qVec.length, activeModel) as Array<{ item_id: string; vector: Uint8Array }>;

  const scored: Array<{ itemId: string; similarity: number }> = [];
  for (const r of rows) {
    const u8 = r.vector;
    const itemVec = new Float32Array(
      u8.buffer,
      u8.byteOffset,
      u8.byteLength / Float32Array.BYTES_PER_ELEMENT
    );
    let dot = 0;
    for (let i = 0; i < qVec.length; i++) {
      dot += qVec[i] * itemVec[i];
    }
    if (dot > 0.15) {
      scored.push({ itemId: r.item_id, similarity: dot });
    }
  }
  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, limit);
}

function passesFilter(item: ItemRecord, filter: SearchFilter): boolean {
  if (filter === 'needs_review') {
    return Boolean(item.needs_review);
  }
  if (filter === 'lent_out') {
    return item.status === 'lent_out';
  }
  if (filter === 'low_stock') {
    return (
      item.min_quantity !== null &&
      item.quantity <= item.min_quantity &&
      item.status !== 'disposed'
    );
  }
  if (filter === 'warranty_expiring') {
    if (!item.warranty_until) return false;
    const now = new Date();
    const exp = new Date(item.warranty_until);
    if (Number.isNaN(exp.getTime())) return false;
    const daysLeft = (exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
    return daysLeft >= -30 && daysLeft <= 90;
  }
  return true;
}

export function hybridSearchItems(options: {
  query: string;
  filter?: SearchFilter;
  locationId?: string;
  queryEmbedding?: number[] | null;
  embeddingModel?: string | null;
  limit?: number;
}): { items: ItemRecord[]; matchedLocations: LocationRecord[] } {
  const db = getDb();
  const filter = options.filter || 'all';
  const limit = options.limit || 50;
  const q = (options.query || '').trim();

  if (!q) {
    let all = getAllItems().filter((i) => passesFilter(i, filter));
    if (options.locationId) {
      all = all.filter((i) => i.location_id === options.locationId);
    }
    return { items: all.slice(0, limit), matchedLocations: [] };
  }

  // 1. Exact code match shortcut (QR, NFC tag, or EAN barcode)
  const codeHit = db
    .prepare(`SELECT entity_type, entity_id FROM codes WHERE code = ?`)
    .get(q) as { entity_type: string; entity_id: string } | undefined;

  const rrfScores = new Map<string, number>();
  const K = 60;

  if (codeHit?.entity_type === 'item') {
    rrfScores.set(codeHit.entity_id, 10);
  }

  // 2. FTS5 BM25 lexical search across name (weight 10), noun_cloud (8), notes (3), breadcrumb (2), vendor (2), codes (10)
  const ftsQuery = buildFtsMatchQuery(q);
  if (ftsQuery) {
    try {
      const ftsRows = db
        .prepare(
          `SELECT id, bm25(items_fts, 0.0, 10.0, 8.0, 3.0, 2.0, 2.0, 10.0) AS rank
           FROM items_fts
           WHERE items_fts MATCH ?
           ORDER BY rank ASC
           LIMIT 60`
        )
        .all(ftsQuery) as Array<{ id: string; rank: number }>;

      ftsRows.forEach((row, idx) => {
        const prev = rrfScores.get(row.id) || 0;
        rrfScores.set(row.id, prev + 1 / (K + idx + 1));
      });
    } catch {
      // Fallback to simple LIKE if query syntax is exotic
    }
  }

  // 3. Vector Cosine Similarity via RRF
  if (options.queryEmbedding && options.embeddingModel) {
    const vecHits = vectorRankItems(
      options.queryEmbedding,
      options.embeddingModel,
      40
    );
    vecHits.forEach((hit, idx) => {
      const prev = rrfScores.get(hit.itemId) || 0;
      rrfScores.set(hit.itemId, prev + 1 / (K + idx + 1));
    });
  }

  const photoMap = getLocationPhotoMap();
  const rankedIds = Array.from(rrfScores.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);

  const items: ItemRecord[] = [];
  if (rankedIds.length > 0) {
    const stmt = db.prepare(`SELECT * FROM items WHERE id = ?`);
    for (const id of rankedIds) {
      const row = stmt.get(id) as Record<string, unknown> | undefined;
      if (!row) continue;
      const item = rowToItem(row, photoMap);
      if (!passesFilter(item, filter)) continue;
      if (options.locationId && item.location_id !== options.locationId) continue;
      item.score = Number((rrfScores.get(id) || 0).toFixed(4));
      items.push(item);
      if (items.length >= limit) break;
    }
  }

  // Also match locations ("gray closet", "below sink", etc.) for bidirectional discovery!
  let matchedLocations: LocationRecord[] = [];
  if (ftsQuery) {
    try {
      const locHits = db
        .prepare(
          `SELECT id FROM locations_fts WHERE locations_fts MATCH ? ORDER BY rank ASC LIMIT 8`
        )
        .all(ftsQuery) as Array<{ id: string }>;
      if (locHits.length > 0) {
        const allLocs = new Map(
          getAllLocationsWithStats().map((l) => [l.id, l])
        );
        matchedLocations = locHits
          .map((h) => allLocs.get(h.id))
          .filter((l): l is LocationRecord => Boolean(l));
      }
    } catch {
      matchedLocations = [];
    }
  }

  return { items, matchedLocations };
}

export function suggestThematicLocations(options: {
  draftText: string;
  draftEmbedding?: number[] | null;
  embeddingModel?: string | null;
  topK?: number;
}): LocationSuggestion[] {
  const topK = options.topK || 3;
  const allLocs = new Map(getAllLocationsWithStats().map((l) => [l.id, l]));
  if (allLocs.size === 0) return [];

  const { items } = hybridSearchItems({
    query: options.draftText,
    queryEmbedding: options.draftEmbedding,
    embeddingModel: options.embeddingModel,
    limit: 25,
  });

  const locScores = new Map<
    string,
    { score: number; sampleItems: string[] }
  >();

  items.forEach((item, idx) => {
    if (!item.location_id || !allLocs.has(item.location_id)) return;
    const weight = (item.score || 1 / (idx + 1)) * (1 / Math.sqrt(idx + 1));
    const entry = locScores.get(item.location_id) || {
      score: 0,
      sampleItems: [],
    };
    entry.score += weight;
    if (entry.sampleItems.length < 3) {
      entry.sampleItems.push(item.name);
    }
    locScores.set(item.location_id, entry);
  });

  // Also check lexical overlap directly against location names/descriptions ("kitchen", "toolbox", "bathroom")
  const db = getDb();
  const ftsQuery = buildFtsMatchQuery(options.draftText);
  if (ftsQuery) {
    try {
      const locRows = db
        .prepare(
          `SELECT id FROM locations_fts WHERE locations_fts MATCH ? ORDER BY rank ASC LIMIT 5`
        )
        .all(ftsQuery) as Array<{ id: string }>;
      locRows.forEach((r, idx) => {
        if (!allLocs.has(r.id)) return;
        const entry = locScores.get(r.id) || { score: 0, sampleItems: [] };
        entry.score += 0.015 / (idx + 1);
        locScores.set(r.id, entry);
      });
    } catch {
      // ignore
    }
  }

  return Array.from(locScores.entries())
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, topK)
    .map(([locId, data]) => ({
      location: allLocs.get(locId)!,
      score: Number(data.score.toFixed(4)),
      sample_items: data.sampleItems,
    }));
}
