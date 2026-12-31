// The public demo: every visitor gets a desk of their own, with its own record and its own Meko datapacks, so nobody sees
// or changes what somebody else does. A desk nobody has looked at for a while is put away and its datapacks are deleted.
import { randomBytes } from 'node:crypto';
import { DeskError } from '../desk/errors.ts';
import type { DeskDb } from '../desk/db.ts';
import type { MemoryStore } from '../desk/store.ts';
import { LlmError, type Llm, type LlmReply, type LlmRequest } from '../llm/llm.ts';
import { Room, type Limits } from '../room.ts';
import { deskApi } from '../api.ts';
import { fillWeek } from './seed.ts';
import { Story } from './story.ts';

type SharedModel = Llm & { recorded?(req: LlmRequest): boolean };
export type Visit = { key: string; agentKey: string; room: Room; story: Story; ready: Promise<void>; seen: number; posts: number[] };
export type RoomsOptions = { max?: number; idleMs?: number; keepMs?: number; liveCalls?: number; postsPerMinute?: number; limits?: Limits; pauseMs?: number; now?: () => number };

const KEY = /^[\w-]{22}$/;
export const newKey = () => randomBytes(16).toString('base64url');

// The free model is shared by everybody, so one visitor gets a fixed number of new replies. Recorded ones are free.
class VisitorLlm implements Llm {
  readonly label: string;
  private readonly inner: SharedModel;
  private left: number;
  constructor(inner: SharedModel, left: number) { this.inner = inner; this.left = left; this.label = inner.label; }
  async complete(req: LlmRequest): Promise<LlmReply> {
    if (!this.inner.recorded?.(req) && this.left-- <= 0) throw new LlmError('daily_limit', 'this demo desk has used its share of the model');
    return this.inner.complete(req);
  }
}

export class Rooms {
  private readonly visits = new Map<string, Visit>();
  private readonly byAgent = new Map<string, Visit>();
  private readonly make: () => { store: MemoryStore; db: DeskDb };
  private readonly llm?: SharedModel;
  private readonly o: Required<RoomsOptions>;
  constructor(make: () => { store: MemoryStore; db: DeskDb }, llm?: SharedModel, o: RoomsOptions = {}) {
    this.make = make; this.llm = llm;
    this.o = { max: 40, idleMs: 45 * 60_000, keepMs: 5 * 60_000, liveCalls: 25, postsPerMinute: 120, limits: { cards: 80, actions: 30, requests: 10 }, pauseMs: 1300, now: () => Date.now(), ...o };
  }
  get size() { return this.visits.size; }

  private open(): Pick<Visit, 'room' | 'story'> {
    const { store, db } = this.make();
    const room = new Room(store, db, this.llm && new VisitorLlm(this.llm, this.o.liveCalls), this.o.limits);
    return { room, story: new Story(room, this.o.pauseMs, this.o.now) };
  }
  // The visitor's desk, opened on their first look. Two requests at once get the same one.
  async enter(key: string): Promise<Visit> {
    if (!KEY.test(key)) throw new DeskError('bad_input', 'not a demo key');
    let v = this.visits.get(key);
    if (!v) {
      this.sweep();
      if (this.visits.size >= this.o.max) {
        const oldest = [...this.visits.values()].reduce((a, b) => (a.seen <= b.seen ? a : b));
        if (this.o.now() - oldest.seen < this.o.keepMs) throw new DeskError('not_open', 'Every demo desk is taken right now. Try again in a few minutes.');
        this.leave(oldest);
      }
      v = { key, agentKey: newKey(), ...this.open(), ready: Promise.resolve(), seen: this.o.now(), posts: [] };
      this.visits.set(key, v); this.byAgent.set(v.agentKey, v);
      v.ready = v.story.begin();
      v.ready.catch(() => this.leave(v!));
    }
    v.seen = this.o.now();
    await v.ready;
    return v;
  }
  // A visitor's own agent knows only the agent key. It can ask, never answer or approve.
  agent(key: string): Visit | undefined {
    const v = this.byAgent.get(key);
    if (v) v.seen = this.o.now();
    return v;
  }
  // The same visitor, a new morning. Connected agents keep their address.
  async restart(v: Visit) {
    this.swap(v, this.open());
    v.ready = v.story.begin();
    await v.ready;
  }
  // The same visitor, with a whole week already on the desk. The old desk stays until the new one is filled.
  async week(v: Visit) {
    const next = this.open();
    try {
      await fillWeek(async (path, body, person = 'mina') => (await deskApi(next.room, body === undefined ? 'GET' : 'POST', path.split('/').slice(2), (body ?? {}) as Record<string, unknown>, person ?? undefined)).data, async () => undefined);
    } catch (e) { void next.room.discard(); throw e; }
    next.story.finish();
    this.swap(v, next);
  }
  private swap(v: Visit, next: Pick<Visit, 'room' | 'story'>) {
    const old = v.room;
    for (const a of old.outside) next.room.connect(a.id);
    Object.assign(v, next);
    void old.discard();
  }
  // Too many changes in one minute come from a script, not from a visitor.
  allow(v: Visit) {
    const t = this.o.now();
    v.posts = v.posts.filter((at) => t - at < 60_000);
    if (v.posts.length >= this.o.postsPerMinute) return false;
    v.posts.push(t);
    return true;
  }
  sweep() { for (const v of [...this.visits.values()]) if (this.o.now() - v.seen > this.o.idleMs) this.leave(v); }
  private leave(v: Visit) {
    this.visits.delete(v.key); this.byAgent.delete(v.agentKey);
    void v.room.discard();
  }
  async close() { await Promise.all([...this.visits.values()].map((v) => { this.visits.delete(v.key); this.byAgent.delete(v.agentKey); return v.room.discard(); })); }
}
