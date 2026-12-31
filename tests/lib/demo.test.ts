// The public demo: a desk for every visitor, the guided morning, and what keeps strangers and other sites out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { makeDemo } from '../../src/server.ts';
import { DeskDb } from '../../src/desk/db.ts';
import { MemoryStoreDouble } from '../../src/desk/store.ts';
import { Rooms, type RoomsOptions } from '../../src/demo/rooms.ts';
import { StoryLlm } from './story_model.ts';

type Page = { cookie: string; get(path: string): Promise<any>; post(path: string, body?: unknown): Promise<{ status: number; json: any }> };
async function withDemo(o: RoomsOptions, fn: (open: () => Promise<Page>, base: string, rooms: Rooms, llm: StoryLlm) => Promise<void>) {
  const llm = new StoryLlm();
  const rooms = new Rooms(() => ({ store: new MemoryStoreDouble(), db: new DeskDb() }), llm, { pauseMs: 0, ...o });
  const server = makeDemo(rooms);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const open = async (): Promise<Page> => {
    const cookie = (await fetch(`${base}/`)).headers.get('set-cookie')!.split(';')[0]!;
    return {
      cookie,
      get: async (path) => (await fetch(base + path, { headers: { cookie } })).json(),
      post: async (path, body = {}) => { const r = await fetch(base + path, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-Ask-Once-Person': 'mina' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; },
    };
  };
  try { await fn(open, base, rooms, llm); } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); await rooms.close(); }
}
// Ask for news until the guide says something new, the way the page does.
async function guide(p: Page, want: RegExp) {
  for (let i = 0; i < 60; i++) {
    const v = await p.get('/api/version');
    if (want.test(v.guide)) return (await p.get('/api/state')).guide;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail(`the guide never came to ${want}: ${JSON.stringify((await p.get('/api/state')).guide)}`);
}

test('the page hands out a desk; without it the API is closed; two visitors never share one', async () => {
  await withDemo({}, async (open, base) => {
    const page = await fetch(`${base}/`);
    assert.match(page.headers.get('set-cookie')!, /^ask_once=[\w-]{22}; Path=\/; Max-Age=7200; HttpOnly; SameSite=Lax$/);
    assert.match(page.headers.get('content-security-policy')!, /default-src 'self'/);
    assert.equal((await fetch(`${base}/api/state`)).status, 403);
    const [a, b] = [await open(), await open()];
    const [sa, sb] = [await a.get('/api/state'), await b.get('/api/state')];
    assert.equal(sa.demo, true);
    assert.equal(sa.cards.length, 1, 'the first question is already there');
    assert.notEqual(sa.connect, sb.connect);
    assert.equal((await a.post(`/api/cards/${sa.cards[0].card.id}/answer`, { kind: 'option', optionId: 'canary' })).status, 200);
    assert.equal((await a.get('/api/state')).cards[0].state, 'decided');
    assert.equal((await b.get('/api/state')).cards[0].state, 'shown', "another visitor's desk is untouched");
  });
});

test('the guided morning: one reply becomes a rule, the next agent follows it, a known decision is not asked again', async () => {
  await withDemo({}, async (open) => {
    const p = await open();
    const say = async (re: RegExp) => { const g = await guide(p, re); return g; };
    let g = await say(/^hard$/);
    assert.equal(g.n, 1);
    assert.equal(g.reply.text, 'What is a canary? What is p95? What is a blast radius?');
    const failed = (await p.post(`/api/cards/${g.reply.cardId}/answer`, { kind: 'text', text: g.reply.text })).json;
    assert.equal(failed.state, 'failed');
    const rule = (await p.post(`/api/failures/${failed.failureId}/draft`)).json;
    g = await say(/^rule-/);
    assert.deepEqual([g.n, g.open.page], [2, 'inbox']);
    assert.equal((await p.post(`/api/rules/${rule.id}/approve`)).json.status, 'approved');

    g = await say(/^again-/);
    assert.equal(g.n, 3);
    let s = await p.get('/api/state');
    const again = s.cards.at(-1);
    assert.equal(again.followUpOf, failed.card.id);
    assert.doesNotMatch(again.card.options.map((o: any) => `${o.label} ${o.consequence}`).join(" "), /canary|p95|blast radius/i);
    await p.post(`/api/cards/${again.card.id}/answer`, { kind: 'option', optionId: 'canary' });

    g = await say(/^others$/);
    assert.equal(g.n, 4);
    assert.match(g.say, /your rule reached it too\. Its first draft said "p95"/);
    await p.post(`/api/cards/${g.open.id}/answer`, { kind: 'option', optionId: 'hour' });

    g = await say(/^known$/);
    assert.equal(g.n, 5);
    assert.equal(g.next, true);
    s = await p.get('/api/state');
    const followed = s.cards.at(-1);
    assert.deepEqual([followed.state, followed.followed.choice, followed.card.askedBy[0]], ['followed', 'Shorten to 1 hour', 'agent-finance']);
    await p.post('/api/demo/next');

    g = await say(/^two$/);
    s = await p.get('/api/state');
    const both = s.cards.at(-1);
    assert.deepEqual(both.card.askedBy, ['agent-support', 'agent-finance'], 'two agents, one card');
    assert.notEqual(both.merged[0].situation, both.card.situation, 'each asked in its own words');
    assert.match(both.merged[0].why, /31 orders/);
    await p.post(`/api/cards/${both.card.id}/answer`, { kind: 'option', optionId: both.card.recommendation.optionId });

    g = await say(/^private$/);
    s = await p.get('/api/state');
    assert.deepEqual(s.actions.map((a: any) => a.state).sort(), ['blocked', 'waiting']);
    await p.post(`/api/actions/${s.actions.find((a: any) => a.state === 'waiting').id}/approve`);
    g = await say(/^end$/);
    assert.equal(g.over, true);
    assert.equal((await p.get('/api/state')).cards.length, 5, 'one failed, three decided, one followed');
  });
});

test('Mina may know the words after all: answering at once goes on, and the hard words come up with the next agent', async () => {
  await withDemo({}, async (open) => {
    const p = await open();
    const g = await guide(p, /^hard$/);
    await p.post(`/api/cards/${g.reply.cardId}/answer`, { kind: 'option', optionId: 'full' });
    const next = await guide(p, /^others/);
    assert.equal(next.id, 'others-hard');
    assert.equal(next.reply.text, 'What is p95?');
  });
});

test('starting over gives a fresh desk at the same agent address; a whole week can be filled in', async () => {
  await withDemo({}, async (open, _base, rooms) => {
    const p = await open();
    const s = await p.get('/api/state');
    await p.post(`/api/cards/${s.cards[0].card.id}/answer`, { kind: 'option', optionId: 'canary' });
    await p.post('/api/reset');
    const t = await p.get('/api/state');
    assert.equal(t.connect, s.connect);
    assert.deepEqual(t.cards.map((c: any) => c.state), ['shown']);
    assert.equal((await p.post('/api/demo/week')).status, 200);
    const w = await p.get('/api/state');
    assert.ok(w.cards.length > 10);
    assert.equal(w.guide.over, true);
    assert.equal(rooms.size, 1);
  });
});

test('a demo desk is limited, put away when nobody looks, and given up only when it has been left', async () => {
  let t = 1_000_000;
  await withDemo({ max: 2, idleMs: 1000, keepMs: 100, postsPerMinute: 3, limits: { cards: 2, actions: 1, requests: 1 }, now: () => t }, async (open, _base, rooms) => {
    const a = await open(); await a.get('/api/state');
    const b = await open(); await b.get('/api/state');
    const c = await open();
    assert.match((await c.get('/api/state')).message, /taken right now/);
    t += 200; await b.get('/api/state');
    assert.equal((await c.get('/api/state')).demo, true, 'the desk nobody looked at for a while goes to the next visitor');
    assert.equal(rooms.size, 2);
    assert.equal((await b.post('/api/ask', { agentId: 'agent-ops' })).status, 200);
    const full = await b.post('/api/ask', { agentId: 'agent-support' });
    assert.deepEqual([full.status, /full/.test(full.json.message)], [409, true]);
    await b.post('/api/ask', { agentId: 'agent-support' });
    assert.equal((await b.post('/api/ask', { agentId: 'agent-support' })).status, 429);
    t += 5000; rooms.sweep();
    assert.equal(rooms.size, 0);
  });
});

test('one visitor gets a fixed share of the model', async () => {
  await withDemo({ liveCalls: 1 }, async (open, _base, _rooms, llm) => {
    const p = await open();
    const s = await p.get('/api/state');
    const f = (await p.post(`/api/cards/${s.cards[0].card.id}/answer`, { kind: 'text', text: 'What is p95?' })).json;
    assert.equal((await p.post(`/api/failures/${f.failureId}/suggest`)).status, 200);
    const spent = await p.post(`/api/failures/${f.failureId}/suggest`);
    assert.equal(spent.status, 409);
    assert.equal(llm.calls, 1);
  });
});

test('a foreign name or another site is refused, before any desk is opened', async () => {
  await withDemo({}, async (open, base, rooms) => {
    const p = await open();
    const raw = (path: string, headers: Record<string, string>) => new Promise<number>((done, fail) => {
      const u = new URL(base);
      request({ host: u.hostname, port: u.port, path, method: 'POST', headers }, (r) => { r.resume(); done(r.statusCode!); }).on('error', fail).end('{}');
    });
    assert.equal(await raw('/api/reset', { Host: 'evil.example', Cookie: p.cookie }), 421);
    assert.equal(await raw('/api/reset', { Cookie: p.cookie, Origin: 'https://evil.example' }), 403);
    assert.equal(await raw('/api/reset', { Cookie: p.cookie, Origin: 'null' }), 403);
    assert.equal(rooms.size, 0);
    assert.equal(await raw('/api/reset', { Cookie: p.cookie, Origin: base }), 200);
  });
});
