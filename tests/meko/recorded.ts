// Reply shapes copied from a real Meko local 1.20261126.1 run (2026-11-29). IDs replaced with dummies.
export const rpc = (body: unknown, isError: boolean | null = null) => ({
  jsonrpc: '2.0', id: 1,
  result: { content: [{ type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body) }], isError },
});

export const conversationIdRequired = { detail: 'Pass conversation_id from the stored chat (conversation_create / add_message).', error: 'conversation_id_required' };
export const memoryIsPromoted = { detail: "This memory was promoted to the datapack's collective memory, so it can't be changed here.", error: 'memory_is_promoted', memory_id: 'm-1', operation: 'update' };
export const agentMismatch = { detail: "Conversation c-1 belongs to another agent, not 'mina-ops'. Use the agent_id that created the conversation.", error: 'agent_id_mismatch' };
export const quotaReached = { error: 'free_tier_limit_reached', detail: 'Free plan limit reached', metric_name: 'context_searches' };

export const conversationCreated = { id: 'c0ffee00c0ffee00c0ffee00c0ffee00', agent_id: 'mina-ops', user_id: 'u-1', app_id: null, run_id: null, title: 'mina session', metadata: {}, created_at: '2026-11-29T02:07:29Z', updated_at: '2026-11-29T02:07:29Z' };
export const memoryAdded = { results: [{ id: 'm-1', memory: 'Team decision: register with the team address.', event: 'ADD', actor_id: null, role: 'user' }] };
export const searchHit = { results: [{ id: 'm-1', memory: 'Team decision: register with the team address.', hash: 'h', metadata: { type: 'decision', status: 'approved', meko_agent_id: 'mina-ops' }, score: 0.495, raw_similarity_score: 0.495, created_at: 'x', updated_at: null, user_id: 'u-1', agent_id: 'mina-ops', run_id: 'c0', role: 'user' }] };
export const searchEmpty = { results: [] };
export const contextResult = { results: { knowledge_base: [{ id: 'k-1', chunk_text: 'Team decision: register with the team address.', document_id: 'c0' }], memory: searchHit.results, conversation: { hits: [], thread: [] } }, token_savings: { total_tokens: 10000, memory: { tokens_sent: 200, tokens_saved: 9800 }, tokens_saved: 9800 } };
