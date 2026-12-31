// Model adapter contract (task 4). Every reply carries token counts so the run log can show them (TRACE-01).
export type LlmUsage = { input: number; output: number };
export type LlmReply = { text: string; usage: LlmUsage; model: string };
export type LlmRequest = { system: string; prompt: string; schema?: Record<string, unknown> };
export interface Llm {
  readonly label: string;
  complete(req: LlmRequest): Promise<LlmReply>;
}
export class LlmError extends Error {
  readonly code: 'daily_limit' | 'rate_limited' | 'busy' | 'timeout' | 'http' | 'empty' | 'bad_json' | 'bad_answer' | 'meta_talk' | 'not_recorded';
  constructor(code: LlmError['code'], message: string) { super(message); this.code = code; }
}

// On the desk an agent waits for its turn, and most agents give up on a tool after a minute. So a model gets 15 seconds
// there; after that the desk goes on without it, which means the person is asked.
export const inTime = (ms = 15_000) => async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) }), text = await r.text();
    return { status: r.status, text: async () => text };
  } catch (e) { throw (e as Error).name === 'TimeoutError' ? new LlmError('timeout', `no reply within ${ms / 1000} seconds`) : e; }
};
