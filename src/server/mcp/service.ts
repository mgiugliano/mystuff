import { getConfig } from '../config.js';
import {
  getAllItems,
  getAllLocationsWithStats,
  getDbStats,
  getDescendantLocationIds,
  getItemById,
  getLocationById,
} from '../db/sqlite.js';
import {
  hybridSearchItems,
  type SearchFilter,
} from '../db/search.js';
import { generateId } from '../vault/markdown.js';
import {
  saveItemAndSyncVault,
  saveLocationAndSyncVault,
} from '../vault/sync.js';
import {
  reviseKeywordsFromTitleWithAI,
  tryEmbedSingleItem,
} from '../ai/types.js';
import type {
  ItemRecord,
  ItemStatus,
  LocationIconKey,
  LocationRecord,
} from '../../shared/types.js';

const VALID_ICONS = new Set<LocationIconKey>([
  'folder',
  'house',
  'room',
  'closet',
  'bedside',
  'drawers',
  'shelf',
  'box',
  'bin',
  'toolbox',
  'kitchen',
  'bathroom',
  'bedroom',
  'living',
  'garage',
  'bag',
]);

function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function normalizeBreadcrumb(s: string): string {
  return s
    .split(/\s*(?:>|\/|->|›|»)\s*/g)
    .map((part) => normalizeText(part))
    .filter(Boolean)
    .join(' > ');
}

