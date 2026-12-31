// Minimal Meko MCP client over HTTP JSON-RPC (stateless). No dependencies.
// Rules from the 2026-11-29 local run: most tools need conversation_id, so the client
// creates one conversation per agent first and passes it on every call.
import { unwrapToolResult, memoryIdFromAdd, memoryHits, MekoError, parseMcpPayload, contextBuckets, turnBody, type TurnBody } from './parse.ts';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; text(): Promise<string> }>;

export type MekoClientOptions = { url: string; token: string; userAgent?: string; fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void> };

export class MekoClient {
  private readonly opts: Required<Omit<MekoClientOptions, 'fetchImpl' | 'sleep'>> & { fetchImpl: FetchLike; sleep: (ms: number) => Promise<void> };
  private rpcId = 0;
  private readonly conversations = new Map<string, string>(); // `${datapack}:${agent}` -> conversation id
  private toolNames?: Promise<Set<string>>;

  constructor(o: MekoClientOptions) {
    this.opts = {
      url: o.url, token: o.token, userAgent: o.userAgent ?? 'ask-once/0.0.1',
      fetchImpl: o.fetchImpl ?? (globalThis.fetch as unknown as FetchLike),
      sleep: o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    };
  }

  isCloud(): boolean {
    try { return new URL(this.opts.url).hostname.endsWith('mekodata.ai'); } catch { return false; }
  }

