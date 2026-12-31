// Keeps model use inside the free tier: an identical request goes out once (temperature 0) and its reply is
// kept on a tape, calls are spaced, a per-minute 429 waits and retries, and every call and token is counted.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { LlmError, type Llm, type LlmReply, type LlmRequest } from './llm.ts';
import { requestKey } from './recorded.ts';

export type Meter = { calls: number; reused: number; failed: number; input: number; output: number };
export const newMeter = (): Meter => ({ calls: 0, reused: 0, failed: 0, input: 0, output: 0 });
type Tape = Record<string, { at: string; reply: LlmReply }>;

export class BudgetLlm implements Llm {
  readonly label: string;
  readonly sent: Meter = newMeter();   // real calls to the API
  meter: Meter = newMeter();           // what the current task used, reused replies included
  scope = '';                          // a run of its own: a reply kept in one run is not used in another
  private readonly inner: Llm;
  private readonly tape: Tape;
  private readonly file?: string;
  private readonly gapMs: number;
  private readonly maxCalls: number;
  private readonly wait: (ms: number) => Promise<void>;
  private last = 0;
  constructor(inner: Llm, o: { file?: string; gapMs?: number; maxCalls?: number; wait?: (ms: number) => Promise<void> } = {}) {
    this.inner = inner; this.label = inner.label; this.file = o.file;
    this.gapMs = o.gapMs ?? 4500; this.maxCalls = o.maxCalls ?? 250;
    this.wait = o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.tape = o.file && existsSync(o.file) ? JSON.parse(readFileSync(o.file, 'utf8')) : {};
  }
  get tapeSize() { return Object.keys(this.tape).length; }
  async complete(req: LlmRequest): Promise<LlmReply> {
    const key = this.scope + requestKey(req);
    const kept = this.tape[key];
    if (kept) { this.meter.reused++; this.meter.input += kept.reply.usage.input; this.meter.output += kept.reply.usage.output; return kept.reply; }
    for (let attempt = 0; ; attempt++) {
      if (this.sent.calls >= this.maxCalls) {
        this.sent.failed++; this.meter.failed++; // a call that was never sent is still a question the model did not answer
        throw new LlmError('daily_limit', `cap of ${this.maxCalls} calls for this run reached`);
      }
      const gap = this.last + this.gapMs - Date.now();
      if (gap > 0) await this.wait(gap);
      this.last = Date.now();
      this.sent.calls++; this.meter.calls++;
      try {
        const reply = await this.inner.complete(req);
        for (const m of [this.sent, this.meter]) { m.input += reply.usage.input; m.output += reply.usage.output; }
        this.tape[key] = { at: new Date().toISOString(), reply };
        if (this.file) writeFileSync(this.file, JSON.stringify(this.tape, null, 1) + '\n');
        return reply;
      } catch (e) {
        if (e instanceof LlmError && (e.code === 'rate_limited' || e.code === 'busy') && attempt < 3) { await this.wait(20_000 * (attempt + 1)); continue; }
        this.sent.failed++; this.meter.failed++;
        throw e;
      }
    }
  }
}
