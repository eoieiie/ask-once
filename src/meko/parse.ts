// Reading Meko MCP replies. Shapes recorded from Meko local 1.20261126.1 on 2026-11-29.
// A failed call can come back as
// HTTP 200 with {"error": ...} inside the text and isError unset. Every body is checked.

export class MekoError extends Error {
  readonly code: string;
  readonly tool: string;
  readonly detail: string;
  readonly metric?: string;
  constructor(tool: string, code: string, detail: string, metric?: string) {
    super(`${tool}: ${code}${detail ? ` (${detail})` : ''}`);
    this.tool = tool; this.code = code; this.detail = detail; this.metric = metric;
  }
}

type RpcResponse = {
  error?: { code?: number; message?: string };
  result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean | null; structuredContent?: unknown };
};

export function unwrapToolResult(tool: string, rpc: RpcResponse): unknown {
  if (rpc.error) throw new MekoError(tool, 'rpc_error', rpc.error.message ?? String(rpc.error.code ?? ''));
  const first = rpc.result?.content?.find((c) => c.type === 'text');
  if (!first || typeof first.text !== 'string') throw new MekoError(tool, 'empty_reply', '');
  let body: unknown;
  try { body = JSON.parse(first.text); } catch { body = first.text; }
  if (rpc.result?.isError) throw new MekoError(tool, 'tool_error', typeof body === 'string' ? body : JSON.stringify(body));
  if (body && typeof body === 'object' && 'error' in body && (body as { error: unknown }).error) {
    const b = body as { error: string; detail?: string; metric_name?: string };
    throw new MekoError(tool, String(b.error), b.detail ?? '', b.metric_name);
  }
  return body;
}

export function isQuotaError(e: unknown): { metric: string } | null {
  return e instanceof MekoError && e.code === 'free_tier_limit_reached' ? { metric: e.metric ?? 'unknown' } : null;
}

export type MemoryHit = { id: string; memory: string; score: number; agentId?: string; metadata: Record<string, unknown> };

export function memoryIdFromAdd(body: unknown): string {
  const id = (body as { results?: Array<{ id?: string }> })?.results?.[0]?.id;
  if (!id) throw new MekoError('memory_add', 'no_id', 'saved reply had no memory id');
  return id;
}

export function memoryHits(body: unknown): MemoryHit[] {
  const rows = (body as { results?: unknown })?.results;
  if (!Array.isArray(rows)) throw new MekoError('memory_search', 'bad_shape', 'results is not a list');
  return rows.map((r: any) => ({ id: String(r.id), memory: String(r.memory ?? ''), score: Number(r.score ?? 0), agentId: r.agent_id ?? undefined, metadata: readMetadata(r.metadata) }));
}

function readMetadata(m: unknown): Record<string, unknown> {
  if (m && typeof m === 'object' && !Array.isArray(m)) return m as Record<string, unknown>;
  if (typeof m === 'string') { try { const v = JSON.parse(m); if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>; } catch { /* not JSON */ } return { raw: m }; }
  return {};
}

// A conversation turn with its reasoning, its steps and its metadata: what the Meko portal shows as a decision trace.
export type TurnBody = { input: string; output: string; reasoning: string; plan: string[]; metadata: Record<string, unknown>; savedAt?: string };
export function turnBody(m: Record<string, unknown>): TurnBody {
  const text = (k: string) => (typeof m[k] === 'string' ? m[k] as string : '');
  return { input: text('input'), output: text('output'), reasoning: text('reasoning'), plan: Array.isArray(m.plan) ? m.plan.map(String) : [], metadata: readMetadata(m.metadata), ...(typeof m.created_at === 'string' ? { savedAt: m.created_at } : {}) };
}

// One search over the whole datapack: private memories, promoted team knowledge and past conversations.
// similarity is the plain vector match (0 to 1), the one number both buckets share; memoryId is the memory a knowledge row was promoted from.
export type KnowledgeHit = { id: string; text: string; memoryId?: string; similarity?: number };
export type ContextBuckets = { memory: Array<MemoryHit & { similarity?: number }>; knowledge: KnowledgeHit[]; conversationHits: unknown[]; quality?: string };
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export function contextBuckets(body: unknown): ContextBuckets {
  const res = (body as { results?: any })?.results;
  if (!res || typeof res !== 'object' || Array.isArray(res)) throw new MekoError('context_search', 'bad_shape', 'results is not an object');
  return {
    memory: Array.isArray(res.memory) ? memoryHits({ results: res.memory }).map((h, i) => ({ ...h, similarity: num(res.memory[i].raw_similarity_score) ?? num(res.memory[i].score) })) : [],
    knowledge: Array.isArray(res.knowledge_base) ? res.knowledge_base.map((k: any) => {
      const from = k.metadata_filters?.memory_id, d = num(k.distance);
      return { id: String(k.id), text: String(k.chunk_text ?? ''), ...(typeof from === 'string' ? { memoryId: from } : {}), ...(d !== undefined ? { similarity: 1 - d } : {}) };
    }) : [],
    conversationHits: Array.isArray(res.conversation?.hits) ? res.conversation.hits : [],
    ...(typeof (body as { match_quality?: unknown }).match_quality === 'string' ? { quality: (body as { match_quality: string }).match_quality } : {}),
  };
}

// Meko Cloud answers as server-sent events ("event: message\ndata: {...}"); Meko local answers plain JSON.
export function parseMcpPayload(raw: string): RpcResponse {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed) as RpcResponse;
  const data = trimmed.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter((l) => l.startsWith('{'));
  const last = data[data.length - 1];
  if (!last) throw new MekoError('mcp', 'bad_payload', trimmed.slice(0, 80));
  return JSON.parse(last) as RpcResponse;
}
