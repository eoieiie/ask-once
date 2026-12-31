// Approval queue for anything that leaves the team: send, submit, publish, pay, deploy, share a link.
// GATE-01 nothing runs without a human approval of this exact content, APPR-01 a chat "ok" is not an approval,
// APPR-02 editing the content after approval makes the approval stale, PRIV-01 a person's private fact in
// the content blocks it and names the memory it came from.
import { canExecute, recordApproval, type Actor, type Approval, type OutsideAction } from '../lib/gate.ts';
import { sha256 } from './db.ts';
import { DeskError } from './errors.ts';
import { DESK, personSpace, type DeskCtx } from './ctx.ts';
import { PEOPLE, nameOf } from './agents.ts';
import type { DecisionTrace } from './store.ts';

export type ActionKind = OutsideAction['kind'];
export const ACTION_KINDS: readonly ActionKind[] = ['send', 'submit', 'publish', 'pay', 'deploy', 'share_link'];
const WANTS: Record<ActionKind, string> = { send: 'send a message', submit: 'submit a form', publish: 'publish a post', pay: 'pay', deploy: 'deploy', share_link: 'share a link' };
export type PrivacyHit = { person: string; memoryId: string; fact: string; matched: string[] };
// A private note as its owner's page lists it. Agents are never shown one.
export type PrivateNote = { id: string; person: string; fact: string; phrases: string[]; at: string };
export type ActionState = 'waiting' | 'blocked' | 'approved' | 'rejected' | 'executed';
export type QueuedAction = {
  id: string; kind: ActionKind; agentId: string; to: string; content: string; hash: string; version: number;
  state: ActionState; privacy?: PrivacyHit; blockedReason?: 'private_fact' | 'memory_unavailable';
  notes: Array<{ by: string; text: string; at: string }>;
  createdAt: string; updatedAt: string; executedAt?: string; refusals: Array<{ reason: string; at: string }>;
  trace?: { datapackId: string; conversationId: string; messageId: string }; // TRACE-01: the latest decision trace about this action
};

// Writers and readers of private facts share this stem (same contract as question rules).
export const privateStem = (person: string) => `Private fact about ${person}, never shared outside the team:`;
export const actionHash = (kind: string, to: string, content: string) => sha256(JSON.stringify([kind, to, content]));

export class Approvals {
  readonly items: QueuedAction[];
  readonly records: Approval[];
  readonly notes: PrivateNote[];
  private readonly ctx: DeskCtx;
  constructor(ctx: DeskCtx) {
    this.ctx = ctx;
    this.items = ctx.db.list<QueuedAction>('action');
    this.records = ctx.db.list<Approval>('approval');
    this.notes = ctx.db.list<PrivateNote>('note');
  }
  get(id: string): QueuedAction {
    const a = this.items.find((x) => x.id === id);
    if (!a) throw new DeskError('not_found', `no action ${id}`);
    return a;
  }
  // The latest time this agent put this exact text up, if it still waits or was answered after that time.
  recent(agentId: string, kind: ActionKind, to: string, content: string, since: number): QueuedAction | undefined {
    const hash = actionHash(kind, to, content), a = this.items.filter((x) => x.agentId === agentId && x.hash === hash).at(-1);
    return a && (a.state === 'waiting' || Date.parse(a.updatedAt) >= since) ? a : undefined;
  }
  private save(a: QueuedAction) { this.ctx.db.put('action', a.id, a); }

  // Stored in the person's own datapack, so only the gate (and that person) reads it.
  async rememberPrivate(person: string, fact: string, phrases: string[]): Promise<string> {
    if (!PEOPLE[person]) throw new DeskError('bad_input', `unknown person ${person}`);
    const words = phrases.map((p) => p.trim()).filter(Boolean);
    if (fact.trim() === '' || words.length === 0) throw new DeskError('bad_input', 'a private fact needs text and at least one phrase');
    const id = await this.ctx.store.add(personSpace(person), DESK, `${privateStem(person)} ${fact}`, { type: 'private_fact', person, phrases: JSON.stringify(words) });
    const note: PrivateNote = { id, person, fact: fact.trim(), phrases: words, at: this.ctx.iso() }, same = this.notes.findIndex((n) => n.id === id);
    if (same < 0) this.notes.push(note); else this.notes[same] = note;
    this.ctx.db.put('note', id, note);
    this.ctx.log(`person:${person}`, 'private_fact_saved', id, { person, phrases: words.length });
    return id;
  }

