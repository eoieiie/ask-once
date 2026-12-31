// Gemini API free tier (design 6). The key is read from a file outside the repo and never logged.
// A daily cap of our own stops calls before the free quota does; a "per day" 429 stops them for the rest of the day.
import { LlmError, type Llm, type LlmReply, type LlmRequest } from './llm.ts';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; text(): Promise<string> }>;
export type GeminiOptions = { apiKey: string; model?: string; maxCallsPerDay?: number; fetchImpl?: FetchLike; now?: () => Date };

export class GeminiLlm implements Llm {
  readonly label: string;
  private readonly opts: Required<Omit<GeminiOptions, 'fetchImpl' | 'now'>> & { fetchImpl: FetchLike; now: () => Date };
  private day = '';
  private calls = 0;
  private stoppedFor = '';
  constructor(o: GeminiOptions) {
    this.opts = { apiKey: o.apiKey, model: o.model || 'gemini-3.5-flash-lite', maxCallsPerDay: o.maxCallsPerDay ?? 200, fetchImpl: o.fetchImpl ?? ((u, i) => fetch(u, i)), now: o.now ?? (() => new Date()) };
    this.label = `Gemini ${this.opts.model} (free tier)`;
  }
  get callsToday() { return this.calls; }

  async complete(req: LlmRequest): Promise<LlmReply> {
    const today = this.opts.now().toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.calls = 0; }
    if (this.stoppedFor === today) throw new LlmError('daily_limit', 'free daily quota reached; automatic calls stopped until tomorrow');
    if (this.calls >= this.opts.maxCallsPerDay) throw new LlmError('daily_limit', `own cap of ${this.opts.maxCallsPerDay} calls a day reached`);
    this.calls++;
    const body = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
      generationConfig: { temperature: 0, ...(req.schema ? { responseMimeType: 'application/json', responseSchema: req.schema } : {}) },
    };
    const res = await this.opts.fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${this.opts.model}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.opts.apiKey }, body: JSON.stringify(body),
    });
    const raw = await res.text();
    if (res.status === 429) {
      if (/PerDay/i.test(raw)) { this.stoppedFor = today; throw new LlmError('daily_limit', 'free daily quota reached; automatic calls stopped until tomorrow'); }
      throw new LlmError('rate_limited', 'too many calls this minute');
    }
    // 500 and 503 mean the service is busy for a moment; the caller may try again later.
    if (res.status === 500 || res.status === 503) throw new LlmError('busy', `Gemini is busy (HTTP ${res.status})`);
    if (res.status !== 200) throw new LlmError('http', `Gemini answered HTTP ${res.status}`);
    let j: any;
    try { j = JSON.parse(raw); } catch { throw new LlmError('bad_json', 'Gemini reply is not JSON'); }
    const text = (j?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
    if (text.trim() === '') throw new LlmError('empty', `empty reply (${j?.candidates?.[0]?.finishReason ?? 'no candidate'})`);
    return { text, model: j?.modelVersion ?? this.opts.model, usage: { input: Number(j?.usageMetadata?.promptTokenCount ?? 0), output: Number(j?.usageMetadata?.candidatesTokenCount ?? 0) } };
  }
}
