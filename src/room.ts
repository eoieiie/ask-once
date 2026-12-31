// One desk with all it needs: its record, its memory, its model, and a queue that changes it one step at a time.
// A team runs one room. In the public demo every visitor gets a room of their own (src/demo/rooms.ts).
import { Desk } from './desk/desk.ts';
import { DeskError } from './desk/errors.ts';
import type { DeskDb } from './desk/db.ts';
import type { MemoryStore } from './desk/store.ts';
import type { Llm } from './llm/llm.ts';
import { modelJudge } from './llm/judge.ts';
import { modelRewriter } from './llm/rewrite.ts';

export type Limits = { cards: number; actions: number; requests: number };
export type OutsideAgent = { id: string; at: string };

export class Room {
  readonly store: MemoryStore;
  readonly db: DeskDb;
  readonly llm?: Llm;
  readonly limits?: Limits;
  desk: Desk;
  closed = false;
  private busy: Promise<void> = Promise.resolve();
  constructor(store: MemoryStore, db: DeskDb, llm?: Llm, limits?: Limits) {
    this.store = store; this.db = db; this.llm = llm; this.limits = limits;
    this.desk = this.open();
  }
  // With a model, the desk checks team memory before asking (ASK-01) and can say a card again in plain words (FEED-04);
  // without one it always asks. It learns either way: every answer is checked against the search that came before it.
  private open() {
    return new Desk(this.store, undefined, this.db, { ...(this.llm ? { judge: modelJudge(this.llm), rewriter: modelRewriter(this.llm) } : {}), learn: true });
  }
  reset() { this.db.newRun(); this.store.clear?.(); this.desk = this.open(); }
  // One change at a time: double clicks queue instead of racing.
  serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const p = this.busy.then(fn);
    this.busy = p.then(() => undefined, () => undefined);
    return p;
  }

  // Real agents that reached this desk over MCP (src/mcp.ts), in the order they came.
  get outside(): OutsideAgent[] { return this.db.list<OutsideAgent>('outside'); }
  connect(agentId: string) {
    if (this.outside.some((a) => a.id === agentId)) return;
    const at = new Date().toISOString();
    this.db.put('outside', agentId, { id: agentId, at });
    this.db.append(`agent:${agentId}`, 'agent_connected', agentId, null, at);
  }

  // A visitor's desk takes only so much. A team's own desk has no limit.
  room(what: keyof Limits) {
    const now = { cards: this.desk.cards.length, actions: this.desk.approvals.items.length, requests: this.desk.requests.items.length }[what];
    if (this.limits && now >= this.limits[what]) throw new DeskError('not_open', 'This demo desk is full. Start over to go on.');
  }

  // A visitor's desk is put away: its datapacks are deleted from memory and its record is closed.
  async discard() {
    this.closed = true;
    await this.serial(() => this.store.discard?.()).catch(() => undefined);
    this.db.close();
  }
}