  private async privacyCheck(content: string): Promise<PrivacyHit | undefined> {
    const lower = content.toLowerCase();
    for (const person of Object.keys(PEOPLE)) {
      const hits = await this.ctx.store.search(personSpace(person), DESK, privateStem(person), 20);
      for (const h of hits) {
        if (h.metadata.type !== 'private_fact' || h.metadata.person !== person || typeof h.metadata.phrases !== 'string') continue;
        let phrases: string[] = [];
        try { phrases = JSON.parse(h.metadata.phrases) as string[]; } catch { continue; }
        const matched = phrases.filter((p) => lower.includes(p.toLowerCase()));
        if (matched.length > 0) return { person, memoryId: h.id, fact: h.memory.replace(privateStem(person), '').trim(), matched };
      }
    }
    return undefined;
  }

  // Memory down means the gate cannot tell what is private, so the action stays blocked (fail closed).
  private async screen(a: QueuedAction) {
    a.privacy = undefined; a.blockedReason = undefined;
    try {
      const hit = await this.privacyCheck(a.content);
      if (hit) { a.state = 'blocked'; a.privacy = hit; a.blockedReason = 'private_fact'; }
      else a.state = 'waiting';
    } catch {
      a.state = 'blocked'; a.blockedReason = 'memory_unavailable';
    }
  }

  async propose(agentId: string, kind: ActionKind, to: string, content: string): Promise<QueuedAction> {
    if (!ACTION_KINDS.includes(kind)) throw new DeskError('bad_input', `unknown action kind ${kind}`);
    if (to.trim() === '' || content.trim() === '') throw new DeskError('bad_input', 'an action needs a destination and content');
    const at = this.ctx.iso();
    const a: QueuedAction = { id: this.ctx.id('action'), kind, agentId, to, content, hash: actionHash(kind, to, content), version: 1, state: 'waiting', notes: [], createdAt: at, updatedAt: at, refusals: [] };
    await this.screen(a);
    this.items.push(a);
    this.save(a);
    this.ctx.log(`agent:${agentId}`, a.state === 'blocked' ? 'action_blocked' : 'action_proposed', a.id, { kind, to, hash: a.hash, reason: a.blockedReason, memoryId: a.privacy?.memoryId });
    if (a.privacy) await this.traceAction(a, a.agentId, this.stoppedTrace(a));
    return a;
  }

  // TRACE-01: a stop by the gate and a person's approval are decisions too, so each one leaves a trace.
  private async traceAction(a: QueuedAction, agentId: string, t: DecisionTrace) {
    const ref = await this.ctx.trace(agentId, t);
    if (ref) { a.trace = { datapackId: ref.datapackId, conversationId: ref.conversationId, messageId: ref.messageId }; this.save(a); }
  }
  private request(a: QueuedAction) { return `${nameOf(a.agentId)} asked to ${WANTS[a.kind]}. To: ${a.to}.`; }
  private asked(a: QueuedAction) { return `${this.request(a)} Text: "${a.content}"`; }
  // The gate stopped this text because it repeats a private fact, so neither the text nor the words that matched go into
  // the team's memory. The hash still proves which text it was, and the person reads the text on the desk.
  private stoppedTrace(a: QueuedAction): DecisionTrace {
    const p = a.privacy!, person = nameOf(p.person), agent = nameOf(a.agentId);
    return {
      kind: 'action_stopped', subject: a.id, seed: `${a.id}:v${a.version}`,
      input: `${this.request(a)} The text is not kept here, because it repeats a private fact about ${person}.`,
      output: `Stopped before it left the team: it repeats a private fact about ${person}.`,
      reasoning: `Private facts never leave the team, so ${agent} has to change the text first. Only ${person} can read what it says.`,
      plan: ['Checked the text against private notes.', `Found one of ${person}'s private facts in it.`, 'Kept it from going out until the agent changes it.'],
      metadata: { action_id: a.id, version: a.version, action_kind: a.kind, to: a.to, hash: a.hash, private_memory_id: p.memoryId, person: p.person },
    };
  }