function tokenize(s: string): string[] {
  return normalizeText(s)
    .replace(/[^\p{L}\p{N}\s_-]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function inferIconFromName(name: string): LocationIconKey {
  const n = normalizeText(name);
  if (/\b(house|home|casa|appartamento|apartment)\b/.test(n)) return 'house';
  if (/\b(closet|wardrobe|armadio|guardaroba|cabinet)\b/.test(n)) return 'closet';
  if (/\b(bedside|nightstand|comodino)\b/.test(n)) return 'bedside';
  if (/\b(drawer|drawers|cassettiera|cassetto)\b/.test(n)) return 'drawers';
  if (/\b(shelf|shelves|scaffale|mensola|bookcase|libreria)\b/.test(n))
    return 'shelf';
  if (/\b(toolbox|attrezzi|utensili)\b/.test(n)) return 'toolbox';
  if (/\b(bin|tote|cesta|contenitore)\b/.test(n)) return 'bin';
  if (/\b(box|scatola|cartone|crate)\b/.test(n)) return 'box';
  if (/\b(bag|backpack|zaino|borsa|valigia|suitcase)\b/.test(n)) return 'bag';
  if (/\b(kitchen|cucina|pantry|dispensa)\b/.test(n)) return 'kitchen';
  if (/\b(bath|bathroom|bagno)\b/.test(n)) return 'bathroom';
  if (/\b(bedroom|camera)\b/.test(n)) return 'bedroom';
  if (/\b(living|salotto|soggiorno|lounge)\b/.test(n)) return 'living';
  if (/\b(garage|basement|cantina|attic|soffitta|shed)\b/.test(n)) return 'garage';
  if (/\b(room|study|studio|office|ufficio|stanza|hallway|ingresso)\b/.test(n))
    return 'room';
  return 'folder';
}

function buildItemDeepLink(item: ItemRecord): string {
  const cfg = getConfig();
  const base = (cfg.publicUrl || `http://${cfg.host}:${cfg.port}`).replace(
    /\/+$/,
    ''
  );
  return `${base}/items/${encodeURIComponent(item.id)}`;
}

export type LocationResolution =
  | { status: 'unassigned' }
  | { status: 'found'; location: LocationRecord }
  | { status: 'ambiguous'; candidates: LocationRecord[] }
  | { status: 'not_found' };

export function resolveLocationQuery(
  rawQuery: string | null | undefined,
  allLocations?: LocationRecord[]
): LocationResolution {
  if (rawQuery === null || rawQuery === undefined) {
    return { status: 'unassigned' };
  }
  const q = rawQuery.trim();
  if (!q || /^(unassigned|none|null|nowhere|nessuno)$/i.test(q)) {
    return { status: 'unassigned' };
  }

  const locs = allLocations || getAllLocationsWithStats();

  // 1. Exact ID or tag code
  const byIdOrTag = locs.find(
    (l) =>
      l.id.toLowerCase() === q.toLowerCase() ||
      l.tag_codes.some((t) => t.toLowerCase() === q.toLowerCase())
  );
  if (byIdOrTag) return { status: 'found', location: byIdOrTag };

  const normBreadcrumbQ = normalizeBreadcrumb(q);
  const normQ = normalizeText(q);

  // 2. Exact normalized breadcrumb
  const exactBc = locs.filter(
    (l) => normalizeBreadcrumb(l.breadcrumb) === normBreadcrumbQ
  );
  if (exactBc.length === 1) return { status: 'found', location: exactBc[0] };
  if (exactBc.length > 1) return { status: 'ambiguous', candidates: exactBc };

  // 3. Exact leaf name match (or trailing breadcrumb suffix match like "Closet > Box 2")
  if (normBreadcrumbQ.includes(' > ')) {
    const suffixMatches = locs.filter((l) =>
      normalizeBreadcrumb(l.breadcrumb).endsWith(` > ${normBreadcrumbQ}`)
    );
    if (suffixMatches.length === 1) {
      return { status: 'found', location: suffixMatches[0] };
    }
    if (suffixMatches.length > 1) {
      return { status: 'ambiguous', candidates: suffixMatches };
    }
  }

  const exactLeaf = locs.filter((l) => normalizeText(l.name) === normQ);
  if (exactLeaf.length === 1) return { status: 'found', location: exactLeaf[0] };
  if (exactLeaf.length > 1) {
    return { status: 'ambiguous', candidates: exactLeaf };
  }

  // 4. Token containment across breadcrumb / name
  const qTokens = tokenize(q);
  if (qTokens.length > 0) {
    const scored = locs
      .map((loc) => {
        const bcNorm = normalizeText(loc.breadcrumb);
        const leafNorm = normalizeText(loc.name);
        let matched = 0;
        let leafHits = 0;
        for (const tok of qTokens) {
          if (bcNorm.includes(tok)) matched++;
          if (leafNorm.includes(tok)) leafHits++;
        }
        return {
          loc,
          matched,
          leafHits,
          ratio: matched / qTokens.length,
        };
      })
      .filter((x) => x.matched === qTokens.length);

    if (scored.length === 1) {
      return { status: 'found', location: scored[0].loc };
    }
    if (scored.length > 1) {
      // Check if exactly one has all tokens in its leaf name
      const leafExactTokens = scored.filter(
        (x) => x.leafHits === qTokens.length
      );
      if (leafExactTokens.length === 1) {
        return { status: 'found', location: leafExactTokens[0].loc };
      }
      return {
        status: 'ambiguous',
        candidates: scored.slice(0, 8).map((s) => s.loc),
      };
    }
  }

  return { status: 'not_found' };
}

function ensureLocationPathExists(rawPath: string): LocationRecord {
  const parts = rawPath
    .split(/\s*(?:>|\/|->|›|»)\s*/g)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new Error('Cannot create location from an empty name');
  }

  let parentId: string | null = null;
  let currentLoc: LocationRecord | null = null;

  for (const seg of parts) {
    const allLocs = getAllLocationsWithStats();
    const existingChild = allLocs.find(
      (l) =>
        (l.parent_id || null) === parentId &&
        normalizeText(l.name) === normalizeText(seg)
    );
    if (existingChild) {
      currentLoc = existingChild;
      parentId = existingChild.id;
      continue;
    }

    // If first segment and parentId is null, check if unique existing location anywhere matches seg
    if (parentId === null && parts.length > 1) {
      const anyMatch = resolveLocationQuery(seg, allLocs);
      if (anyMatch.status === 'found') {
        currentLoc = anyMatch.location;
        parentId = anyMatch.location.id;
        continue;
      }
    }

    const now = new Date().toISOString();
    const created = saveLocationAndSyncVault({
      id: generateId('loc'),
      name: seg,
      icon: inferIconFromName(seg),
      parent_id: parentId,
      breadcrumb: seg,
      description: '',
      notes: '',
      tag_codes: [],
      photos: [],
      created_at: now,
      updated_at: now,
    });
    currentLoc = created;
    parentId = created.id;
  }

  return currentLoc!;
}

export type ItemResolution =
  | { status: 'found'; item: ItemRecord }
  | { status: 'ambiguous'; candidates: ItemRecord[] }
  | { status: 'not_found' };

export function resolveItemQuery(
  rawQuery: string,
  allItems?: ItemRecord[]
): ItemResolution {
  const q = rawQuery.trim();
  if (!q) return { status: 'not_found' };

  const items = allItems || getAllItems();

  // 1. Exact ID, QR tag code, or product barcode
  const byCodeOrId = items.find(
    (it) =>
      it.id.toLowerCase() === q.toLowerCase() ||
      it.tag_codes.some((t) => t.toLowerCase() === q.toLowerCase()) ||
      it.product_barcodes.some((b) => b.toLowerCase() === q.toLowerCase())
  );
  if (byCodeOrId) return { status: 'found', item: byCodeOrId };

  const normQ = normalizeText(q);

  // 2. Exact case/accent-insensitive title match
  const exactName = items.filter((it) => normalizeText(it.name) === normQ);
  if (exactName.length === 1) return { status: 'found', item: exactName[0] };
  if (exactName.length > 1) {
    return { status: 'ambiguous', candidates: exactName.slice(0, 8) };
  }

  // 3. All query tokens present in item title
  const qTokens = tokenize(q);
  if (qTokens.length > 0) {
    const titleTokenMatches = items.filter((it) => {
      const normTitle = normalizeText(it.name);
      return qTokens.every((tok) => normTitle.includes(tok));
    });
    if (titleTokenMatches.length === 1) {
      return { status: 'found', item: titleTokenMatches[0] };
    }
    if (titleTokenMatches.length > 1) {
      return {
        status: 'ambiguous',
        candidates: titleTokenMatches.slice(0, 8),
      };
    }

    // 4. Check bilingual noun_cloud + FTS5 hybrid search for strong synonym match
    // (e.g. querying "saldatore" when item title is "Pinecil V2 Soldering Iron")
    const nounMatches = items.filter((it) => {
      const hay = normalizeText(`${it.name} ${it.noun_cloud.join(' ')}`);
      return qTokens.every((tok) => hay.includes(tok));
    });
    if (nounMatches.length === 1) {
      return { status: 'found', item: nounMatches[0] };
    }
    if (nounMatches.length > 1) {
      return {
        status: 'ambiguous',
        candidates: nounMatches.slice(0, 8),
      };
    }
  }

  return { status: 'not_found' };
}

function summarizeItemForAgent(it: ItemRecord) {
  return {
    id: it.id,
    name: it.name,
    location_id: it.location_id,
    stored_in: it.breadcrumb || 'Unassigned',
    status: it.status,
    loaned_to: it.loaned_to,
    loaned_at: it.loaned_at,
    loan_note: it.loan_note,
    quantity: it.quantity,
    unit: it.unit,
    notes: it.notes,
    tag_codes: it.tag_codes,
    product_barcodes: it.product_barcodes,
    purchase_price: it.purchase_price,
    estimated_price: it.estimated_price,
    currency: it.purchase_currency,
    needs_review: it.needs_review,
    url: buildItemDeepLink(it),
  };
}

export async function toolWhereIsItem(params: {
  query: string;
  location?: string;
  filter?: SearchFilter;
  limit?: number;
}) {
  const limit = Math.min(Math.max(params.limit || 25, 1), 500);
  let locationFilterIds: Set<string> | null = null;
  let resolvedLocationBreadcrumb: string | null = null;

  if (params.location && params.location.trim()) {
    const locRes = resolveLocationQuery(params.location);
    if (locRes.status === 'found') {
      resolvedLocationBreadcrumb = locRes.location.breadcrumb;
      locationFilterIds = new Set(getDescendantLocationIds(locRes.location.id));
    }
  }

  const { items, matchedLocations } = hybridSearchItems({
    query: params.query,
    filter: params.filter || 'all',
    limit: locationFilterIds ? 500 : limit,
  });

  const filtered = locationFilterIds
    ? items
        .filter((i) => i.location_id && locationFilterIds!.has(i.location_id))
        .slice(0, limit)
    : items.slice(0, limit);

  const lines: string[] = [];
  if (filtered.length === 0) {
    lines.push(
      `No matching items found for "${params.query}"${
        resolvedLocationBreadcrumb ? ` inside ${resolvedLocationBreadcrumb}` : ''
      }.`
    );
  } else {
    lines.push(
      `Found ${filtered.length} matching ${
        filtered.length === 1 ? 'item' : 'items'
      } for "${params.query}":`
    );
    for (const it of filtered) {
      const statusPart =
        it.status === 'lent_out'
          ? ` [LENT OUT to ${it.loaned_to || 'someone'}${
              it.loaned_at ? ` since ${it.loaned_at}` : ''
            }]`
          : it.status !== 'available'
            ? ` [${it.status.toUpperCase()}]`
            : '';
      const qtyPart =
        it.quantity !== 1 || (it.unit && it.unit !== 'pcs')
          ? ` (${it.quantity} ${it.unit})`
          : '';
      lines.push(
        `- **${it.name}**${qtyPart} → **${
          it.breadcrumb || 'Unassigned'
        }**${statusPart} (id: \`${it.id}\`)`
      );
    }
  }

  if (matchedLocations.length > 0) {
    lines.push(
      `\nMatching storage locations: ${matchedLocations
        .map((l) => `${l.breadcrumb} (\`${l.id}\`)`)
        .join(', ')}`
    );
  }

  return {
    text: lines.join('\n'),
    data: {
      query: params.query,
      count: filtered.length,
      items: filtered.map(summarizeItemForAgent),
      matchedLocations: matchedLocations.map((l) => ({
        id: l.id,
        name: l.name,
        breadcrumb: l.breadcrumb,
        icon: l.icon || 'folder',
      })),
    },
  };
}

export async function toolPlaceItemsInLocation(params: {
  items: string[];
  location: string | null;
  create_items_if_missing?: boolean;
  create_location_if_missing?: boolean;
  enrich_new_items_with_ai?: boolean;
  notes?: string;
}) {
  const createItems = params.create_items_if_missing ?? true;
  const createLocation = params.create_location_if_missing ?? false;
  const enrichWithAi = params.enrich_new_items_with_ai ?? true;

  // 1. Resolve target location
  let targetLocation: LocationRecord | null = null;
  let createdLocation = false;
  const locRes = resolveLocationQuery(params.location);

  if (locRes.status === 'ambiguous') {
    const cands = locRes.candidates.map((c) => ({
      id: c.id,
      name: c.name,
      breadcrumb: c.breadcrumb,
    }));
    return {
      text:
        `Target location "${params.location}" is ambiguous. Please confirm which one you mean:\n` +
        cands.map((c) => `- **${c.breadcrumb}** (id: \`${c.id}\`)`).join('\n'),
      data: {
        ok: false,
        reason: 'ambiguous_location',
        candidates: cands,
      },
    };
  }

  if (locRes.status === 'not_found') {
    if (createLocation && params.location && params.location.trim()) {
      targetLocation = ensureLocationPathExists(params.location.trim());
      createdLocation = true;
    } else {
      const allLocs = getAllLocationsWithStats();
      return {
        text:
          `Location "${params.location}" was not found in the vault. ` +
          `Either pass \`create_location_if_missing: true\` to create it, or pick an existing location (${allLocs.length} locations available).`,
        data: {
          ok: false,
          reason: 'location_not_found',
          requestedLocation: params.location,
        },
      };
    }
  } else if (locRes.status === 'found') {
    targetLocation = locRes.location;
  }

  const targetLocId = targetLocation ? targetLocation.id : null;
  const targetBreadcrumb = targetLocation
    ? targetLocation.breadcrumb
    : 'Unassigned';

  // 2. Process each item
  const moved: Array<{
    id: string;
    name: string;
    from: string;
    to: string;
  }> = [];
  const created: Array<{
    id: string;
    name: string;
    to: string;
    keywordsGenerated: number;
  }> = [];
  const ambiguous: Array<{
    query: string;
    candidates: Array<{ id: string; name: string; stored_in: string }>;
  }> = [];
  const notFound: string[] = [];

  for (const rawItem of params.items) {
    const q = rawItem.trim();
    if (!q) continue;

    const itemRes = resolveItemQuery(q);
    if (itemRes.status === 'found') {
      const prevLoc = itemRes.item.breadcrumb || 'Unassigned';
      const nextNotes =
        params.notes && !itemRes.item.notes.includes(params.notes.trim())
          ? [itemRes.item.notes, params.notes.trim()].filter(Boolean).join('\n')
          : itemRes.item.notes;

      const saved = saveItemAndSyncVault({
        ...itemRes.item,
        location_id: targetLocId,
        notes: nextNotes,
        updated_at: new Date().toISOString(),
      });
      moved.push({
        id: saved.id,
        name: saved.name,
        from: prevLoc,
        to: saved.breadcrumb || targetBreadcrumb,
      });
    } else if (itemRes.status === 'ambiguous') {
      ambiguous.push({
        query: q,
        candidates: itemRes.candidates.map((c) => ({
          id: c.id,
          name: c.name,
          stored_in: c.breadcrumb || 'Unassigned',
        })),
      });
    } else {
      if (!createItems) {
        notFound.push(q);
        continue;
      }

      let nounCloud: string[] = [];
      if (enrichWithAi) {
        try {
          const cloud = await Promise.race([
            reviseKeywordsFromTitleWithAI({
              name: q,
              notes: params.notes || '',
              breadcrumb: targetBreadcrumb,
            }),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
          ]);
          if (cloud && cloud.length > 0) {
            nounCloud = cloud;
          }
        } catch {
          // Graceful fallback if AI is offline
        }
      }

      const now = new Date().toISOString();
      const newRecord: ItemRecord = {
        id: generateId('itm'),
        name: q,
        location_id: targetLocId,
        breadcrumb: targetBreadcrumb,
        status: 'available',
        loaned_to: null,
        loaned_at: null,
        loan_note: null,
        quantity: 1,
        unit: 'pcs',
        min_quantity: null,
        tag_codes: [],
        product_barcodes: [],
        noun_cloud: nounCloud,
        purchase_vendor: null,
        purchase_price: null,
        purchase_currency: 'EUR',
        purchase_date: null,
        estimated_price: null,
        price_source: null,
        warranty_until: null,
        needs_review: false,
        attachments: [],
        notes: (params.notes || '').trim(),
        created_at: now,
        updated_at: now,
      };

      const saved = saveItemAndSyncVault(newRecord);
      void tryEmbedSingleItem(saved);
      created.push({
        id: saved.id,
        name: saved.name,
        to: saved.breadcrumb || targetBreadcrumb,
        keywordsGenerated: saved.noun_cloud.length,
      });
    }
  }

  const summaryLines: string[] = [];
  if (createdLocation && targetLocation) {
    summaryLines.push(
      `Created new location **${targetLocation.breadcrumb}** (\`${targetLocation.id}\`).`
    );
  }
  for (const m of moved) {
    summaryLines.push(
      `Moved **${m.name}** (\`${m.id}\`) from *${m.from}* → **${m.to}**.`
    );
  }
  for (const c of created) {
    summaryLines.push(
      `Added new item **${c.name}** (\`${c.id}\`) in **${c.to}**${
        c.keywordsGenerated > 0
          ? ` (+${c.keywordsGenerated} EN/IT search keywords)`
          : ''
      }.`
    );
  }
  for (const a of ambiguous) {
    summaryLines.push(
      `Ambiguous match for "${a.query}" (not moved — pass exact item ID to disambiguate): ` +
        a.candidates
          .map((c) => `${c.name} in ${c.stored_in} (\`${c.id}\`)`)
          .join('; ')
    );
  }
  if (notFound.length > 0) {
    summaryLines.push(`Items not found: ${notFound.join(', ')}`);
  }

  return {
    text: summaryLines.join('\n') || 'No items processed.',
    data: {
      ok: ambiguous.length === 0 && notFound.length === 0,
      targetLocation: targetLocation
        ? {
            id: targetLocation.id,
            name: targetLocation.name,
            breadcrumb: targetLocation.breadcrumb,
            created: createdLocation,
          }
        : null,
      moved,
      created,
      ambiguous,
      notFound,
    },
  };
}

