// Where the desk keeps approved decisions and question rules.
// MekoStore is the real one. MemoryStoreDouble is a test double for unit tests only.
import { createHash } from 'node:crypto';
import { MekoClient } from '../meko/client.ts';
import { MekoError, type MemoryHit } from '../meko/parse.ts';

export type Space = 'team' | `person:${string}`;

// TRACE-01: one trace for every decision, kept with the team's memory. In Meko it is a conversation turn with
// reasoning, plan and metadata, which the Meko portal shows as a decision trace; model tokens go with it.
export type TraceKind = 'decided' | 'followed' | 'ask_next_time' | 'draft_rewritten' | 'rule_approved' | 'action_approved' | 'action_rejected' | 'action_stopped';
export type TraceTokens = { name: string; model: string; input: number; output: number };
export type DecisionTrace = {
  kind: TraceKind;
  subject: string;               // the card, rule or action the decision is about
  input: string;                 // what was asked
  output: string;                // what was decided
  reasoning: string;             // why, in a sentence or three
  plan: string[];                // the steps taken, two to four
  metadata: Record<string, unknown>;
  tokens?: TraceTokens[];        // model use behind this decision, one entry for each call that helped
  seed?: string;                 // the same seed is the same turn; default kind and subject
};
export type TraceRef = { datapackId: string; conversationId: string; messageId: string; tokensTracked: boolean };
// A trace as memory holds it. Once written it stays as it is: the same seed sent again keeps the first text.
export type TraceBody = Pick<DecisionTrace, 'input' | 'output' | 'reasoning' | 'plan' | 'metadata'> & { savedAt?: string };

// What one search over the whole datapack found: single memories and team knowledge together, best match first.
export type RecallHit = MemoryHit & { from: 'memory' | 'knowledge'; similarity: number };
export type Band = 'high' | 'mid' | 'low';
export type Recall = { hits: RecallHit[]; band: Band; best?: number };
// Meko's own bands: 0.75 and up is enough to answer from, 0.50 and up is partial, below that is a gap.
export const bandOf = (best?: number): Band => (best === undefined || best < 0.5 ? 'low' : best < 0.75 ? 'mid' : 'high');

// One past search run again by Meko itself: how it graded the first time, and what it finds now.
export type Replay = { before: Band; found: Array<{ id: string; similarity: number }> };

export interface MemoryStore {
  readonly label: string;
  // Meko says how close a match is, from 0 to 1. A store that cannot leaves this out, and then no score is kept or shown.
  readonly scores?: true;
  add(space: Space, agentId: string, text: string, metadata: Record<string, unknown>): Promise<string>;
  search(space: Space, agentId: string, query: string, limit?: number): Promise<MemoryHit[]>;
  verify(space: Space, agentId: string, memoryId: string, query: string): Promise<'remembered' | 'saved_not_found'>;
  // Memory and team knowledge in one search, graded. Optional: a store without it is searched memory by memory.
  recall?(space: Space, agentId: string, query: string, limit?: number): Promise<Recall>;
  // Meko Cloud only: Meko runs the search this agent ran before, again, and grades both. Undefined when it cannot.
  replay?(space: Space, agentId: string, query: string): Promise<Replay | undefined>;
  // Moves memories into the team's shared knowledge. Returns the ids that moved.
  promote?(space: Space, agentId: string, memoryIds: string[]): Promise<string[]>;
  // Files (TRACE-03 audit reports). Optional: a store without files keeps reports in SQLite only.
  putArtifact?(space: Space, agentId: string, filename: string, text: string): Promise<{ hash: string }>;
  getArtifact?(space: Space, agentId: string, hash: string): Promise<string>;
  // Decision traces (TRACE-01). Optional: a store without traces keeps the decision in the ledger only.
  trace?(space: Space, agentId: string, t: DecisionTrace): Promise<TraceRef>;
  // The same trace read back, by the agent whose conversation it is in. Undefined when it is not there.
  readTrace?(ref: Omit<TraceRef, 'tokensTracked'>, agentId: string): Promise<TraceBody | undefined>;
  // Test double only: forget everything (a demo reset). A real memory is never wiped by the desk.
  clear?(): void;
  // Demo desks only: delete the datapacks this store made. A team's memory is never deleted by the desk.
  discard?(): Promise<void>;
}

