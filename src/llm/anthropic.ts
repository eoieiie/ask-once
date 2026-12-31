// Claude through the Anthropic Messages API, used to compare models in the measurement.
// The key comes from an environment variable and is never logged. Claude 5.5 models take no temperature, so none is sent.
// A schema in the request becomes a line in the system prompt asking for one JSON object of that shape.
import { LlmError, type Llm, type LlmReply, type LlmRequest } from './llm.ts';
import type { FetchLike } from './gemini.ts';

// Dollars per million tokens, input and output, from the official price list (checked 2026-12-19).
export const CLAUDE_PRICES: Record<string, [number, number]> = { 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5] };
export type AnthropicOptions = { apiKey: string; model: string; maxTokens?: number; maxUsd?: number; fetchImpl?: FetchLike };

export function claudeDollars(model: string, input: number, output: number): number | null {
  const p = CLAUDE_PRICES[model];
  return p ? (input * p[0] + output * p[1]) / 1e6 : null;
}

const errorType = (raw: string) => { try { const t = JSON.parse(raw)?.error?.type; return typeof t === 'string' ? `, ${t}` : ''; } catch { return ''; } };

export class AnthropicLlm implements Llm {
  readonly label: string;
  spentUsd = 0;
  private readonly o: Required<Omit<AnthropicOptions, 'fetchImpl'>> & { fetchImpl: FetchLike };
  constructor(o: AnthropicOptions) {
    if (!o.apiKey) throw new LlmError('http', 'no Anthropic key in the environment');
    this.o = { apiKey: o.apiKey, model: o.model, maxTokens: o.maxTokens ?? 600, maxUsd: o.maxUsd ?? 5, fetchImpl: o.fetchImpl ?? ((u, i) => fetch(u, i)) };
    this.label = `Claude ${o.model}`;
  }

  async complete(req: LlmRequest): Promise<LlmReply> {
    if (this.spentUsd >= this.o.maxUsd) throw new LlmError('daily_limit', `own cap of $${this.o.maxUsd} reached`);
    const system = req.schema ? `${req.system}\n\nAnswer with one JSON object of this shape, without code fences:\n${JSON.stringify(req.schema)}` : req.system;
    const res = await this.o.fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': this.o.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: this.o.model, max_tokens: this.o.maxTokens, system, messages: [{ role: 'user', content: req.prompt }] }),
    });
    const raw = await res.text();
    if (res.status === 429) throw new LlmError('rate_limited', 'too many calls this minute');
    if (res.status === 500 || res.status === 503 || res.status === 529) throw new LlmError('busy', `Claude is busy (HTTP ${res.status})`);
    if (res.status !== 200) throw new LlmError('http', `Claude answered HTTP ${res.status}${errorType(raw)}`);
    let j: any;
    try { j = JSON.parse(raw); } catch { throw new LlmError('bad_json', 'Claude reply is not JSON'); }
    const u = j?.usage ?? {};
    const input = Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
    const output = Number(u.output_tokens ?? 0);
    this.spentUsd += claudeDollars(this.o.model, input, output) ?? 0;
    const text = (Array.isArray(j?.content) ? j.content : []).filter((b: { type?: string }) => b?.type === 'text').map((b: { text?: string }) => b.text ?? '').join('');
    if (text.trim() === '') throw new LlmError('empty', `empty reply (${j?.stop_reason ?? 'no content'})`);
    return { text, model: j?.model ?? this.o.model, usage: { input, output } };
  }
}
