import { getConfig } from '../config.js';
import {
  getAllItems,
  getAllLocationsWithStats,
} from '../db/sqlite.js';
import { hybridSearchItems } from '../db/search.js';
import { completeTextWithGemini } from './gemini.js';
import { completeTextWithOpenAICompat } from './openai-compat.js';
import type {
  AIConfig,
  AskInventoryResponse,
  AskMoveProposal,
  ItemRecord,
  LocationRecord,
} from '../../shared/types.js';

const MAX_FULL_CATALOG_ITEMS = 500;

function compactItemLine(item: ItemRecord): string {
  const parts: string[] = [
    item.id,
    item.name,
    `in: ${item.breadcrumb || 'Unassigned'}`,
  ];
  if (item.quantity !== 1 || (item.unit && item.unit !== 'pcs')) {
    parts.push(`qty: ${item.quantity} ${item.unit}`);
  }
  if (item.status === 'lent_out') {
    parts.push(
      `LENT OUT to ${item.loaned_to || 'someone'}${
        item.loaned_at ? ` (${item.loaned_at})` : ''
      }`
    );
  } else if (item.status !== 'available') {
    parts.push(`status: ${item.status}`);
  }
  if (item.purchase_price !== null) {
    parts.push(`price: ${item.purchase_price} ${item.purchase_currency}`);
  } else if (item.estimated_price !== null) {
    parts.push(`est: ~${item.estimated_price} ${item.purchase_currency}`);
  }
  if (item.notes) {
    parts.push(`notes: ${item.notes.replace(/\s+/g, ' ').slice(0, 110)}`);
  }
  if (item.noun_cloud.length > 0) {
    parts.push(`tags: ${item.noun_cloud.slice(0, 8).join(', ')}`);
  }
  return parts.join(' | ');
}

function compactLocationLine(loc: LocationRecord): string {
  const extra = loc.description
    ? ` (${loc.description.replace(/\s+/g, ' ').slice(0, 70)})`
    : '';
  return `${loc.id} | ${loc.breadcrumb}${extra} | ${
    loc.direct_item_count ?? 0
  } direct / ${loc.recursive_item_count ?? 0} total items`;
}

