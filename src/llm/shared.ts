// One free-tier model for many visitors: a reply already recorded is used again, the same question asked twice at once
// is one call, and a minute's budget keeps the desk under the free limit. When the budget is spent the desk goes on
// without a model for that step: it asks the person, or lets them pick the cause by hand.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { LlmError, type Llm, type LlmReply, type LlmRequest } from './llm.ts';
import { requestKey } from './recorded.ts';

type Tape = Record<string, { at: string; reply: LlmReply }>;
export type SharedOptions = { tape?: string; write?: boolean; perMinute?: number; keep?: number; retryMs?: number; now?: () => number };

export class SharedLlm implements Llm {
  readonly label: string;
  readonly used = { recorded: 0, live: 0, refused: 0 };
  private readonly inner?: Llm;
  private readonly known = new Map<string, { at: string; reply: LlmReply }>();
  private readonly flying = new Map<string, Promise<LlmReply>>();
  private readonly o: Required<Pick<SharedOptions, 'perMinute' | 'keep' | 'retryMs' | 'now'>> & SharedOptions;
  private calls: number[] = [];
  constructor(inner: Llm | undefined, o: SharedOptions = {}) {
    this.inner = inner; this.o = { ...o, perMinute: o.perMinute ?? 14, keep: o.keep ?? 2000, retryMs: o.retryMs ?? 1500, now: o.now ?? (() => Date.now()) };
    if (o.tape && existsSync(o.tape)) for (const [k, v] of Object.entries(JSON.parse(readFileSync(o.tape, 'utf8')) as Tape)) this.known.set(k, v);
    this.label = inner?.label ?? 'recorded replies';
  }

  // A recorded reply costs nothing; a visitor's own budget (src/demo/rooms.ts) counts only the others.
  recorded(req: LlmRequest) { return this.known.has(requestKey(req)); }

  // The minute's budget covers retries too. A model that is busy for a moment gets one more try.
  private async live(req: LlmRequest, retry = true): Promise<LlmReply> {
    const t = this.o.now();
    this.calls = this.calls.filter((at) => t - at < 60_000);
    if (this.calls.length >= this.o.perMinute) { this.used.refused++; throw new LlmError('rate_limited', 'the free model is busy this minute'); }
    this.calls.push(t);
    try { return await this.inner!.complete(req); } catch (e) {
      if (!retry || !(e instanceof LlmError) || e.code !== 'busy') throw e;
      await new Promise((r) => setTimeout(r, this.o.retryMs));
      return this.live(req, false);
    }
  }

  async complete(req: LlmRequest): Promise<LlmReply> {
    const key = requestKey(req);
    const hit = this.known.get(key);
    if (hit) { this.used.recorded++; return hit.reply; }
    const same = this.flying.get(key);
    if (same) return same;
    if (!this.inner) throw new LlmError('not_recorded', 'no recorded reply for this request');
    const p = this.live(req).then((reply) => {
      this.used.live++;
      this.known.set(key, { at: new Date(this.o.now()).toISOString(), reply });
      if (this.known.size > this.o.keep) this.known.delete(this.known.keys().next().value!);
      if (this.o.write && this.o.tape) writeFileSync(this.o.tape, JSON.stringify(Object.fromEntries(this.known), null, 1) + '\n');
      return reply;
    }).finally(() => this.flying.delete(key));
    this.flying.set(key, p);
    return p;
  }
}
