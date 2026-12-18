import { getConfig } from '../config.js';
import {
  analyzeWithGemini,
  completeTextWithGemini,
  embedWithGemini,
  testGeminiConnection,
} from './gemini.js';
import {
  analyzeWithOpenAICompat,
  completeTextWithOpenAICompat,
  embedWithOpenAICompat,
  listOpenAICompatModels,
} from './openai-compat.js';
import {
  getAllItems,
  getItemEmbeddingMeta,
  saveItemEmbedding,
} from '../db/sqlite.js';
import { computeEmbeddingContentHash } from '../vault/markdown.js';
import type { AIAnalyzeResult, AIConfig, ItemRecord } from '../../shared/types.js';

export interface ImageInput {
  mimeType: string;
  base64: string;
}

export function buildExtractionSystemPrompt(hint?: string): string {
  return `You are an expert personal home & workshop inventory assistant.
Analyze the provided photo(s) (which may show an item, its packaging, a label, and/or a purchase receipt/invoice)${
    hint ? ` along with this barcode/user hint: "${hint}"` : ''
  }.

Return STRICT JSON ONLY (no markdown prose outside JSON) matching this exact schema:
{
  "name": "Concise, clear English title of the item (include brand/model/size if visible)",
  "description": "1-2 sentence practical description of what it is, key specs, connectors, or condition",
  "noun_cloud": [
    "16 to 24 lowercase search terms mixing BOTH English AND Italian synonyms, colloquial names, everyday descriptions, category words, and use-cases so vague searches in English or Italian find this item (e.g. 'phillips screwdriver', 'crosshead tool', 'star screwdriver', 'cacciavite a stella', 'cacciavite a croce', 'attrezzo viti')"
  ],
  "purchase_vendor": "Store or seller name if a receipt/invoice is visible, else null",
  "purchase_price": 19.99,
  "purchase_currency": "EUR",
  "purchase_date": "YYYY-MM-DD if visible on receipt, else null",
  "warranty_until": "YYYY-MM-DD if warranty duration or expiry is stated, else null",
  "quantity": 1,
  "unit": "pcs"
}

Rules:
- If no receipt or price is visible, set purchase_vendor, purchase_price, purchase_date, and warranty_until to null.
- Always populate noun_cloud with rich English AND Italian terms (at least 8 English + 8 Italian terms).
- Output valid JSON only.`;
}

export function parseAIJsonResult(rawText: string): AIAnalyzeResult {
  let cleaned = rawText.trim();
  // Strip <think>...</think> blocks emitted by reasoning models on oMLX
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Extract fenced ```json ... ``` if present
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

  const parsed = JSON.parse(cleaned) as Record<string, unknown>;
  const nounCloud = Array.isArray(parsed.noun_cloud)
    ? Array.from(
        new Set(
          parsed.noun_cloud
            .map((s) => String(s).trim().toLowerCase())
            .filter(Boolean)
        )
      )
    : [];

  const priceNum =
    parsed.purchase_price !== null &&
    parsed.purchase_price !== undefined &&
    parsed.purchase_price !== '' &&
    Number.isFinite(Number(parsed.purchase_price))
      ? Number(parsed.purchase_price)
      : null;

  return {
    name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : 'Unnamed Item',
    description: typeof parsed.description === 'string' ? parsed.description.trim() : '',
    noun_cloud: nounCloud,
    purchase_vendor:
      typeof parsed.purchase_vendor === 'string' && parsed.purchase_vendor.trim()
        ? parsed.purchase_vendor.trim()
        : null,
    purchase_price: priceNum,
    purchase_currency:
      typeof parsed.purchase_currency === 'string' && parsed.purchase_currency.trim()
        ? parsed.purchase_currency.trim().toUpperCase()
        : 'EUR',
    purchase_date:
      typeof parsed.purchase_date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(parsed.purchase_date.trim())
        ? parsed.purchase_date.trim().slice(0, 10)
        : null,
    warranty_until:
      typeof parsed.warranty_until === 'string' && /^\d{4}-\d{2}-\d{2}/.test(parsed.warranty_until.trim())
        ? parsed.warranty_until.trim().slice(0, 10)
        : null,
    quantity:
      typeof parsed.quantity === 'number' && Number.isFinite(parsed.quantity) && parsed.quantity > 0
        ? parsed.quantity
        : 1,
    unit:
      typeof parsed.unit === 'string' && parsed.unit.trim() ? parsed.unit.trim() : 'pcs',
  };
}

