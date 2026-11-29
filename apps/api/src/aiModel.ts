// The one place that talks to the AI service (Google Gemini, over its REST API).

import { HttpError } from './http.js';

export interface AiRequest {
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  /** JSON schema the reply must follow. */
  schema: Record<string, unknown>;
}

export interface AiReply {
  output: unknown;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** Sends one request to the model. Tests pass a fake. */
export type AiModel = (request: AiRequest) => Promise<AiReply>;

/** Who the records go to, and on what terms. Farmers agree to this exactly: a change asks them again. */
export interface AiService {
  id: string;
  company: string;
  /** The company may use what is sent to improve its products, and its people may read it (Gemini's free tier). */
  mayTrain: boolean;
  /** Farmer account ids that may use it, or 'all'. On the free tier: made-up farms only. */
  accounts: 'all' | ReadonlySet<string>;
  model: AiModel;
}

export const mayUse = (service: AiService, owner: string) => service.accounts === 'all' || service.accounts.has(owner);

export const GEMINI_MODEL = 'gemini-3.8-flash';
const GEMINI_URL = 'https://generativelanguage.googleapis.com';
/** The lighter, faster model, tried once when the main one is overloaded or too slow. */
export const GEMINI_FALLBACK = 'gemini-3.5-flash-lite';
// Supabase closes a request at 150 s: both tries, and the pause between them, end well before that.
const FIRST_TRY_MS = 55_000;
const RETRY_PAUSE_MS = 1_000;
const SECOND_TRY_MS = 45_000;
/** Thinking counts towards this too. */
const MAX_OUTPUT_TOKENS = 16_000;

export class AiUnavailable extends HttpError {
  constructor(message: string) {
    super(503, 'ai_unavailable', message);
  }
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  modelVersion?: string;
}

export interface GeminiOptions {
  apiKey: string;
  /** True once the Google project has billing on: then Google does not use what is sent. Assume not. */
  paid?: boolean;
  /** Free tier only: the demo accounts, as farmer account ids separated by commas, or "all". None listed: nobody. */
  demoAccounts?: string;
  model?: string;
  /** Tried once if the main model is overloaded or slow; '' for none. */
  fallback?: string;
  /** For tests. */
  url?: string;
}

/** A failure worth one more try on the lighter model: Google overloaded or slow (its advice for these is to retry). */
class TryAgain extends AiUnavailable {}

export function gemini({ apiKey, paid = false, demoAccounts = '', model = GEMINI_MODEL, fallback = GEMINI_FALLBACK, url = GEMINI_URL }: GeminiOptions): AiService {
  async function attempt(modelId: string, timeoutMs: number, { system, messages, schema }: AiRequest, thinking?: 'LOW' | 'MEDIUM'): Promise<AiReply> {
    let res: Response;
    let body: GeminiResponse & { error?: { status?: string; message?: string } };
    try {
      res = await fetch(`${url}/v1beta/models/${encodeURIComponent(modelId)}:generateContent`, {
        method: 'POST',
        // In a header, never in the address, so it cannot end up in a log.
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
          generationConfig: {
            maxOutputTokens: MAX_OUTPUT_TOKENS,
            responseMimeType: 'application/json',
            responseJsonSchema: schema,
            // Less thinking: these answers are short, and the default made replies slower than the server allows.
            ...(thinking && { thinkingConfig: { thinkingLevel: thinking } }),
          },
        }),
      });
      body = await res.json().catch(() => ({}));
    } catch (err) {
      console.error('AI request failed', modelId, (err as Error).name);
      throw new TryAgain('The AI did not answer in time. Try again later.');
    }

    if (!res.ok) {
      const reason = body.error?.message ?? '';
      // Google's message, never the key: it is only ever in a header.
      console.error('AI request refused', modelId, res.status, body.error?.status, reason.slice(0, 200));
      if (res.status === 401 || res.status === 403 || /api key/i.test(reason)) throw new AiUnavailable('The AI is not set up correctly on the server.');
      if (res.status === 429) throw new TryAgain('The AI is busy, or has reached its free limit for now. Try again later.');
      if (res.status >= 500 || (res.status === 400 && /thinking/i.test(reason))) throw new TryAgain('The AI is busy right now. Try again in a few minutes.');
      throw new AiUnavailable('The AI did not answer. Try again later.');
    }

    const candidate = body.candidates?.[0];
    const finish = candidate?.finishReason;
    if (body.promptFeedback?.blockReason || !candidate || ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'LANGUAGE'].includes(finish ?? '')) {
      throw new AiUnavailable('The AI could not answer that. Your records and warnings still work as usual.');
    }
    if (finish === 'MAX_TOKENS') throw new AiUnavailable('The AI’s answer was cut off. Try again.');
    if (finish && finish !== 'STOP') throw new AiUnavailable('The AI did not finish its answer. Try again.');

    const text = (candidate.content?.parts ?? []).map((p) => (p.thought ? '' : (p.text ?? ''))).join('');
    let output: unknown;
    try {
      output = JSON.parse(text);
    } catch {
      throw new AiUnavailable('The AI’s answer could not be read. Try again.');
    }
    const u = body.usageMetadata ?? {};
    return {
      output,
      model: body.modelVersion ?? modelId,
      inputTokens: u.promptTokenCount ?? 0,
      outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
    };
  }

  const call: AiModel = async (request) => {
    try {
      // The light model answers in seconds, so it can afford to think more; the larger one was too slow even at low.
      return await attempt(model, FIRST_TRY_MS, request, /flash-lite/.test(model) ? 'MEDIUM' : 'LOW');
    } catch (err) {
      if (!(err instanceof TryAgain) || !fallback || fallback === model) throw err;
      await new Promise((r) => setTimeout(r, RETRY_PAUSE_MS));
      return attempt(fallback, SECOND_TRY_MS, request);
    }
  };
  // Google's terms say not to send confidential or personal information to the free tier, so real farms never do.
  const demo = new Set(demoAccounts.split(',').map((id) => id.trim().toLowerCase()).filter(Boolean));
  // "all" is for a project where every account is a demo; farmers are still told Google may use what is sent.
  const everyone = paid || demoAccounts.trim().toLowerCase() === 'all';
  return { id: paid ? 'gemini-paid' : 'gemini-free', company: 'Google', mayTrain: !paid, accounts: everyone ? 'all' : demo, model: call };
}
