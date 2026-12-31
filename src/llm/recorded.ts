// Record real model replies once, replay them in tests and in "run it again from the record" (TRACE-04).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { LlmError, type Llm, type LlmReply, type LlmRequest } from './llm.ts';

export const requestKey = (r: LlmRequest) => createHash('sha256').update(JSON.stringify([r.system, r.prompt, r.schema ?? null])).digest('hex');
type Tape = Record<string, { at: string; reply: LlmReply }>;

export class RecordingLlm implements Llm {
  readonly label: string;
  private readonly inner: Llm; private readonly file: string;
  constructor(inner: Llm, file: string) { this.inner = inner; this.file = file; this.label = `${inner.label}, recorded`; }
  async complete(req: LlmRequest): Promise<LlmReply> {
    const reply = await this.inner.complete(req);
    const tape: Tape = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
    tape[requestKey(req)] = { at: new Date().toISOString(), reply };
    writeFileSync(this.file, JSON.stringify(tape, null, 2) + '\n');
    return reply;
  }
}

export class ReplayLlm implements Llm {
  readonly label = 'recorded replies';
  private readonly tape: Tape;
  constructor(tape: Tape | string) { this.tape = typeof tape === 'string' ? JSON.parse(readFileSync(tape, 'utf8')) : tape; }
  async complete(req: LlmRequest): Promise<LlmReply> {
    const hit = this.tape[requestKey(req)];
    if (!hit) throw new LlmError('not_recorded', 'no recorded reply for this request');
    return hit.reply;
  }
}

// Fixed replies by request kind (decision check, waiting questions, card rewrite or failure cause): screen tests use it so a flow never depends on a live model.
export class FixedLlm implements Llm {
  readonly label = 'fixed replies';
  private readonly replies: { cause?: string; judge?: string; waiting?: string; rewrite?: string };
  constructor(replies: { cause?: string; judge?: string; waiting?: string; rewrite?: string }) { this.replies = replies; }
  async complete(req: LlmRequest): Promise<LlmReply> {
    const fields = (req.schema as { properties?: object } | undefined)?.properties ?? {};
    const kind = 'verdicts' in fields ? 'judge' : 'waiting' in fields ? 'waiting' : 'blockedIfLate' in fields ? 'rewrite' : 'cause';
    const text = this.replies[kind];
    if (text === undefined) throw new LlmError('not_recorded', `no fixed ${kind} reply`);
    return { text, usage: { input: 0, output: 0 }, model: 'fixed' };
  }
}