export async function reviseKeywordsFromTitleWithAI(params: {
  name: string;
  notes?: string;
  breadcrumb?: string;
  overrideConfig?: AIConfig;
}): Promise<string[]> {
  const ai = params.overrideConfig || getConfig().ai;
  const prompt = `You are an expert bilingual (English + Italian) personal inventory taxonomy assistant.
The owner confirmed or corrected the authoritative title of this item:
- Title: "${params.name}"
${params.notes ? `- Description / Notes: "${params.notes.slice(0, 400)}"` : ''}
${params.breadcrumb && params.breadcrumb !== 'Unassigned' ? `- Stored In: "${params.breadcrumb}"` : ''}

Generate a clean, accurate replacement keyword cloud strictly matching this title and description (do NOT include terms from unrelated objects).
Return STRICT JSON ONLY matching this exact schema:
{
  "noun_cloud": [
    "16 to 24 lowercase search terms mixing BOTH English AND Italian synonyms, colloquial names, everyday descriptions, category words, and functional use-cases (at least 8 English + 8 Italian terms)"
  ]
}`;

  let rawText: string;
  if (ai.visionProvider === 'gemini') {
    if (!ai.geminiApiKey) {
      throw new Error('Gemini API key is not configured');
    }
    rawText = await completeTextWithGemini(ai, prompt, false);
  } else {
    rawText = await completeTextWithOpenAICompat(ai, prompt);
  }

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

  const parsed = JSON.parse(cleaned) as { noun_cloud?: unknown };
  if (!Array.isArray(parsed.noun_cloud)) {
    throw new Error('AI response did not contain a noun_cloud array');
  }
  return Array.from(
    new Set(
      parsed.noun_cloud
        .map((s) => String(s).trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

export async function analyzeItemWithAI(
  images: ImageInput[],
  hint?: string,
  overrideConfig?: AIConfig
): Promise<AIAnalyzeResult> {
  const ai = overrideConfig || getConfig().ai;
  if (ai.visionProvider === 'gemini') {
    if (!ai.geminiApiKey) {
      throw new Error(
        'Gemini API key is not configured. Add it in Settings -> AI Providers, or switch Vision Provider to Local / Tailscale oMLX.'
      );
    }
    return analyzeWithGemini(ai, images, hint);
  }
  return analyzeWithOpenAICompat(ai, images, hint);
}

export function getActiveEmbeddingModelId(ai?: AIConfig): string | null {
  const cfg = ai || getConfig().ai;
  if (cfg.embeddingProvider === 'gemini') {
    return cfg.geminiApiKey ? `gemini:${cfg.geminiEmbeddingModel}` : null;
  }
  if (cfg.embeddingProvider === 'openai-compat') {
    return `openai:${cfg.openaiCompatEmbeddingModel}`;
  }
  return null;
}

export async function embedTextWithAI(
  text: string,
  overrideConfig?: AIConfig
): Promise<{ vector: number[]; modelId: string } | null> {
  const ai = overrideConfig || getConfig().ai;
  if (ai.embeddingProvider === 'none') return null;

  if (ai.embeddingProvider === 'gemini') {
    if (!ai.geminiApiKey) return null;
    const vector = await embedWithGemini(ai, text);
    return { vector, modelId: `gemini:${ai.geminiEmbeddingModel}` };
  }

  if (ai.embeddingProvider === 'openai-compat') {
    const vector = await embedWithOpenAICompat(ai, text);
    return { vector, modelId: `openai:${ai.openaiCompatEmbeddingModel}` };
  }

  return null;
}

export function buildItemEmbeddingText(item: {
  name: string;
  noun_cloud: string[];
  notes: string;
  breadcrumb?: string;
}): string {
  return [
    item.name,
    item.noun_cloud.join(', '),
    item.notes,
    item.breadcrumb ? `Location: ${item.breadcrumb}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function tryEmbedSingleItem(item: ItemRecord): Promise<boolean> {
  const modelId = getActiveEmbeddingModelId();
  if (!modelId) return false;
  const contentHash = computeEmbeddingContentHash(item);
  const existing = getItemEmbeddingMeta(item.id);
  if (existing && existing.model === modelId && existing.content_hash === contentHash) {
    return true;
  }
  try {
    const res = await embedTextWithAI(buildItemEmbeddingText(item));
    if (!res) return false;
    saveItemEmbedding(item.id, res.modelId, res.vector, contentHash);
    return true;
  } catch (err) {
    console.warn('[AI] Background item embedding skipped:', (err as Error).message);
    return false;
  }
}

export async function reindexAllEmbeddings(force = false): Promise<{
  total: number;
  updated: number;
  skipped: number;
  failed: number;
  modelId: string | null;
}> {
  const modelId = getActiveEmbeddingModelId();
  const items = getAllItems();
  if (!modelId) {
    return { total: items.length, updated: 0, skipped: items.length, failed: 0, modelId: null };
  }

  let updated = 0;
  let skipped = 0;
  let failed = 0;

  for (const item of items) {
    const contentHash = computeEmbeddingContentHash(item);
    const existing = getItemEmbeddingMeta(item.id);
    if (
      !force &&
      existing &&
      existing.model === modelId &&
      existing.content_hash === contentHash
    ) {
      skipped++;
      continue;
    }
    try {
      const res = await embedTextWithAI(buildItemEmbeddingText(item));
      if (res) {
        saveItemEmbedding(item.id, res.modelId, res.vector, contentHash);
        updated++;
      } else {
        skipped++;
      }
    } catch {
      failed++;
    }
  }

  return { total: items.length, updated, skipped, failed, modelId };
}

export async function testProviderEndpoint(params: {
  target: 'vision' | 'embedding';
  config?: AIConfig;
}): Promise<{
  ok: boolean;
  provider: string;
  message: string;
  models?: string[];
  dimensions?: number;
}> {
  const ai = params.config || getConfig().ai;
  if (params.target === 'vision') {
    if (ai.visionProvider === 'gemini') {
      const msg = await testGeminiConnection(ai);
      return { ok: true, provider: 'gemini', message: msg };
    }
    const models = await listOpenAICompatModels(
      ai.openaiCompatBaseUrl,
      ai.openaiCompatApiKey
    );
    return {
      ok: true,
      provider: 'openai-compat',
      message: `Connected to ${ai.openaiCompatBaseUrl} (${models.length} model(s) listed)`,
      models,
    };
  } else {
    if (ai.embeddingProvider === 'none') {
      return {
        ok: true,
        provider: 'none',
        message: 'FTS5 Bilingual Lexical Search only (embeddings disabled)',
      };
    }
    const res = await embedTextWithAI('Phillips screwdriver / cacciavite a stella', ai);
    if (!res) {
      throw new Error('Embedding provider returned no vector');
    }
    let models: string[] | undefined;
    if (ai.embeddingProvider === 'openai-compat') {
      try {
        models = await listOpenAICompatModels(
          ai.openaiCompatEmbeddingBaseUrl,
          ai.openaiCompatEmbeddingApiKey
        );
      } catch {
        // optional
      }
    }
    return {
      ok: true,
      provider: ai.embeddingProvider,
      message: `Embedding OK (${res.vector.length} dimensions via ${res.modelId})`,
      dimensions: res.vector.length,
      models,
    };
  }
}
