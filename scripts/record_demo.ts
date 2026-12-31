// Records the model's replies for the guided demo: every way a visitor can answer it, and the full week.
// The demo then runs without a key and never waits for the free limit. Each reply is the real model's, asked for by the
// real desk; nothing in the file is written by hand. Goes through it twice, on a real Meko and on the in-memory double the
// tests use, because what memory finds is part of what the model reads. A reply already in the file is not asked for again.
//   bash scripts/with_meko.sh env GEMINI_KEY_FILE=<key file> node scripts/record_demo.ts [file]
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DeskDb } from '../src/desk/db.ts';
import { MekoStore, MemoryStoreDouble, type MemoryStore } from '../src/desk/store.ts';
import { MekoClient } from '../src/meko/client.ts';
import { GeminiLlm } from '../src/llm/gemini.ts';
import { suggestCause } from '../src/llm/cause.ts';
import { SharedLlm } from '../src/llm/shared.ts';
import { LlmError, type Llm, type LlmRequest } from '../src/llm/llm.ts';
import { requestKey } from '../src/llm/recorded.ts';
import type { DeskCard } from '../src/desk/desk.ts';
import { deskApi } from '../src/api.ts';
import { Room } from '../src/room.ts';
import { Story } from '../src/demo/story.ts';
import { fillWeek } from '../src/demo/seed.ts';
import { REPLIES } from '../src/demo/replies.ts';

const file = process.argv[2] ?? REPLIES;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// The free limit is counted by the minute, so calls are spread out here instead of being refused.
class Paced implements Llm {
  readonly label: string;
  private readonly inner: Llm;
  private readonly gapMs: number;
  private free = 0;
  calls = 0;
  constructor(inner: Llm, gapMs: number) { this.inner = inner; this.gapMs = gapMs; this.label = inner.label; }
  async complete(req: LlmRequest) {
    for (let tries = 0; ; tries++) {
      const wait = this.free - Date.now();
      this.free = Math.max(Date.now(), this.free) + this.gapMs;
      if (wait > 0) await sleep(wait);
      try { this.calls++; return await this.inner.complete(req); } catch (e) {
        if (tries >= 4 || !(e instanceof LlmError) || !['busy', 'rate_limited'].includes(e.code)) throw e;
        await sleep(8000 * (tries + 1));
      }
    }
  }
}

if (!process.env.GEMINI_KEY_FILE) throw new Error('set GEMINI_KEY_FILE');
const model = new Paced(new GeminiLlm({ apiKey: readFileSync(process.env.GEMINI_KEY_FILE, 'utf8').trim(), model: process.env.GEMINI_MODEL, maxCallsPerDay: Number(process.env.GEMINI_MAX_CALLS ?? 200) }), 5000);
const shared = new SharedLlm(model, { tape: file, write: true, perMinute: 1000 });
const used = new Set<string>();
const llm: Llm = { label: shared.label, complete: (req) => { used.add(requestKey(req)); return shared.complete(req); } };
const client = new MekoClient({ url: process.env.MEKO_URL!, token: readFileSync(process.env.MEKO_TOKEN_FILE!, 'utf8').trim() });
const STORES: Record<string, () => MemoryStore> = { meko: () => new MekoStore(client, randomBytes(6).toString('hex')), double: () => new MemoryStoreDouble() };
let store = STORES.meko!;
const newRoom = () => new Room(store(), new DeskDb(), llm);
const post = async (room: Room, path: string, body: Record<string, unknown> = {}) => (await deskApi(room, 'POST', path.split('/'), body, 'mina')).data as any;

// One morning, answering each question with the option the picks name in turn; the first is taken when they run out.
type First = { kind: 'text'; text: string } | { kind: 'dont_know' } | { kind: 'again' };
const seen = new Map<string, DeskCard>();
async function morning(picks: number[], first?: First) {
  const room = newRoom(), story = new Story(room, 0), path: string[] = [];
  let turn = 0, asked = 0;
  await story.begin();
  for (let step = 0; step < 400; step++) {
    const g = story.guide();
    if (g.over) break;
    const open = room.desk.cards.findLast((c) => c.state === 'shown');
    const failed = room.desk.cards.find((c) => c.state === 'failed' && !room.desk.cards.some((x) => x.followUpOf === c.card.id));
    if (failed) {
      const f = room.desk.failures.find((x) => x.id === failed.failureId)!;
      const r = room.desk.rules.find((x) => x.id === f.ruleId) ?? await post(room, `failures/${f.id}/draft`).catch(() => post(room, `failures/${f.id}/cause`, { cause: 'unfamiliar_words', words: ['canary', 'p95', 'blast radius'] }));
      if (r.status !== 'approved') { path.push(`rule: ${r.text}`); await post(room, `rules/${r.id}/approve`, { text: r.text }); }
    } else if (open) {
      seen.set(JSON.stringify(open.card.situation + open.card.options.map((o) => o.consequence)), open);
      if (g.reply && asked++ < 2) await post(room, `cards/${open.card.id}/answer`, asked === 1 && first ? first : { kind: 'text', text: g.reply.text });
      else { const o = open.card.options[picks[turn++] ?? 0]!; path.push(o.label); await post(room, `cards/${open.card.id}/answer`, { kind: 'option', optionId: o.id }); }
    } else if (g.next) { path.push('followed'); story.next(); }
    else for (const a of room.desk.approvals.items.filter((x) => x.state === 'waiting')) await post(room, `actions/${a.id}/approve`);
    story.tick();
    await sleep(60);
  }
  const over = !!story.guide().over;
  await room.discard();
  return { over, path };
}

const FIRST: Array<First | undefined> = [undefined, { kind: 'dont_know' }, { kind: 'again' }];
for (const [name, make] of Object.entries(STORES)) {
  store = make;
  for (const first of FIRST) for (const a of [0, 1]) for (const b of [0, 1]) for (const c of [0, 1]) {
    const r = await morning([a, b, c, a], first);
    console.log(`${name} ${first?.kind ?? 'guide'} ${a}${b}${c} ${r.over ? 'over' : 'NOT OVER'} calls=${model.calls} | ${r.path.join(' > ')}`);
  }
  const week = newRoom();
  const w = await fillWeek(async (path, body, person = 'mina') => (await deskApi(week, body === undefined ? 'GET' : 'POST', path.split('/').slice(2), (body ?? {}) as Record<string, unknown>, person ?? undefined)).data, async () => undefined);
  console.log(name, 'week', JSON.stringify({ decided: w.decided, followed: w.followed, cards: w.cards }), `calls=${model.calls}`);
  await week.discard();
}
// "Don't know" is one tap away on every question.
for (const dc of seen.values()) await suggestCause(llm, dc.card, "Don't know").then((s) => console.log(`Don't know: ${s.cause} ${s.words.join(', ')} | ${dc.card.situation.slice(0, 60)}`), (e) => console.log(`Don't know: ${(e as Error).message}`));

// Only what the demo asks today stays in the file.
if (existsSync(file)) writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(readFileSync(file, 'utf8'))).filter(([k]) => used.has(k))), null, 1) + '\n');
console.log(JSON.stringify({ file, replies: used.size, live: shared.used.live, recorded: shared.used.recorded, calls: model.calls }));
process.exit(0);