  // A local Meko answers before its context engine is ready; the first calls wait for it instead of failing.
  async call(tool: string, args: Record<string, unknown>): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.callOnce(tool, args); } catch (e) {
        if (e instanceof MekoError && e.code === 'context_engine_unavailable' && attempt < 45) { await this.opts.sleep(2000); continue; }
        throw e;
      }
    }
  }
  private post(method: string, params: Record<string, unknown>) {
    return this.opts.fetchImpl(this.opts.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${this.opts.token}`,
        'User-Agent': this.opts.userAgent,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.rpcId, method, params }),
    });
  }
  private async callOnce(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const res = await this.post('tools/call', { name: tool, arguments: args });
    if (res.status !== 200) throw new MekoError(tool, `http_${res.status}`, '');
    return unwrapToolResult(tool, parseMcpPayload(await res.text()));
  }

  // Which tools this Meko offers. Meko Cloud has track_token_usage; Meko local 1.20261215.0 does not.
  // Asked once per client; a failed list counts as "only the basic tools".
  async hasTool(name: string): Promise<boolean> {
    this.toolNames ??= (async () => {
      try {
        const res = await this.post('tools/list', {});
        if (res.status !== 200) return new Set<string>();
        const j = parseMcpPayload(await res.text()) as unknown as { result?: { tools?: Array<{ name?: unknown }> } };
        return new Set((j?.result?.tools ?? []).map((t) => String(t?.name ?? '')));
      } catch { return new Set<string>(); }
    })();
    return (await this.toolNames).has(name);
  }

  async conversationFor(datapackId: string, agentId: string, title = 'Ask Once: questions and decisions'): Promise<string> {
    const key = `${datapackId}:${agentId}`;
    const known = this.conversations.get(key);
    if (known) return known;
    const body = (await this.call('conversation_create', { agent_id: agentId, datapack_id: datapackId, title })) as { id?: string };
    if (!body?.id) throw new MekoError('conversation_create', 'no_id', '');
    this.conversations.set(key, body.id);
    return body.id;
  }

  // One turn of a conversation, as Meko holds it. Only the agent that started a conversation may read it. Turns come
  // oldest first, a hundred at a time, and the one asked for is usually recent, so after the first page the last comes next.
  async conversationTurn(datapackId: string, conversationId: string, agentId: string, messageId: string): Promise<TurnBody | undefined> {
    const size = 100;
    const page = async (offset: number) => (await this.call('conversation_get', { conversation_id: conversationId, datapack_id: datapackId, agent_id: agentId, include_messages: true, limit: size, offset })) as { message_count?: number; messages?: Array<Record<string, unknown>> };
    const first = await page(0), total = Number(first?.message_count ?? 0);
    for (let at = 0, r = first; ; r = await page(at)) {
      const hit = (r?.messages ?? []).find((m) => m.message_id === messageId);
      if (hit) return turnBody(hit);
      at = at === 0 ? Math.floor((total - 1) / size) * size : at - size;
      if (at <= 0) return undefined;
    }
  }

  async memoryAdd(datapackId: string, agentId: string, text: string, metadata: Record<string, unknown>): Promise<string> {
    const conversation_id = await this.conversationFor(datapackId, agentId);
    // Meko Cloud 3.2.4 wants metadata as a string; Meko local accepts an object (measured 2026-11-29).
    const meta = this.isCloud() ? JSON.stringify(metadata) : metadata;
    return memoryIdFromAdd(await this.call('memory_add', { text, agent_id: agentId, datapack_id: datapackId, conversation_id, metadata: meta }));
  }

  async memorySearch(datapackId: string, agentId: string, query: string, limit = 5) {
    const conversation_id = await this.conversationFor(datapackId, agentId);
    return memoryHits(await this.call('memory_search', { query, agent_id: agentId, datapack_id: datapackId, conversation_id, limit }));
  }

  // ASK-05: a decision or rule counts as remembered only when a fresh search finds it again.
  // One search over memories, promoted knowledge and conversations together.
  async contextSearch(datapackId: string, agentId: string, query: string, limit = 5) {
    const conversation_id = await this.conversationFor(datapackId, agentId);
    return contextBuckets(await this.call('context_search', { query, agent_id: agentId, datapack_id: datapackId, conversation_id, limit }));
  }

  // One-way: the memories move into the datapack's shared knowledge base, where every member's agents find them.
  async memoryPromote(datapackId: string, agentId: string, memoryIds: string[]): Promise<string[]> {
    const conversation_id = await this.conversationFor(datapackId, agentId);
    const r = (await this.call('memory_promote', { memory_ids: memoryIds, agent_id: agentId, datapack_id: datapackId, conversation_id })) as { inserted_ids?: unknown; updated_ids?: unknown };
    return [r?.inserted_ids, r?.updated_ids].flatMap((x) => (Array.isArray(x) ? x.map(String) : []));
  }

  // Meko Cloud's self-learning keeps every context_search and can run one again as the same agent. A search reaches the
  // log about ten seconds after it ran (measured 2026-12-28), and Meko keeps up to 50 replayed searches a datapack.
  // Undefined when this Meko has no self-learning or the search is not in the log yet.
  async replaySearch(datapackId: string, agentId: string, query: string): Promise<{ before: string; results: Array<{ id: string; score: number }> } | undefined> {
    if (!(await this.hasTool('selflearning_verify'))) return undefined;
    const at = { datapack_id: datapackId, conversation_id: await this.conversationFor(datapackId, agentId) };
    for (let page = 1; page <= 5; page++) {
      const log = (await this.call('selflearning_query_log', { ...at, band: 'all', last: '30d', page })) as { rows?: Array<Record<string, unknown>>; has_more?: boolean };
      const row = (log?.rows ?? []).find((r) => r.query === query && r.agent_id === agentId);
      if (row) {
        const r = (await this.call('selflearning_verify', { ...at, log_id: String(row.id) })) as { before?: { band?: unknown }; top_results?: Array<Record<string, unknown>> };
        return { before: String(r?.before?.band ?? ''), results: (r?.top_results ?? []).map((x) => ({ id: String(x.id), score: Number(x.score) })) };
      }
      if (!log?.has_more) return undefined;
    }
    return undefined;
  }

  async verifyRecall(datapackId: string, agentId: string, memoryId: string, query: string, delaysMs: number[] = [0, 5000, 30000]): Promise<'remembered' | 'saved_not_found'> {
    for (const wait of delaysMs) {
      if (wait > 0) await this.opts.sleep(wait);
      const hits = await this.memorySearch(datapackId, agentId, query, 10);
      if (hits.some((h) => h.id === memoryId)) return 'remembered';
    }
    return 'saved_not_found';
  }
}
