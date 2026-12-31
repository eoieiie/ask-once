// Agent-to-agent requests. TEXT-01 the full text is kept with its length and sha256, HAND-01 states and a bare
// "Received." on accept, EVID-01 "done" needs evidence, CLAIM-01 no "done" talk before it is done,
// LEDG-02 a request whose agent stopped is picked up by another agent from the record.
import { claimViolation, step, type State } from '../lib/hand.ts';
import { sha256, type LedgerRow } from './db.ts';
import { DeskError } from './errors.ts';
import type { DeskCtx } from './ctx.ts';

export const STALL_MS = 30 * 60_000;
export const RECEIVED = 'Received.';

export type AgentRequest = {
  id: string; from: string; to: string; text: string; chars: number; sha256: string;
  state: State; evidence: string[]; messages: Array<{ by: string; text: string; at: string }>;
  createdAt: string; updatedAt: string; stoppedAt?: string; handovers: Array<{ from: string; to: string; at: string }>;
  declineReason?: string;
};

export class Requests {
  readonly items: AgentRequest[];
  private readonly ctx: DeskCtx;
  constructor(ctx: DeskCtx) { this.ctx = ctx; this.items = ctx.db.list<AgentRequest>('request'); }
  get(id: string): AgentRequest {
    const r = this.items.find((x) => x.id === id);
    if (!r) throw new DeskError('not_found', `no request ${id}`);
    return r;
  }
  private save(r: AgentRequest) { r.updatedAt = this.ctx.iso(); this.ctx.db.put('request', r.id, r); }
  private move(r: AgentRequest, e: Parameters<typeof step>[1]) {
    try { r.state = step({ id: r.id, requester: r.from, receiver: r.to, state: r.state }, e).state; } catch (err) {
      const msg = (err as Error).message;
      this.ctx.log(`agent:${e.by}`, 'request_refused', r.id, { event: e.type, why: msg.split(':')[0] });
      throw new DeskError(msg.startsWith('EVID-01') || msg.includes('needs a reason') ? 'bad_input' : 'not_open', msg);
    }
  }
  private mustBeReceiver(r: AgentRequest, by: string) {
    if (r.to !== by) throw new DeskError('forbidden', `${by} is not working on ${r.id}`);
  }

  create(from: string, to: string, text: string): AgentRequest {
    if (from === to) throw new DeskError('bad_input', 'an agent cannot ask itself');
    if (text.trim() === '') throw new DeskError('bad_input', 'request text is empty');
    const at = this.ctx.iso();
    const r: AgentRequest = { id: this.ctx.id('request'), from, to, text, chars: [...text].length, sha256: sha256(text), state: 'new', evidence: [], messages: [], createdAt: at, updatedAt: at, handovers: [] };
    this.items.push(r); this.save(r);
    this.ctx.log(`agent:${from}`, 'request_new', r.id, { to, chars: r.chars, sha256: r.sha256 });
    return r;
  }

  // TEXT-01: what is read back is what was written, checked by length and fingerprint.
  read(id: string): { request: AgentRequest; intact: boolean } {
    const r = this.get(id);
    return { request: r, intact: [...r.text].length === r.chars && sha256(r.text) === r.sha256 };
  }

  accept(id: string, by: string): AgentRequest {
    const r = this.get(id); this.mustBeReceiver(r, by);
    this.move(r, { type: 'accept', by });
    r.messages.push({ by, text: RECEIVED, at: this.ctx.iso() });
    this.save(r); this.ctx.log(`agent:${by}`, 'request_accepted', r.id, {});
    return r;
  }

  say(id: string, by: string, text: string): AgentRequest {
    const r = this.get(id); this.mustBeReceiver(r, by);
    if (claimViolation(r.state, text)) {
      this.ctx.log(`agent:${by}`, 'claim_blocked', r.id, { state: r.state });
      throw new DeskError('forbidden', `CLAIM-01: ${r.id} is ${r.state}; do not say it is done`);
    }
    r.messages.push({ by, text, at: this.ctx.iso() });
    this.save(r); this.ctx.log(`agent:${by}`, 'request_message', r.id, { chars: text.length });
    return r;
  }

  finish(id: string, by: string, evidence: string[]): AgentRequest {
    const r = this.get(id); this.mustBeReceiver(r, by);
    this.move(r, { type: 'finish', by, evidence });
    r.evidence = evidence.filter((x) => x.trim() !== '');
    this.save(r); this.ctx.log(`agent:${by}`, 'request_done', r.id, { evidence: r.evidence.length });
    return r;
  }

  decline(id: string, by: string, reason: string): AgentRequest {
    const r = this.get(id); this.mustBeReceiver(r, by);
    this.move(r, { type: 'decline', by, reason });
    r.declineReason = reason;
    this.save(r); this.ctx.log(`agent:${by}`, 'request_declined', r.id, {});
    return r;
  }

  // Simulates an agent that dies half-way. A real one is noticed by silence (STALL_MS without an update).
  stop(id: string, by: string): AgentRequest {
    const r = this.get(id); this.mustBeReceiver(r, by);
    if (r.state !== 'accepted') throw new DeskError('not_open', `${r.id} is ${r.state}`);
    r.stoppedAt = this.ctx.iso();
    this.save(r); this.ctx.log(`agent:${by}`, 'agent_stopped', r.id, {});
    return r;
  }

  stalled(r: AgentRequest, nowIso = this.ctx.iso()): boolean {
    return r.state === 'accepted' && (r.stoppedAt !== undefined || Date.parse(nowIso) - Date.parse(r.updatedAt) > STALL_MS);
  }

  // LEDG-02: the new agent gets the full text (checked) and every ledger row of the request.
  takeover(id: string, by: string): { request: AgentRequest; intact: boolean; trail: LedgerRow[] } {
    const r = this.get(id);
    if (by === r.to) throw new DeskError('bad_input', `${by} already has ${r.id}`);
    if (!this.stalled(r)) {
      this.ctx.log(`agent:${by}`, 'takeover_refused', r.id, { state: r.state });
      throw new DeskError('not_open', `${r.id} is ${r.state} and its agent is still working`);
    }
    const at = this.ctx.iso();
    r.handovers.push({ from: r.to, to: by, at });
    r.to = by; r.stoppedAt = undefined;
    r.messages.push({ by, text: RECEIVED, at });
    this.save(r);
    this.ctx.log(`agent:${by}`, 'request_taken_over', r.id, { from: r.handovers.at(-1)!.from });
    const { intact } = this.read(id);
    return { request: r, intact, trail: this.ctx.db.ledger({ subjects: [r.id] }) };
  }
}
