// One-off check against Meko Cloud: which tools exist (AMP, self-learning), and how fast a saved
// memory becomes findable by another agent. Reads the key from a file; never prints it.
// Usage: MEKO_KEY_FILE=... node scripts/cloud_smoke.ts
import { readFileSync } from 'node:fs';
import { MekoClient } from '../src/meko/client.ts';
import { MekoError } from '../src/meko/parse.ts';

const URL_ = 'https://mcp.mekodata.ai/mcp';
const token = readFileSync(process.env.MEKO_KEY_FILE ?? '', 'utf8').trim();
const ua = 'ask-once/0.0.1';
const used = { memory_add: 0, memory_search: 0, context_search: 0 };

async function raw(method: string, params: unknown, sessionId?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, 'User-Agent': ua };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const t0 = performance.now();
  const res = await fetch(URL_, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const text = await res.text();
  let body: any = text;
  const dataLine = text.split('\n').find((l) => l.startsWith('data:'));
  try { body = JSON.parse(dataLine ? dataLine.slice(5) : text); } catch { /* keep text */ }
  return { status: res.status, ms: Math.round(performance.now() - t0), session: res.headers.get('mcp-session-id') ?? undefined, contentType: res.headers.get('content-type'), body };
}

const init = await raw('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ask-once-smoke', version: '0.0.1' } });
console.log('initialize', init.status, init.ms + 'ms', 'session header:', init.session ? 'yes' : 'no', 'type:', init.contentType, 'server:', JSON.stringify(init.body?.result?.serverInfo ?? init.body?.error ?? String(init.body).slice(0, 120)));
const list = await raw('tools/list', {}, init.session);
const names: string[] = (list.body?.result?.tools ?? []).map((t: any) => t.name);
console.log('tools/list', list.status, names.length, 'tools');
console.log('  amp tools:', names.filter((n) => n.startsWith('amp_')).join(',') || 'none');
console.log('  self-learning tools:', names.filter((n) => n.startsWith('selflearning_')).join(',') || 'none');
console.log('  project tools:', names.filter((n) => n.startsWith('project_')).length);
console.log('  all:', names.join(','));
if (init.session) { console.log('Cloud wants an MCP session; stopping before tool calls (client needs session support).'); process.exit(0); }

const c = new MekoClient({ url: URL_, token, userAgent: ua });
try {
  const boot = (await c.call('conversation_create', { agent_id: 'smoke-a', title: 'ask-once smoke' })) as { id: string };
  const dps = (await c.call('datapack_list', { conversation_id: boot.id })) as any;
  const list2 = Array.isArray(dps) ? dps : (dps?.datapacks ?? dps?.items ?? dps?.results ?? []);
  console.log('datapacks:', list2.length, 'keys of first:', Object.keys(list2[0] ?? {}).join(','));
  const dp = list2[0]?.datapack_id ?? list2[0]?.id;
  for (const t of ['amp_core_budget', 'amp_cluster_list']) {
    try { const r = await c.call(t, { conversation_id: boot.id }); console.log(t, JSON.stringify(r).slice(0, 400)); }
    catch (e) { console.log(t, 'ERROR', e instanceof MekoError ? e.code + ' ' + e.detail.slice(0, 200) : (e as Error).message); }
  }
  if (!dp) throw new Error('no datapack id');
  const text = 'Test decision (fictional team, smoke test): register every new developer platform account with the team address team@example.com.';
  const t0 = Date.now();
  const memId = await c.memoryAdd(dp, 'smoke-a', text, { type: 'decision', status: 'approved', smoke: true });
  used.memory_add++;
  console.log('memory_add ok, took', Date.now() - t0, 'ms');
  let foundAfter: number | null = null; let score: number | null = null;
  for (const wait of [0, 1000, 2000, 4000, 8000, 16000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const hits = await c.memorySearch(dp, 'smoke-b', 'Which email address should I use to sign up for a new developer platform?', 5);
    used.memory_search++;
    const h = hits.find((x) => x.id === memId);
    if (h) { foundAfter = Date.now() - t0; score = h.score; break; }
  }
  console.log('recall by another agent:', foundAfter === null ? 'NOT FOUND within ~31s' : `found after ${foundAfter} ms (score ${score})`);
  const conv = await c.conversationFor(dp, 'smoke-b');
  const ctx = (await c.call('context_search', { query: 'Which email should I use for sign-ups?', agent_id: 'smoke-b', datapack_id: dp, conversation_id: conv, limit: 3 })) as any;
  used.context_search++;
  console.log('context_search top-level keys:', Object.keys(ctx ?? {}).join(','), '| results keys:', Object.keys(ctx?.results ?? {}).join(','));
  console.log('  match_quality:', JSON.stringify(ctx?.match_quality ?? null), '| agent_hint:', ctx?.agent_hint ? 'present' : 'absent');
  const convA = await c.conversationFor(dp, 'smoke-a');
  await c.call('memory_delete_by_id', { memory_id: memId, agent_id: 'smoke-a', datapack_id: dp, conversation_id: convA });
  console.log('cleanup: test memory deleted');
} catch (e) {
  console.log('ERROR', e instanceof MekoError ? `${e.tool} ${e.code} ${e.detail}` : (e as Error).message);
}
console.log('quota used this run:', JSON.stringify(used));