export function toolInspectLocation(params: {
  location: string;
  include_nested?: boolean;
}) {
  const includeNested = params.include_nested ?? true;
  const allLocs = getAllLocationsWithStats();
  const locRes = resolveLocationQuery(params.location, allLocs);

  if (locRes.status === 'unassigned') {
    const unassigned = getAllItems().filter((i) => !i.location_id);
    return {
      text:
        unassigned.length === 0
          ? 'There are no unassigned items.'
          : `Unassigned items (${unassigned.length}):\n` +
            unassigned
              .map((i) => `- **${i.name}** (\`${i.id}\`)`)
              .join('\n'),
      data: {
        ok: true,
        location: null,
        items: unassigned.map(summarizeItemForAgent),
      },
    };
  }

  if (locRes.status === 'not_found') {
    return {
      text: `Location "${params.location}" not found.`,
      data: { ok: false, reason: 'location_not_found' },
    };
  }

  if (locRes.status === 'ambiguous') {
    return {
      text:
        `Multiple locations match "${params.location}":\n` +
        locRes.candidates
          .map((c) => `- **${c.breadcrumb}** (\`${c.id}\`)`)
          .join('\n'),
      data: {
        ok: false,
        reason: 'ambiguous_location',
        candidates: locRes.candidates.map((c) => ({
          id: c.id,
          name: c.name,
          breadcrumb: c.breadcrumb,
        })),
      },
    };
  }

  const loc = locRes.location;
  const children = allLocs.filter((l) => l.parent_id === loc.id);
  const subtreeIds = new Set(getDescendantLocationIds(loc.id));
  const allItems = getAllItems();
  const items = includeNested
    ? allItems.filter((i) => i.location_id && subtreeIds.has(i.location_id))
    : allItems.filter((i) => i.location_id === loc.id);

  const lines: string[] = [
    `**${loc.breadcrumb}** (\`${loc.id}\`, icon: \`${loc.icon || 'folder'}\`)`,
  ];
  if (loc.description) lines.push(`Description: ${loc.description}`);
  if (children.length > 0) {
    lines.push(
      `Sub-locations (${children.length}): ` +
        children
          .map(
            (c) =>
              `${c.name} [${c.recursive_item_count || 0} items] (\`${c.id}\`)`
          )
          .join(', ')
    );
  }
  if (items.length === 0) {
    lines.push('Items stored here: none.');
  } else {
    lines.push(`Items (${items.length}):`);
    for (const it of items) {
      const subPath =
        it.location_id !== loc.id ? ` *(in ${it.breadcrumb})*` : '';
      lines.push(`- **${it.name}**${subPath} (\`${it.id}\`)`);
    }
  }

  return {
    text: lines.join('\n'),
    data: {
      ok: true,
      location: {
        id: loc.id,
        name: loc.name,
        breadcrumb: loc.breadcrumb,
        icon: loc.icon || 'folder',
        description: loc.description,
        tag_codes: loc.tag_codes,
      },
      children: children.map((c) => ({
        id: c.id,
        name: c.name,
        breadcrumb: c.breadcrumb,
        icon: c.icon || 'folder',
        recursive_item_count: c.recursive_item_count || 0,
      })),
      items: items.map(summarizeItemForAgent),
    },
  };
}

