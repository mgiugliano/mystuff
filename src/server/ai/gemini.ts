import {
  buildExtractionSystemPrompt,
  parseAIJsonResult,
  type ImageInput,
} from './types.js';
import type { AIAnalyzeResult, AIConfig } from '../../shared/types.js';

export async function analyzeWithGemini(
  ai: AIConfig,
  images: ImageInput[],
  hint?: string
): Promise<AIAnalyzeResult> {
  const model = ai.geminiVisionModel || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(ai.geminiApiKey)}`;

  const parts: Array<Record<string, unknown>> = [
    { text: buildExtractionSystemPrompt(hint) },
  ];
  for (const img of images) {
    parts.push({
      inline_data: {
        mime_type: img.mimeType,
        data: img.base64,
      },
    });
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    }),
    signal: AbortSignal.timeout(45000),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Gemini Vision error (${res.status}): ${errBody.slice(0, 300)}`);
  }

  const json = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Gemini returned an empty response');
  }
  return parseAIJsonResult(text);
}

export async function completeTextWithGemini(
  ai: AIConfig,
  prompt: string,
  useGoogleSearchGrounding = false
): Promise<string> {
  const model = ai.geminiVisionModel || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(ai.geminiApiKey)}`;

  const payload: Record<string, unknown> = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      ...(useGoogleSearchGrounding
        ? {}
        : { responseMimeType: 'application/json' }),
    },
  };
  if (useGoogleSearchGrounding) {
    payload.tools = [{ google_search: {} }];
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(35000),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Gemini text error (${res.status}): ${errBody.slice(0, 260)}`);
  }

  const json = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const text = (json.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || '')
    .join('\n')
    .trim();
  if (!text) {
    throw new Error('Gemini returned an empty text response');
  }
  return text;
}

export async function embedWithGemini(
  ai: AIConfig,
  text: string
): Promise<number[]> {
  const model = ai.geminiEmbeddingModel || 'text-embedding-004';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:embedContent?key=${encodeURIComponent(ai.geminiApiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: `models/${model}`,
      content: {
        parts: [{ text }],
      },
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Gemini Embedding error (${res.status}): ${errBody.slice(0, 240)}`);
  }

  const json = (await res.json()) as {
    embedding?: { values?: number[] };
  };
  const values = json.embedding?.values;
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Gemini embedding response missing vector values');
  }
  return values;
}

export async function testGeminiConnection(ai: AIConfig): Promise<string> {
  if (!ai.geminiApiKey) {
    throw new Error('Gemini API key is empty');
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    ai.geminiVisionModel || 'gemini-2.5-flash'
  )}?key=${encodeURIComponent(ai.geminiApiKey)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Gemini API check failed (${res.status}): ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as { displayName?: string; name?: string };
  return `Gemini connected (${data.displayName || data.name || ai.geminiVisionModel})`;
}
