import { getConfig } from '../config.js';
import { completeTextWithGemini } from './gemini.js';
import { completeTextWithOpenAICompat } from './openai-compat.js';
import type { AIConfig, PriceEstimateResult } from '../../shared/types.js';

const ANTI_BOT_PATTERNS =
  /captcha|verify you are human|cloudflare|turnstile|hcaptcha|recaptcha|robot check|pardon our interruption|access denied/i;

/**
 * Probes openly accessible public listing pages for numeric price signals ONLY.
 * Strictly honors anti-bot rules: never bypasses or retries any 403/429/CAPTCHA gate,
 * and extracts ONLY numeric currency tokens (zero raw external prose fed to the LLM,
 * eliminating prompt-injection surface).
 */
async function probePublicPriceSignals(
  itemName: string,
  currency: string
): Promise<{ samples: number[]; sourceLabel: string | null }> {
  const cleanQuery = itemName
    .replace(/[^\p{L}\p{N}\s.-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  if (!cleanQuery || cleanQuery.length < 3) {
    return { samples: [], sourceLabel: null };
  }

  const priceNumbers: number[] = [];
  const sourcesHit: string[] = [];

  // Probe public eBay Italy/EU RSS/HTML listing prices with short timeout; abort immediately if gated
  const targets: Array<{ label: string; url: string }> = [
    {
      label: 'eBay',
      url: `https://www.ebay.it/sch/i.html?_nkw=${encodeURIComponent(cleanQuery)}&_ipg=25`,
    },
    {
      label: 'Web',
      url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(
        `${cleanQuery} price ${currency}`
      )}`,
    },
  ];

  for (const t of targets) {
    try {
      const res = await fetch(t.url, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.8,it;q=0.7',
        },
        signal: AbortSignal.timeout(3200),
      });
      if (!res.ok) continue;
      const html = (await res.text()).slice(0, 120000);
      if (ANTI_BOT_PATTERNS.test(html.slice(0, 8000))) {
        // Respect anti-bot gate immediately — skip without retrying
        continue;
      }

      // Extract strictly numeric currency tokens like "EUR 34,90", "€ 34.90", "34,99 €", "$39.99"
      const regex =
        /(?:EUR|€|\$|GBP|£)\s*(\d{1,5}(?:[.,]\d{2})?)|(\d{1,5}(?:[.,]\d{2}))\s*(?:EUR|€)/gi;
      let match: RegExpExecArray | null;
      const foundHere: number[] = [];
      while ((match = regex.exec(html)) !== null && foundHere.length < 18) {
        const rawNum = (match[1] || match[2] || '').replace(',', '.');
        const val = Number(rawNum);
        if (Number.isFinite(val) && val >= 0.5 && val <= 25000) {
          foundHere.push(val);
        }
      }

      if (foundHere.length >= 2) {
        priceNumbers.push(...foundHere);
        sourcesHit.push(t.label);
      }
    } catch {
      // network offline or timeout -> skip cleanly
    }
  }

  if (priceNumbers.length < 2) {
    return { samples: [], sourceLabel: null };
  }

  // Trim extreme outliers (keep middle IQR band)
  const sorted = [...priceNumbers].sort((a, b) => a - b);
  const trimStart = Math.floor(sorted.length * 0.15);
  const trimEnd = Math.max(trimStart + 1, Math.ceil(sorted.length * 0.85));
  const trimmed = sorted.slice(trimStart, trimEnd);

  return {
    samples: trimmed.slice(0, 14),
    sourceLabel: sourcesHit.join('/') || null,
  };
}

function extractJsonBlock(rawText: string): Record<string, unknown> {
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
  return JSON.parse(cleaned) as Record<string, unknown>;
}

export async function estimateItemValueWithAI(params: {
  name: string;
  notes?: string;
  quantity?: number;
  unit?: string;
  currency?: string;
  barcodes?: string[];
  overrideConfig?: AIConfig;
}): Promise<PriceEstimateResult> {
  const ai = params.overrideConfig || getConfig().ai;
  const currency = (params.currency || 'EUR').toUpperCase();
  const qty = params.quantity && params.quantity > 0 ? params.quantity : 1;
  const unit = params.unit || 'pcs';

  const probed = await probePublicPriceSignals(params.name, currency);
  const numericHint =
    probed.samples.length > 0
      ? `\nObserved public web listing price numbers (${currency}): [${probed.samples
          .map((n) => n.toFixed(2))
          .join(', ')}] (use these only if plausible for the actual item; ignore accessory/shipping noise).`
      : '';

  const prompt = `You are a practical household & workshop inventory appraiser.
Estimate the typical retail / replacement market cost for the ENTIRE inventory entry below in ${currency}:
- Item Title: "${params.name}"
- Quantity: ${qty} ${unit}
${params.notes ? `- Description / Specs: "${params.notes.slice(0, 300)}"` : ''}
${params.barcodes?.length ? `- Product Barcodes: ${params.barcodes.join(', ')}` : ''}${numericHint}

Return STRICT JSON ONLY matching this exact schema:
{
  "estimated_price": 35.00,
  "currency": "${currency}",
  "confidence": "medium",
  "price_note": "Short 5-12 word note, e.g. 'Typical EU retail ~30-40 EUR'"
}`;

  let rawResponse: string;
  let usedGeminiSearch = false;

  if (ai.visionProvider === 'gemini') {
    if (!ai.geminiApiKey) {
      throw new Error('Gemini API key is not configured');
    }
    try {
      rawResponse = await completeTextWithGemini(ai, prompt, true);
      usedGeminiSearch = true;
    } catch {
      rawResponse = await completeTextWithGemini(ai, prompt, false);
    }
  } else {
    rawResponse = await completeTextWithOpenAICompat(ai, prompt);
  }

  const parsed = extractJsonBlock(rawResponse);
  const numVal =
    parsed.estimated_price !== null &&
    parsed.estimated_price !== undefined &&
    Number.isFinite(Number(parsed.estimated_price)) &&
    Number(parsed.estimated_price) >= 0
      ? Number(Number(parsed.estimated_price).toFixed(2))
      : null;

  const rawConf = String(parsed.confidence || 'medium').toLowerCase();
  const confidence: 'high' | 'medium' | 'low' =
    rawConf === 'high' || rawConf === 'low' ? rawConf : 'medium';

  const note =
    typeof parsed.price_note === 'string' && parsed.price_note.trim()
      ? parsed.price_note.trim()
      : 'AI market estimate';

  const provenance = usedGeminiSearch
    ? 'Google Search + Gemini'
    : probed.sourceLabel
      ? `${probed.sourceLabel} listings + ${ai.openaiCompatVisionModel}`
      : `${ai.openaiCompatVisionModel} market estimate`;

  return {
    estimated_price: numVal,
    currency,
    confidence,
    price_source: `${note} (${provenance})`,
  };
}