export function toolListLocations(params?: { query?: string }) {
  const allLocs = getAllLocationsWithStats();
  const q = params?.query?.trim();

  const filtered = q
    ? allLocs.filter((l) =>
        normalizeText(`${l.breadcrumb} ${l.description}`).includes(
          normalizeText(q)
        )
      )
    : allLocs;

  // Render tree ordered by breadcrumb
  const sorted = [...filtered].sort((a, b) =>
    a.breadcrumb.localeCompare(b.breadcrumb)
  );

  const lines: string[] = [
    sorted.length === 0
      ? 'No locations found.'
      : `Locations (${sorted.length}):`,
  ];
  for (const loc of sorted) {
    const depth = loc.breadcrumb.split(' > ').length - 1;
    const indent = '  '.repeat(Math.max(0, depth));
    lines.push(
      `${indent}- **${loc.name}** [${loc.direct_item_count || 0} direct / ${
        loc.recursive_item_count || 0
      } total] — path: \`${loc.breadcrumb}\` (\`${loc.id}\`, icon: \`${
        loc.icon || 'folder'
      }\`)`
    );
  }

  return {
    text: lines.join('\n'),
    data: {
      count: sorted.length,
      locations: sorted.map((l) => ({
        id: l.id,
        parent_id: l.parent_id,
        name: l.name,
        breadcrumb: l.breadcrumb,
        icon: l.icon || 'folder',
        description: l.description,
        tag_codes: l.tag_codes,
        direct_item_count: l.direct_item_count || 0,
        recursive_item_count: l.recursive_item_count || 0,
      })),
    },
  };
}

