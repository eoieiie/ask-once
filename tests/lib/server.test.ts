import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { MemoryStoreDouble, type MemoryStore } from '../../src/desk/store.ts';
import { MekoError } from '../../src/meko/parse.ts';
import { inTime, type LlmError } from '../../src/llm/llm.ts';
import { call, runFirstScene, withServer } from '../e2e/scene.ts';

test('SCENE-01 over HTTP with a test double: the whole first scene passes', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => { await runFirstScene(base); });
});

test('bad input is refused with a clear status, not a crash', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    assert.equal((await call(base, '/api/ask', '{not json')).status, 400);
    assert.equal((await call(base, '/api/ask', { agentId: 'agent-nobody' })).status, 400);
    assert.equal((await call(base, '/api/cards/card-99/answer', { kind: 'dont_know' })).status, 404);
    const c = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
    assert.equal((await call(base, `/api/cards/${c.card.id}/answer`, { kind: 'maybe' })).status, 400);
    assert.equal((await call(base, `/api/cards/${c.card.id}/answer`, { kind: 'option', optionId: 'nope' })).status, 400);
  });
});

test('two clicks at once: only one decision is saved', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const c = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
    const [a, b] = await Promise.all([1, 2].map(() => call(base, `/api/cards/${c.card.id}/answer`, { kind: 'option', optionId: 'canary' })));
    assert.deepEqual([a!.status, b!.status].sort(), [200, 409]);
  });
});

test('memory down: the page gets "memory unavailable" and nothing is marked decided', async () => {
  const down: MemoryStore = {
    label: 'down',
    add: async () => { throw new MekoError('memory_add', 'http_503', ''); },
    search: async () => [],
    verify: async () => 'saved_not_found',
  };
  await withServer(down, async (base) => {
    const c = (await call(base, '/api/ask', { agentId: 'agent-build' })).json;
    const r = await call(base, `/api/cards/${c.card.id}/answer`, { kind: 'option', optionId: 'canary' });
    assert.equal(r.status, 502);
    assert.equal(r.json.error, 'memory_unavailable');
    const s = (await call(base, '/api/state')).json;
    assert.equal(s.cards[0].state, 'shown');
    assert.equal(s.cards[0].answer, undefined);
  });
});

test('an audit report opens as plain text by its sha256; the state says whether a model is set up', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const c = (await call(base, '/api/ask', { agentId: 'agent-ops' })).json;
    await call(base, `/api/cards/${c.card.id}/answer`, { kind: 'option', optionId: 'hour' });
    const rep = (await call(base, `/api/cards/${c.card.id}/report`, {})).json;
    const r = await fetch(`${base}/report/${rep.sha256}`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /text\/markdown/);
    assert.match(await r.text(), new RegExp(`^# Audit report: ${c.card.id}`));
    assert.equal((await fetch(`${base}/report/${'0'.repeat(64)}`)).status, 404);
    assert.equal((await call(base, '/api/state')).json.model, false);
  });
});

test('a model that does not reply in time is left behind, so an agent never waits a minute for it', async () => {
  const silent = createServer(() => {}); await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(inTime(40)(`http://127.0.0.1:${(silent.address() as AddressInfo).port}/`, { method: 'POST', headers: {}, body: '{}' }), (e: LlmError) => e.code === 'timeout');
  } finally { silent.closeAllConnections(); silent.close(); }
});

// The bytes as they travel. A browser and fetch unpack them on the way in, node:http does not.
const WEB = new URL('../../src/web/', import.meta.url);
const travel = (url: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((done, fail) => {
  request(url, { headers }, (r) => {
    const parts: Buffer[] = [];
    r.on('data', (d: Buffer) => parts.push(d)).on('end', () => done({ status: r.statusCode!, headers: r.headers, body: Buffer.concat(parts) }));
  }).on('error', fail).end();
});

test('the page, its files and long answers travel compressed, and come out letter for letter', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const files = ['desk.js', 'app.js', 'connect.js', 'icons.js', 'desk.css', 'tokens.css'].map((f) => [`/web/${f}`, f] as const);
    for (const [path, name] of [['/', 'index.html'] as const, ...files]) {
      const file = readFileSync(new URL(name, WEB));
      const br = await travel(base + path, { 'Accept-Encoding': 'gzip, deflate, br, zstd' }), gzip = await travel(base + path, { 'Accept-Encoding': 'br;q=0, gzip' }), plain = await travel(base + path);
      assert.deepEqual([br, gzip, plain].map((r) => r.headers['content-encoding']), ['br', 'gzip', undefined], name);
      assert.ok(brotliDecompressSync(br.body).equals(file) && gunzipSync(gzip.body).equals(file) && plain.body.equals(file), name);
      assert.equal(br.headers.vary, 'Accept-Encoding');
    }
    await call(base, '/api/ask', { agentId: 'agent-build' });
    const zipped = await travel(`${base}/api/state`, { 'Accept-Encoding': 'gzip, br' }), plain = await travel(`${base}/api/state`);
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    assert.ok(gunzipSync(zipped.body).equals(plain.body) && zipped.body.length < plain.body.length / 2);
    assert.equal((await travel(`${base}/api/version`, { 'Accept-Encoding': 'gzip' })).headers['content-encoding'], undefined, 'a short answer goes as it is');
  });
});

test('a browser that has a file is told it still holds; the page itself carries a cookie and is never kept', async () => {
  await withServer(new MemoryStoreDouble(), async (base) => {
    const url = `${base}/web/desk.js`, first = await travel(url, { 'Accept-Encoding': 'br' }), etag = first.headers.etag!;
    assert.deepEqual([first.status, first.headers['cache-control']], [200, 'no-cache'], 'asked about every time, so a new version is never missed');
    const again = await travel(url, { 'Accept-Encoding': 'br', 'If-None-Match': etag });
    assert.deepEqual([again.status, again.body.length, again.headers.etag], [304, 0, etag]);
    const older = await travel(url, { 'Accept-Encoding': 'br', 'If-None-Match': 'W/"an older version"' });
    assert.ok(older.status === 200 && older.body.equals(first.body));
    assert.equal((await travel(`${base}/`)).headers['cache-control'], 'no-store');
  });
});

test('the page names every script it needs, so none is found only once another has arrived', () => {
  const read = (name: string) => readFileSync(new URL(name, WEB), 'utf8');
  const named = [...read('index.html').matchAll(/(?:rel="modulepreload" href|type="module" src)="\/web\/([\w.]+)"/g)].map((m) => m[1]!);
  assert.ok(named.includes('desk.js'));
  for (const name of named) for (const [, other] of read(name).matchAll(/from '\/web\/([\w.]+)'/g)) assert.ok(named.includes(other!), `${name} needs ${other}`);
});