  async edit(id: string, agentId: string, content: string): Promise<QueuedAction> {
    const a = this.get(id);
    if (a.agentId !== agentId) throw new DeskError('forbidden', 'only the agent that proposed it can edit it');
    if (a.state === 'executed') throw new DeskError('already_done', `action ${id} already ran`);
    if (content.trim() === '') throw new DeskError('bad_input', 'content is empty');
    const before = a.hash;
    a.content = content; a.hash = actionHash(a.kind, a.to, content); a.version += 1; a.updatedAt = this.ctx.iso();
    await this.screen(a);
    this.save(a);
    this.ctx.log(`agent:${agentId}`, 'action_edited', a.id, { before, after: a.hash, state: a.state, reason: a.blockedReason });
    if (a.privacy) await this.traceAction(a, a.agentId, this.stoppedTrace(a));
    return a;
  }

  // A chat message on the action. Kept in full, never read by the gate (APPR-01).
  note(id: string, by: string, text: string): QueuedAction {
    const a = this.get(id);
    a.notes.push({ by, text, at: this.ctx.iso() });
    this.save(a);
    this.ctx.log(by, 'action_note', a.id, { chars: text.length });
    return a;
  }

  async decide(id: string, by: Actor, decision: 'approve' | 'reject'): Promise<QueuedAction> {
    const a = this.get(id);
    if (a.state === 'executed') throw new DeskError('already_done', `action ${id} already ran`);
    if (a.state === 'blocked') throw new DeskError('not_open', `action ${id} is blocked (${a.blockedReason}); the agent must change it first`);
    let rec: Approval;
    try { rec = recordApproval(a.id, a.hash, by, decision, this.ctx.iso()); } catch (e) {
      this.ctx.log(`${by.kind}:${by.id}`, 'approval_refused', a.id, { why: 'not_human' });
      throw new DeskError('forbidden', (e as Error).message);
    }
    this.records.push(rec);
    this.ctx.db.put('approval', `${a.id}@${this.records.length}`, rec);
    a.state = decision === 'approve' ? 'approved' : 'rejected'; a.updatedAt = rec.at;
    this.save(a);
    this.ctx.log(`person:${by.id}`, decision === 'approve' ? 'action_approved' : 'action_rejected', a.id, { hash: a.hash });
    const who = nameOf(by.id);
    await this.traceAction(a, DESK, {
      kind: decision === 'approve' ? 'action_approved' : 'action_rejected', subject: a.id, seed: `${a.id}:v${a.version}:${this.records.length}`,
      input: this.asked(a),
      output: decision === 'approve' ? `${who} approved it. It can go out exactly as written.` : `${who} rejected it. It does not go out.`,
      reasoning: decision === 'approve'
        ? `Only a person can let a message leave the team. The approval covers this exact text, so any change needs a new approval.`
        : `Only a person can let a message leave the team, and ${who} said no.`,
      plan: ['Screened the text: no private fact found.', `Waited for a person to decide.`, `${who} ${decision === 'approve' ? 'approved' : 'rejected'} it.`],
      metadata: { action_id: a.id, version: a.version, action_kind: a.kind, to: a.to, hash: a.hash, by: by.id, at: rec.at },
    });
    return a;
  }

  // The demo never sends anything out; "executed" means the gate opened and the run is recorded.
  execute(id: string, agentId: string): QueuedAction {
    const a = this.get(id);
    if (a.agentId !== agentId) {
      this.ctx.log(`agent:${agentId}`, 'execute_refused', a.id, { reason: 'not_proposer' });
      throw new DeskError('forbidden', 'only the agent that proposed it can run it');
    }
    if (a.state === 'executed') throw new DeskError('already_done', `action ${id} already ran`);
    const gate = a.state === 'blocked' ? { ok: false as const, reason: a.blockedReason ?? 'private_fact' } : canExecute({ id: a.id, kind: a.kind, hash: a.hash }, this.records);
    const at = this.ctx.iso();
    if (!gate.ok) {
      a.refusals.push({ reason: gate.reason, at });
      this.save(a);
      this.ctx.log(`agent:${agentId}`, 'execute_refused', a.id, { reason: gate.reason, hash: a.hash });
      throw new DeskError('forbidden', `GATE-01: not run (${gate.reason})`);
    }
    a.state = 'executed'; a.executedAt = at; a.updatedAt = at;
    this.save(a);
    this.ctx.log(`agent:${agentId}`, 'action_executed', a.id, { hash: a.hash, approvedBy: gate.approval.approver.id });
    return a;
  }
}