export function toolCreateOrUpdateLocation(params: {
  existing_location?: string;
  name?: string;
  parent?: string | null;
  icon?: string;
  description?: string;
  notes?: string;
  tag_codes?: string[];
}) {
  const allLocs = getAllLocationsWithStats();
  let parentId: string | null | undefined = undefined;

  if (params.parent !== undefined) {
    if (params.parent === null || !params.parent.trim() || /^(root|none|null)$/i.test(params.parent.trim())) {
      parentId = null;
    } else {
      const pRes = resolveLocationQuery(params.parent, allLocs);
      if (pRes.status === 'ambiguous') {
        return {
          text:
            `Parent location "${params.parent}" is ambiguous:\n` +
            pRes.candidates
              .map((c) => `- **${c.breadcrumb}** (\`${c.id}\`)`)
              .join('\n'),
          data: { ok: false, reason: 'ambiguous_parent' },
        };
      }
      if (pRes.status === 'not_found') {
        return {
          text: `Parent location "${params.parent}" was not found.`,
          data: { ok: false, reason: 'parent_not_found' },
        };
      }
      if (pRes.status === 'found') {
        parentId = pRes.location.id;
      }
    }
  }

  const cleanIcon: LocationIconKey | undefined =
    params.icon && VALID_ICONS.has(params.icon as LocationIconKey)
      ? (params.icon as LocationIconKey)
      : undefined;

  if (params.existing_location && params.existing_location.trim()) {
    const targetRes = resolveLocationQuery(params.existing_location, allLocs);
    if (targetRes.status !== 'found') {
      return {
        text:
          targetRes.status === 'ambiguous'
            ? `Ambiguous existing_location "${params.existing_location}": ` +
              targetRes.candidates.map((c) => `${c.breadcrumb} (${c.id})`).join('; ')
            : `Location "${params.existing_location}" not found.`,
        data: { ok: false, reason: targetRes.status },
      };
    }

    const existing = getLocationById(targetRes.location.id)!;
    const saved = saveLocationAndSyncVault({
      ...existing,
      name: params.name?.trim() || existing.name,
      parent_id: parentId !== undefined ? parentId : existing.parent_id,
      icon: cleanIcon || existing.icon || 'folder',
      description:
        params.description !== undefined
          ? params.description.trim()
          : existing.description,
      notes:
        params.notes !== undefined ? params.notes.trim() : existing.notes,
      tag_codes:
        params.tag_codes !== undefined ? params.tag_codes : existing.tag_codes,
      updated_at: new Date().toISOString(),
    });

    return {
      text: `Updated location **${saved.breadcrumb}** (\`${saved.id}\`, icon: \`${saved.icon}\`).`,
      data: { ok: true, action: 'updated', location: saved },
    };
  }

  const newName = (params.name || '').trim();
  if (!newName) {
    return {
      text: 'Please provide `name` when creating a new location.',
      data: { ok: false, reason: 'missing_name' },
    };
  }

  // If newName contains path separators and parent wasn't explicitly set, create full path
  if (parentId === undefined && /(?:>|\/|->|›|»)/.test(newName)) {
    const saved = ensureLocationPathExists(newName);
    if (cleanIcon || params.description || params.notes || params.tag_codes) {
      const updated = saveLocationAndSyncVault({
        ...saved,
        icon: cleanIcon || saved.icon,
        description: params.description?.trim() || saved.description,
        notes: params.notes?.trim() || saved.notes,
        tag_codes: params.tag_codes || saved.tag_codes,
        updated_at: new Date().toISOString(),
      });
      return {
        text: `Created location **${updated.breadcrumb}** (\`${updated.id}\`, icon: \`${updated.icon}\`).`,
        data: { ok: true, action: 'created', location: updated },
      };
    }
    return {
      text: `Created location **${saved.breadcrumb}** (\`${saved.id}\`, icon: \`${saved.icon}\`).`,
      data: { ok: true, action: 'created', location: saved },
    };
  }

  const now = new Date().toISOString();
  const saved = saveLocationAndSyncVault({
    id: generateId('loc'),
    name: newName,
    icon: cleanIcon || inferIconFromName(newName),
    parent_id: parentId ?? null,
    breadcrumb: newName,
    description: (params.description || '').trim(),
    notes: (params.notes || '').trim(),
    tag_codes: params.tag_codes || [],
    photos: [],
    created_at: now,
    updated_at: now,
  });

  return {
    text: `Created location **${saved.breadcrumb}** (\`${saved.id}\`, icon: \`${saved.icon}\`).`,
    data: { ok: true, action: 'created', location: saved },
  };
}

