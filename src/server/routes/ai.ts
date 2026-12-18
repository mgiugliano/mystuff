import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { getConfig } from '../config.js';
import {
  analyzeItemWithAI,
  embedTextWithAI,
  reindexAllEmbeddings,
  reviseKeywordsFromTitleWithAI,
  testProviderEndpoint,
  tryEmbedSingleItem,
  type ImageInput,
} from '../ai/types.js';
import { estimateItemValueWithAI } from '../ai/price-estimator.js';
import { askInventoryWithAI } from '../ai/ask.js';
import { lookupCommercialBarcode } from '../ai/barcode-lookup.js';
import { suggestThematicLocations } from '../db/search.js';
import { getDb, getItemById } from '../db/sqlite.js';
import { saveItemAndSyncVault } from '../vault/sync.js';
import type { AIConfig } from '../../shared/types.js';

export const aiRouter = new Hono();

const MIME_BY_EXT: Record<string, string> = {
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

aiRouter.post('/analyze-item', async (c) => {
  try {
    const body = (await c.req.json()) as {
      images?: ImageInput[];
      attachmentFilenames?: string[];
      hint?: string;
    };

    const images: ImageInput[] = [...(body.images || [])];

    if (Array.isArray(body.attachmentFilenames)) {
      const cfg = getConfig();
      for (const fname of body.attachmentFilenames) {
        const clean = path.basename(fname);
        const abs = path.join(cfg.vaultPath, 'attachments', clean);
        const ext = path.extname(clean).toLowerCase();
        const mimeType = MIME_BY_EXT[ext];
        if (mimeType && fs.existsSync(abs)) {
          const base64 = fs.readFileSync(abs).toString('base64');
          images.push({ mimeType, base64 });
        }
      }
    }

    if (images.length === 0 && !body.hint) {
      return c.json(
        { error: 'Provide at least one photo or a barcode/text hint' },
        400
      );
    }

    const t0 = Date.now();
    const cfg = getConfig();
    const activeModelLabel =
      cfg.ai.visionProvider === 'gemini'
        ? `${cfg.ai.geminiVisionModel} (Google Gemini)`
        : `${cfg.ai.openaiCompatVisionModel} @ ${cfg.ai.openaiCompatBaseUrl}`;
    console.log(`[AI] Analyzing item via ${activeModelLabel}...`);

    const result = await analyzeItemWithAI(images, body.hint);
    const elapsedMs = Date.now() - t0;
    console.log(
      `[AI] Completed "${result.name}" (${result.noun_cloud.length} terms) via ${activeModelLabel} in ${elapsedMs}ms`
    );

    // Immediately compute Top-3 thematic location suggestions for the draft
    const draftText = [
      result.name,
      result.description,
      result.noun_cloud.join(' '),
    ]
      .filter(Boolean)
      .join(' ');

    let draftEmbedding: number[] | null = null;
    let embeddingModel: string | null = null;
    try {
      const emb = await Promise.race([
        embedTextWithAI(draftText),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      if (emb) {
        draftEmbedding = emb.vector;
        embeddingModel = emb.modelId;
      }
    } catch {
      // lexical fallback
    }

    const suggestions = suggestThematicLocations({
      draftText,
      draftEmbedding,
      embeddingModel,
      topK: 3,
    });

    return c.json({
      result,
      suggestions,
      meta: {
        provider: cfg.ai.visionProvider,
        model:
          cfg.ai.visionProvider === 'gemini'
            ? cfg.ai.geminiVisionModel
            : cfg.ai.openaiCompatVisionModel,
        endpoint:
          cfg.ai.visionProvider === 'gemini'
            ? 'generativelanguage.googleapis.com'
            : cfg.ai.openaiCompatBaseUrl,
        elapsedMs,
      },
    });
  } catch (err) {
    return c.json({ error: (err as Error).message || 'AI analysis failed' }, 500);
  }
});

aiRouter.post('/suggest-location', async (c) => {
  const body = (await c.req.json()) as {
    name?: string;
    noun_cloud?: string[];
    notes?: string;
  };
  const draftText = [
    body.name || '',
    (body.noun_cloud || []).join(' '),
    body.notes || '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  if (!draftText) {
    return c.json({ suggestions: [] });
  }

  let draftEmbedding: number[] | null = null;
  let embeddingModel: string | null = null;
  try {
    const emb = await Promise.race([
      embedTextWithAI(draftText),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    if (emb) {
      draftEmbedding = emb.vector;
      embeddingModel = emb.modelId;
    }
  } catch {
    // lexical fallback
  }

  const suggestions = suggestThematicLocations({
    draftText,
    draftEmbedding,
    embeddingModel,
    topK: 3,
  });

  return c.json({ suggestions });
});

aiRouter.get('/barcode/:code', async (c) => {
  const code = c.req.param('code').trim();
  const db = getDb();
  const existingHit = db
    .prepare(
      `SELECT entity_id FROM codes WHERE code = ? AND entity_type = 'item'`
    )
    .get(code) as { entity_id: string } | undefined;

  const existingItem = existingHit ? getItemById(existingHit.entity_id) : null;
  const external = await lookupCommercialBarcode(code);

  return c.json({
    code,
    existingItem,
    external,
  });
});

aiRouter.post('/test', async (c) => {
  try {
    const body = (await c.req.json()) as {
      target: 'vision' | 'embedding';
      aiDraft?: Partial<AIConfig>;
    };
    const currentAi = getConfig().ai;
    const merged: AIConfig = {
      ...currentAi,
      ...(body.aiDraft || {}),
      geminiApiKey:
        body.aiDraft?.geminiApiKey && body.aiDraft.geminiApiKey !== '__UNCHANGED__'
          ? body.aiDraft.geminiApiKey
          : currentAi.geminiApiKey,
      openaiCompatApiKey:
        body.aiDraft?.openaiCompatApiKey &&
        body.aiDraft.openaiCompatApiKey !== '__UNCHANGED__'
          ? body.aiDraft.openaiCompatApiKey
          : currentAi.openaiCompatApiKey,
      openaiCompatEmbeddingApiKey:
        body.aiDraft?.openaiCompatEmbeddingApiKey &&
        body.aiDraft.openaiCompatEmbeddingApiKey !== '__UNCHANGED__'
          ? body.aiDraft.openaiCompatEmbeddingApiKey
          : currentAi.openaiCompatEmbeddingApiKey,
    };

    const res = await testProviderEndpoint({
      target: body.target,
      config: merged,
    });
    return c.json(res);
  } catch (err) {
    return c.json(
      {
        ok: false,
        message: (err as Error).message || 'Connection test failed',
      },
      400
    );
  }
});

aiRouter.post('/reindex', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
    const summary = await reindexAllEmbeddings(Boolean(body.force));
    return c.json(summary);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

aiRouter.post('/revise-keywords', async (c) => {
  try {
    const body = (await c.req.json()) as {
      itemId?: string;
      name?: string;
      notes?: string;
      breadcrumb?: string;
      save?: boolean;
    };

    const existing = body.itemId ? getItemById(body.itemId) : null;
    if (body.itemId && !existing) {
      return c.json({ error: 'Item not found' }, 404);
    }

    const targetName = (body.name ?? existing?.name ?? '').trim();
    if (!targetName) {
      return c.json({ error: 'Item name is required' }, 400);
    }

    const t0 = Date.now();
    const noun_cloud = await reviseKeywordsFromTitleWithAI({
      name: targetName,
      notes: body.notes ?? existing?.notes ?? '',
      breadcrumb: body.breadcrumb ?? existing?.breadcrumb ?? '',
    });
    const elapsedMs = Date.now() - t0;

    if (existing && body.save !== false) {
      const saved = saveItemAndSyncVault({
        ...existing,
        name: targetName,
        noun_cloud,
        updated_at: new Date().toISOString(),
      });
      void tryEmbedSingleItem(saved);
      return c.json({ item: saved, noun_cloud, elapsedMs });
    }

    return c.json({ noun_cloud, elapsedMs });
  } catch (err) {
    return c.json(
      { error: (err as Error).message || 'Keyword revision failed' },
      500
    );
  }
});

aiRouter.post('/estimate-value', async (c) => {
  try {
    const body = (await c.req.json()) as {
      itemId?: string;
      name?: string;
      notes?: string;
      quantity?: number;
      unit?: string;
      currency?: string;
      applyToPurchasePrice?: boolean;
    };

    const existing = body.itemId ? getItemById(body.itemId) : null;
    if (body.itemId && !existing) {
      return c.json({ error: 'Item not found' }, 404);
    }

    const targetName = (body.name ?? existing?.name ?? '').trim();
    if (!targetName) {
      return c.json({ error: 'Item name is required' }, 400);
    }

    const t0 = Date.now();
    const estimate = await estimateItemValueWithAI({
      name: targetName,
      notes: body.notes ?? existing?.notes ?? '',
      quantity: body.quantity ?? existing?.quantity ?? 1,
      unit: body.unit ?? existing?.unit ?? 'pcs',
      currency: body.currency ?? existing?.purchase_currency ?? 'EUR',
      barcodes: existing?.product_barcodes || [],
    });
    const elapsedMs = Date.now() - t0;

    if (existing) {
      const saved = saveItemAndSyncVault({
        ...existing,
        estimated_price: estimate.estimated_price,
        price_source: estimate.price_source,
        purchase_price:
          body.applyToPurchasePrice && existing.purchase_price === null
            ? estimate.estimated_price
            : existing.purchase_price,
        updated_at: new Date().toISOString(),
      });
      return c.json({ item: saved, estimate, elapsedMs });
    }

    return c.json({ estimate, elapsedMs });
  } catch (err) {
    return c.json(
      { error: (err as Error).message || 'Value estimation failed' },
      500
    );
  }
});

aiRouter.post('/ask', async (c) => {
  try {
    const body = (await c.req.json()) as { question?: string };
    const question = (body.question || '').trim();
    if (!question) {
      return c.json({ error: 'Question is required' }, 400);
    }
    const res = await askInventoryWithAI({ question });
    return c.json(res);
  } catch (err) {
    return c.json(
      { error: (err as Error).message || 'AI question answering failed' },
      500
    );
  }
});