// Where datapack ids are kept so a restarted server finds the same packs (and the same rules).
export type PackIds = { get(key: string): string | undefined; set(key: string, id: string): void };

// One Meko datapack for the team, one per person (FEED-06: personal rules stay in the person's own datapack).
export class MekoStore implements MemoryStore {
  readonly label: string;
  readonly scores = true;
  private readonly packs = new Map<string, string>();
  private readonly client: MekoClient;
  private readonly runTag: () => string;
  private readonly verifyDelaysMs: number[];
  private readonly saved?: PackIds;
  constructor(client: MekoClient, runTag: string | (() => string), verifyDelaysMs: number[] = [0, 1000, 3000], saved?: PackIds) {
    this.client = client; this.runTag = typeof runTag === 'string' ? () => runTag : runTag; this.verifyDelaysMs = verifyDelaysMs; this.saved = saved;
    this.label = client.isCloud() ? 'Meko Cloud' : 'Meko (local)';
  }
  private known(space: Space): string | undefined {
    const key = `${this.runTag()}:${space}`;
    const id = this.packs.get(key) ?? this.saved?.get(key);
    if (id) this.packs.set(key, id);
    return id;
  }
  // The team's datapack is there from the first search. A person's is made when their first rule or private note is
  // written: until then there is nothing in it to find, and reading must not make one (Meko Cloud's free plan has ten).
  private async toRead(space: Space) { return space === 'team' ? this.pack(space) : this.known(space); }
  private async pack(space: Space): Promise<string> {
    const known = this.known(space);
    if (known) return known;
    const key = `${this.runTag()}:${space}`;
    const boot = (await this.client.call('conversation_create', { agent_id: 'ask-once-desk', title: 'setup' })) as { id: string };
    const name = `ask-once-${space.replace(':', '-')}-${this.runTag()}`;
    const dp = (await this.client.call('datapack_create', { name, conversation_id: boot.id })) as { datapack_id: string };
    this.packs.set(key, dp.datapack_id);
    this.saved?.set(key, dp.datapack_id);
    return dp.datapack_id;
  }
  async discard() {
    for (const [key, datapack_id] of this.packs) {
      await this.client.call('datapack_delete', { datapack_id, conversation_id: await this.client.conversationFor(datapack_id, 'ask-once-desk') });
      this.packs.delete(key);
    }
  }
  async putArtifact(space: Space, agentId: string, filename: string, text: string) {
    const datapack_id = await this.pack(space);
    const conversation_id = await this.client.conversationFor(datapack_id, agentId);
    const r = (await this.client.call('artifact_put', { filename, content_type: 'text/markdown', content_base64: Buffer.from(text, 'utf8').toString('base64'), conversation_id, datapack_id, agent_id: agentId })) as Record<string, any>;
    const d = r?.data ?? r?.artifact ?? r;
    const hash = d?.content_hash ?? d?.hash;
    if (typeof hash !== 'string') throw new MekoError('artifact_put', 'no_content_hash', JSON.stringify(r).slice(0, 200));
    return { hash };
  }
  async getArtifact(space: Space, agentId: string, hash: string) {
    const datapack_id = await this.pack(space);
    const conversation_id = await this.client.conversationFor(datapack_id, agentId);
    const r = (await this.client.call('artifact_get', { content_hash: hash, conversation_id, datapack_id, agent_id: agentId })) as Record<string, any>;
    const d = r?.data ?? r?.artifact ?? r;
    const b64 = d?.content_base64 ?? d?.content_base64_large;
    if (typeof b64 !== 'string') throw new MekoError('artifact_get', 'no_content', JSON.stringify(r).slice(0, 200));
    return Buffer.from(b64, 'base64').toString('utf8');
  }
  // The turn goes into the asking agent's conversation in that datapack. The seed makes a retry the same turn, not a second one.
  async trace(space: Space, agentId: string, t: DecisionTrace): Promise<TraceRef> {
    const datapack_id = await this.pack(space);
    const conversation_id = await this.client.conversationFor(datapack_id, agentId);
    const metadata = JSON.stringify({ ...t.metadata, kind: t.kind, subject: t.subject, ...(t.tokens ? { tokens: t.tokens } : {}) });
    const r = (await this.client.call('conversation_add_message', { conversation_id, datapack_id, agent_id: agentId, input: t.input, output: t.output, reasoning: t.reasoning, plan: t.plan, metadata, seed: `${this.runTag()}:${t.kind}:${t.seed ?? t.subject}` })) as Record<string, any>;
    const messageId = r?.message_id ?? r?.data?.message_id ?? r?.id;
    if (typeof messageId !== 'string') throw new MekoError('conversation_add_message', 'no_message_id', JSON.stringify(r).slice(0, 200));
    let tokensTracked = false;
    if (t.tokens?.length && await this.client.hasTool('track_token_usage')) {
      for (const u of t.tokens) await this.client.call('track_token_usage', { conversation_id, datapack_id, message_id: messageId, name: u.name, model: u.model, input_tokens: u.input, output_tokens: u.output, total_tokens: u.input + u.output });
      tokensTracked = true;
    }
    return { datapackId: datapack_id, conversationId: conversation_id, messageId, tokensTracked };
  }
  async readTrace(ref: Omit<TraceRef, 'tokensTracked'>, agentId: string) {
    return this.client.conversationTurn(ref.datapackId, ref.conversationId, agentId, ref.messageId);
  }
  async add(space: Space, agentId: string, text: string, metadata: Record<string, unknown>) {
    return this.client.memoryAdd(await this.pack(space), agentId, text, metadata);
  }
  async search(space: Space, agentId: string, query: string, limit = 5) {
    const datapackId = await this.toRead(space);
    return datapackId ? this.client.memorySearch(datapackId, agentId, query, limit) : [];
  }
  async recall(space: Space, agentId: string, query: string, limit = 5): Promise<Recall> {
    const datapackId = await this.toRead(space);
    if (!datapackId) return { hits: [], band: 'low' };
    const b = await this.client.contextSearch(datapackId, agentId, query, limit);
    const hits: RecallHit[] = [
      ...b.knowledge.map((k) => ({ id: k.memoryId ?? k.id, memory: k.text, score: k.similarity ?? 0, metadata: {}, from: 'knowledge' as const, similarity: k.similarity ?? 0 })),
      ...b.memory.map((h) => ({ ...h, from: 'memory' as const, similarity: h.similarity ?? h.score })),
    ].sort((x, y) => y.similarity - x.similarity);
    const best = hits[0]?.similarity;
    return { hits, band: bandOf(best), ...(best !== undefined ? { best: Math.round(best * 100) / 100 } : {}) };
  }
  async replay(space: Space, agentId: string, query: string): Promise<Replay | undefined> {
    const r = await this.client.replaySearch(await this.pack(space), agentId, query);
    if (r?.before !== 'high' && r?.before !== 'mid' && r?.before !== 'low') return undefined;
    return { before: r.before, found: r.results.map((x) => ({ id: x.id, similarity: x.score })) };
  }
  async promote(space: Space, agentId: string, memoryIds: string[]) {
    return this.client.memoryPromote(await this.pack(space), agentId, memoryIds);
  }
  async verify(space: Space, agentId: string, memoryId: string, query: string) {
    const datapackId = await this.toRead(space);
    return datapackId ? this.client.verifyRecall(datapackId, agentId, memoryId, query, this.verifyDelaysMs) : 'saved_not_found' as const;
  }
}