export async function askInventoryWithAI(params: {
  question: string;
  overrideConfig?: AIConfig;
}): Promise<AskInventoryResponse> {
  const question = params.question.trim();
  if (!question) {
    throw new Error('Question is required');
  }

  const cfg = getConfig();
  const ai = params.overrideConfig || cfg.ai;
  const allLocations = getAllLocationsWithStats();
  const allItems = getAllItems();

  let catalogItems: ItemRecord[];
  if (allItems.length <= MAX_FULL_CATALOG_ITEMS) {
    catalogItems = allItems;
  } else {
    const { items: hits } = hybridSearchItems({
      query: question,
      limit: 220,
    });
    const seen = new Set(hits.map((h) => h.id));
    const extras = allItems
      .filter((i) => !seen.has(i.id))
      .slice(0, MAX_FULL_CATALOG_ITEMS - hits.length);
    catalogItems = [...hits, ...extras];
  }

  const locationsDigest =
    allLocations.length > 0
      ? allLocations.map(compactLocationLine).join('\n')
      : '(No storage locations created yet)';

  const itemsDigest =
    catalogItems.length > 0
      ? catalogItems.map(compactItemLine).join('\n')
      : '(No items in inventory yet)';

  const prompt = `You are "My Stuff AI", an accurate, concise bilingual (English & Italian) personal home inventory assistant.
Answer the owner's question strictly using the live home inventory catalog below.

OWNER QUESTION:
"${question}"

STORAGE LOCATIONS (${allLocations.length} total):
${locationsDigest}

INVENTORY ITEMS (${catalogItems.length} of ${allItems.length} total):
${itemsDigest}

INSTRUCTIONS:
1. Reply in the SAME language as the owner's question (English or Italian).
2. Be smart about voice-dictation, phonetic, or spelling typos (for example, "where is my radius?" means "radios"; "armadietto bagno" matches bathroom cabinets).
3. Never invent items or locations that are not in the catalog above.
4. When answering "where is..." or "how many...", give the exact count and clearly state each matching item's name and full storage location path (e.g. "• Sony Radio — Study › Gray Closet › Box 2"). Keep formatting clean and scannable using short bullet points when listing multiple items.
5. Put the exact item IDs (e.g. "itm_...") of all items relevant to your answer into "matched_item_ids", and any relevant location IDs (e.g. "loc_...") into "matched_location_ids".
6. ONLY if the owner explicitly asked to move/place existing item(s) into an existing location (e.g. "Move the Sony radio to Bedroom > Bedside"), fill "proposed_move" with {"item_ids": ["itm_..."], "target_location_id": "loc_..."} (use null for target_location_id only if explicitly asked to unassign) and mention in your answer that they can tap Confirm below to apply the move. For normal questions, set "proposed_move": null.

Return STRICT JSON ONLY (no markdown outside JSON) matching this exact schema:
{
  "answer": "Clear, helpful natural-language answer (supports simple bullet lines starting with • or -)",
  "matched_item_ids": ["itm_..."],
  "matched_location_ids": ["loc_..."],
  "proposed_move": null
}`;

  const t0 = Date.now();
  let rawText: string;
  if (ai.visionProvider === 'gemini') {
    if (!ai.geminiApiKey) {
      throw new Error(
        'Gemini API key is not configured. Configure Local / Tailscale oMLX (Gemma 4) or Gemini in Settings.'
      );
    }
    rawText = await completeTextWithGemini(ai, prompt, false);
  } else {
    rawText = await completeTextWithOpenAICompat(ai, prompt);
  }
  const elapsedMs = Date.now() - t0;

  let cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  } else {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      cleaned = cleaned.slice(firstBrace, lastBrace + 1);
    }
  }

  let answer = '';
  let rawItemIds: string[] = [];
  let rawLocIds: string[] = [];
  let rawMove: {
    item_ids?: unknown;
    target_location_id?: unknown;
  } | null = null;

  try {
    const parsed = JSON.parse(cleaned) as {
      answer?: unknown;
      matched_item_ids?: unknown;
      matched_location_ids?: unknown;
      proposed_move?: {
        item_ids?: unknown;
        target_location_id?: unknown;
      } | null;
    };
    answer =
      typeof parsed.answer === 'string' && parsed.answer.trim()
        ? parsed.answer.trim()
        : 'No matching information found in your inventory.';
    if (Array.isArray(parsed.matched_item_ids)) {
      rawItemIds = parsed.matched_item_ids.map((x) => String(x).trim());
    }
    if (Array.isArray(parsed.matched_location_ids)) {
      rawLocIds = parsed.matched_location_ids.map((x) => String(x).trim());
    }
    if (parsed.proposed_move && typeof parsed.proposed_move === 'object') {
      rawMove = parsed.proposed_move;
    }
  } catch {
    // Graceful fallback if the LLM returned plain text instead of JSON
    answer = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  }

  const itemById = new Map(allItems.map((i) => [i.id, i]));
  const locById = new Map(allLocations.map((l) => [l.id, l]));

  const matchedItems: ItemRecord[] = [];
  const seenItems = new Set<string>();
  for (const id of rawItemIds) {
    const it = itemById.get(id);
    if (it && !seenItems.has(it.id)) {
      seenItems.add(it.id);
      matchedItems.push(it);
    }
  }

  const matchedLocations: LocationRecord[] = [];
  const seenLocs = new Set<string>();
  for (const id of rawLocIds) {
    const loc = locById.get(id);
    if (loc && !seenLocs.has(loc.id)) {
      seenLocs.add(loc.id);
      matchedLocations.push(loc);
    }
  }

  let proposedMove: AskMoveProposal | null = null;
  if (rawMove && Array.isArray(rawMove.item_ids)) {
    const validItems = rawMove.item_ids
      .map((id) => itemById.get(String(id).trim()))
      .filter((it): it is ItemRecord => Boolean(it));

    if (validItems.length > 0) {
      const targetIdRaw =
        rawMove.target_location_id === null ||
        rawMove.target_location_id === undefined ||
        String(rawMove.target_location_id).trim() === ''
          ? null
          : String(rawMove.target_location_id).trim();

      if (targetIdRaw === null) {
        proposedMove = {
          item_ids: validItems.map((i) => i.id),
          item_names: validItems.map((i) => i.name),
          target_location_id: null,
          target_location_breadcrumb: 'Unassigned',
        };
      } else {
        const targetLoc = locById.get(targetIdRaw);
        if (targetLoc) {
          proposedMove = {
            item_ids: validItems.map((i) => i.id),
            item_names: validItems.map((i) => i.name),
            target_location_id: targetLoc.id,
            target_location_breadcrumb: targetLoc.breadcrumb,
          };
        }
      }
    }
  }

  return {
    answer,
    matchedItems,
    matchedLocations,
    proposedMove,
    meta: {
      provider: ai.visionProvider,
      model:
        ai.visionProvider === 'gemini'
          ? ai.geminiVisionModel
          : ai.openaiCompatVisionModel,
      endpoint:
        ai.visionProvider === 'gemini'
          ? 'generativelanguage.googleapis.com'
          : ai.openaiCompatBaseUrl,
      elapsedMs,
      catalogSize: catalogItems.length,
    },
  };
}
