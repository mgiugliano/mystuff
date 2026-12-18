import {
  buildExtractionSystemPrompt,
  parseAIJsonResult,
  type ImageInput,
} from './types.js';
import type { AIAnalyzeResult, AIConfig } from '../../shared/types.js';

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://127.0.0.1:8000/v1';
  return trimmed;
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey && apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

export async function analyzeWithOpenAICompat(
  ai: AIConfig,
  images: ImageInput[],
  hint?: string
): Promise<AIAnalyzeResult> {
  const baseUrl = normalizeBaseUrl(ai.openaiCompatBaseUrl);
  const url = `${baseUrl}/chat/completions`;

  const contentParts: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: buildExtractionSystemPrompt(hint),
    },
  ];

  for (const img of images) {
    contentParts.push({
      type: 'image_url',
      image_url: {
        url: `data:${img.mimeType};base64,${img.base64}`,
      },
    });
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: buildAuthHeaders(ai.openaiCompatApiKey),
    body: JSON.stringify({
      model: ai.openaiCompatVisionModel,
      messages: [
        {
          role: 'user',
          content: images.length > 0 ? contentParts : buildExtractionSystemPrompt(hint),
        },
      ],
      temperature: 0.2,
      max_tokens: 2500,
    }),
    signal: AbortSignal.timeout(90000),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(
      `Local/Tailscale AI error (${res.status} from ${baseUrl}): ${errBody.slice(0, 300)}`
    );
  }

  const json = (await res.json()) as {
    choices?: Array<{
      message?: { content?: string };
    }>;
  };
  const text = json.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error(`Empty response from OpenAI-compatible model at ${baseUrl}`);
  }
  return parseAIJsonResult(text);
}

export async function completeTextWithOpenAICompat(
  ai: AIConfig,
  prompt: string
): Promise<string> {
  const baseUrl = normalizeBaseUrl(ai.openaiCompatBaseUrl);
  const url = `${baseUrl}/chat/completions`;

  const res = await fetch(url, {
    method: 'POST',
    headers: buildAuthHeaders(ai.openaiCompatApiKey),
    body: JSON.stringify({
      model: ai.openaiCompatVisionModel,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      max_tokens: 1800,
    }),
    signal: AbortSignal.timeout(45000),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(
      `Local/Tailscale text AI error (${res.status} from ${baseUrl}): ${errBody.slice(0, 260)}`
    );
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = json.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new Error(`Empty text response from ${baseUrl}`);
  }
  return text;
}

export async function embedWithOpenAICompat(
  ai: AIConfig,
  text: string
): Promise<number[]> {
  const baseUrl = normalizeBaseUrl(ai.openaiCompatEmbeddingBaseUrl || ai.openaiCompatBaseUrl);
  const url = `${baseUrl}/embeddings`;

  const res = await fetch(url, {
    method: 'POST',
    headers: buildAuthHeaders(ai.openaiCompatEmbeddingApiKey || ai.openaiCompatApiKey),
    body: JSON.stringify({
      model: ai.openaiCompatEmbeddingModel,
      input: text,
    }),
    signal: AbortSignal.timeout(20000),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(
      `OpenAI-compatible Embedding error (${res.status} from ${baseUrl}): ${errBody.slice(0, 240)}`
    );
  }

  const json = (await res.json()) as {
    data?: Array<{ embedding?: number[] }>;
  };
  const vec = json.data?.[0]?.embedding;
  if (!Array.isArray(vec) || vec.length === 0) {
    throw new Error(`No embedding vector returned from ${baseUrl}`);
  }
  return vec;
}

export async function listOpenAICompatModels(
  rawBaseUrl: string,
  apiKey: string
): Promise<string[]> {
  const baseUrl = normalizeBaseUrl(rawBaseUrl);
  const res = await fetch(`${baseUrl}/models`, {
    method: 'GET',
    headers: buildAuthHeaders(apiKey),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Cannot reach ${baseUrl}/models (${res.status}): ${errText.slice(0, 200)}`);
  }

  const json = (await res.json()) as {
    data?: Array<{ id?: string }>;
  };
  return (json.data || [])
    .map((m) => (typeof m.id === 'string' ? m.id : ''))
    .filter(Boolean);
}