// Test double: exact-space storage, every search returns everything in the space (newest first).
const wordsIn = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
export class MemoryStoreDouble implements MemoryStore {
  readonly label = 'this demo';
  private readonly rows: Array<{ space: Space; hit: MemoryHit }> = [];
  private n = 0;
  clear() { this.rows.length = 0; this.traces.length = 0; this.promoted.clear(); }
  async add(space: Space, agentId: string, text: string, metadata: Record<string, unknown>) {
    const id = `mem-${++this.n}`;
    this.rows.push({ space, hit: { id, memory: text, score: 1, agentId, metadata } });
    return id;
  }
  // The double knows no meaning, only shared words: the memory a question is about comes first, and the newer one on a tie.
  async search(space: Space, _agentId: string, query: string, limit = 5) {
    const asked = wordsIn(query), shared = new Map(this.rows.map((r) => [r.hit.id, [...wordsIn(r.hit.memory)].filter((w) => asked.has(w)).length]));
    return this.rows.filter((r) => r.space === space).map((r) => r.hit).reverse().sort((a, b) => shared.get(b.id)! - shared.get(a.id)!).slice(0, limit);
  }
  // It cannot grade a match either: anything kept in the space is a strong one, an empty space is a gap.
  readonly promoted = new Set<string>();
  async recall(space: Space, agentId: string, query: string, limit = 5): Promise<Recall> {
    const hits = (await this.search(space, agentId, query, limit)).map((h) => (this.promoted.has(h.id) ? { ...h, metadata: {}, from: 'knowledge' as const, similarity: 1 } : { ...h, from: 'memory' as const, similarity: 1 }));
    return hits.length ? { hits, band: 'high', best: 1 } : { hits, band: 'low' };
  }
  async promote(_space: Space, _agentId: string, memoryIds: string[]) {
    const known = memoryIds.filter((id) => this.rows.some((r) => r.hit.id === id));
    for (const id of known) this.promoted.add(id);
    return known;
  }
  async verify(space: Space, agentId: string, memoryId: string, query: string) {
    return (await this.search(space, agentId, query, 100)).some((h) => h.id === memoryId) ? 'remembered' as const : 'saved_not_found' as const;
  }
  readonly traces: Array<{ space: Space; agentId: string; trace: DecisionTrace; ref: TraceRef }> = [];
  failTraces = false;
  async trace(space: Space, agentId: string, t: DecisionTrace) {
    if (this.failTraces) throw new MekoError('conversation_add_message', 'http_503', '');
    const known = this.traces.find((x) => x.trace.kind === t.kind && (x.trace.seed ?? x.trace.subject) === (t.seed ?? t.subject));
    if (known) return known.ref;
    const ref = { datapackId: `datapack-${space}`, conversationId: `conversation-${agentId}`, messageId: `message-${this.traces.length + 1}`, tokensTracked: false };
    this.traces.push({ space, agentId, trace: t, ref });
    return ref;
  }
  async readTrace(ref: Omit<TraceRef, 'tokensTracked'>) {
    const t = this.traces.find((x) => x.ref.messageId === ref.messageId)?.trace;
    return t && { input: t.input, output: t.output, reasoning: t.reasoning, plan: t.plan, metadata: { ...t.metadata, kind: t.kind, subject: t.subject } };
  }
  private readonly files = new Map<string, string>();
  readonly saved: Array<{ space: Space; filename: string }> = [];
  async putArtifact(space: Space, _agentId: string, filename: string, text: string) {
    this.saved.push({ space, filename });
    const hash = createHash('sha256').update(text, 'utf8').digest('hex');
    this.files.set(hash, text);
    return { hash };
  }
  async getArtifact(_space: Space, _agentId: string, hash: string) {
    const t = this.files.get(hash);
    if (t === undefined) throw new MekoError('artifact_get', 'not_found', '');
    return t;
  }
}