export async function toolUpdateItem(params: {
  item: string;
  new_name?: string;
  location?: string | null;
  status?: ItemStatus;
  loaned_to?: string | null;
  loan_note?: string | null;
  quantity?: number;
  unit?: string;
  notes?: string;
  append_notes?: string;
  purchase_price?: number | null;
  estimated_price?: number | null;
  needs_review?: boolean;
  refresh_keywords?: boolean;
}) {
  const itemRes = resolveItemQuery(params.item);
  if (itemRes.status === 'not_found') {
    return {
      text: `Item "${params.item}" was not found.`,
      data: { ok: false, reason: 'item_not_found' },
    };
  }
  if (itemRes.status === 'ambiguous') {
    return {
      text:
        `Multiple items match "${params.item}". Pass the exact ID:\n` +
        itemRes.candidates
          .map(
            (c) =>
              `- **${c.name}** in *${c.breadcrumb || 'Unassigned'}* (\`${c.id}\`)`
          )
          .join('\n'),
      data: {
        ok: false,
        reason: 'ambiguous_item',
        candidates: itemRes.candidates.map(summarizeItemForAgent),
      },
    };
  }

  const existing = getItemById(itemRes.item.id)!;
  let nextLocId = existing.location_id;

  if (params.location !== undefined) {
    const locRes = resolveLocationQuery(params.location);
    if (locRes.status === 'ambiguous') {
      return {
        text:
          `Location "${params.location}" is ambiguous:\n` +
          locRes.candidates
            .map((c) => `- **${c.breadcrumb}** (\`${c.id}\`)`)
            .join('\n'),
        data: { ok: false, reason: 'ambiguous_location' },
      };
    }
    if (locRes.status === 'not_found') {
      return {
        text: `Location "${params.location}" not found.`,
        data: { ok: false, reason: 'location_not_found' },
      };
    }
    nextLocId = locRes.status === 'unassigned' ? null : locRes.location.id;
  }

  const nextName = params.new_name?.trim() || existing.name;
  const titleChanged =
    normalizeText(nextName) !== normalizeText(existing.name);
  const nextStatus: ItemStatus =
    params.status ||
    (params.loaned_to && params.loaned_to.trim()
      ? 'lent_out'
      : existing.status);

  let nextNotes =
    params.notes !== undefined ? params.notes.trim() : existing.notes;
  if (params.append_notes && params.append_notes.trim()) {
    nextNotes = [nextNotes, params.append_notes.trim()]
      .filter(Boolean)
      .join('\n');
  }

  let nextCloud = existing.noun_cloud;
  if (params.refresh_keywords || titleChanged) {
    try {
      const cloud = await Promise.race([
        reviseKeywordsFromTitleWithAI({
          name: nextName,
          notes: nextNotes,
          breadcrumb: existing.breadcrumb,
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
      ]);
      if (cloud && cloud.length > 0) {
        nextCloud = cloud;
      }
    } catch {
      // ignore if offline
    }
  }

  const now = new Date().toISOString();
  const saved = saveItemAndSyncVault({
    ...existing,
    name: nextName,
    location_id: nextLocId,
    status: nextStatus,
    loaned_to:
      nextStatus !== 'lent_out'
        ? null
        : params.loaned_to !== undefined
          ? params.loaned_to?.trim() || null
          : existing.loaned_to,
    loaned_at:
      nextStatus !== 'lent_out'
        ? null
        : existing.loaned_at || now.slice(0, 10),
    loan_note:
      nextStatus !== 'lent_out'
        ? null
        : params.loan_note !== undefined
          ? params.loan_note?.trim() || null
          : existing.loan_note,
    quantity:
      params.quantity !== undefined && Number.isFinite(params.quantity)
        ? Math.max(0, params.quantity)
        : existing.quantity,
    unit: params.unit?.trim() || existing.unit,
    notes: nextNotes,
    noun_cloud: nextCloud,
    purchase_price:
      params.purchase_price !== undefined
        ? params.purchase_price
        : existing.purchase_price,
    estimated_price:
      params.estimated_price !== undefined
        ? params.estimated_price
        : existing.estimated_price,
    needs_review:
      params.needs_review !== undefined
        ? params.needs_review
        : titleChanged
          ? false
          : existing.needs_review,
    updated_at: now,
  });

  void tryEmbedSingleItem(saved);

  return {
    text: `Updated **${saved.name}** (\`${saved.id}\`) — stored in **${
      saved.breadcrumb || 'Unassigned'
    }**, status: \`${saved.status}\`${
      saved.loaned_to ? ` (lent to ${saved.loaned_to})` : ''
    }.`,
    data: {
      ok: true,
      item: summarizeItemForAgent(saved),
    },
  };
}

export function toolGetInventorySummary() {
  const stats = getDbStats();
  const allItems = getAllItems();
  const lentOut = allItems.filter((i) => i.status === 'lent_out');
  const unassigned = allItems.filter((i) => !i.location_id);
  const needsReview = allItems.filter((i) => i.needs_review);

  const lines: string[] = [
    `**My Stuff Inventory Summary**`,
    `- Total items: **${stats.itemCount}** across **${stats.locationCount}** storage locations`,
    `- Lent out: **${lentOut.length}**`,
    `- Unassigned (no location yet): **${unassigned.length}**`,
    `- Needs review: **${needsReview.length}**`,
  ];

  if (lentOut.length > 0) {
    lines.push(
      `\nCurrently lent out:\n` +
        lentOut
          .slice(0, 15)
          .map(
            (i) =>
              `- **${i.name}** → lent to **${i.loaned_to || 'unknown'}**${
                i.loaned_at ? ` (${i.loaned_at})` : ''
              } (\`${i.id}\`)`
          )
          .join('\n')
    );
  }

  return {
    text: lines.join('\n'),
    data: {
      stats,
      lentOutCount: lentOut.length,
      unassignedCount: unassigned.length,
      needsReviewCount: needsReview.length,
      lentOutItems: lentOut.slice(0, 20).map(summarizeItemForAgent),
      unassignedItems: unassigned.slice(0, 20).map(summarizeItemForAgent),
    },
  };
}
