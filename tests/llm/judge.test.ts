// ASK-01 judge: read loosely, judge strictly. A settled matter is asked again only when something new could change the choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JUDGE_SCHEMA, judgePrompt, readVerdicts, readWaiting, type DecisionJudge } from '../../src/llm/judge.ts';
import { AGAIN, checkWaiting } from '../../src/measure/again.ts';
import { LlmError } from '../../src/llm/llm.ts';
import { BudgetLlm } from '../../src/llm/budget.ts';
import { FixedLlm } from '../../src/llm/recorded.ts';
import type { Llm } from '../../src/llm/llm.ts';

const q = { recipient: 'mina', situation: 'The courier price rise starts on the 1st. Move to the other courier?', options: [{ id: 'switch', label: 'Move to the other courier', consequence: 'Saves $90 a month.' }, { id: 'stay', label: 'Stay with ours', consequence: 'Costs $90 more a month.' }] };
const past = [{ id: 'mem-aaa', text: 'Decision by Mina: Our courier raises prices 6% next month. Switch? Chosen: Stay with ours.' }, { id: 'mem-bbb', text: 'Decision by Mina: Reorder 200 filters? Chosen: Reorder 200 now.' }];
const is = (code: string) => (e: unknown) => e instanceof LlmError && e.code === code;

test('the prompt shows the question, the past decisions by short ids, and the options last', () => {
  const p = judgePrompt(q, past);
  assert.match(p, /- Stay with ours\. Costs \$90 more a month\./);
  assert.ok(p.indexOf('Past team decisions:') < p.indexOf('The options this agent wrote:'), 'the matter comes before the options');
  assert.match(p, /- d1: Decision by Mina: Our courier/);
  assert.match(p, /- d2: Decision by Mina: Reorder/);
  assert.ok(!p.includes('mem-aaa'), 'memory ids stay inside the desk');
});

test('the judge says what each question is about before it compares them, so two questions built alike stay two', () => {
  const s = JUDGE_SCHEMA as any;
  assert.deepEqual([s.propertyOrdering, s.properties.verdicts.items.propertyOrdering.slice(0, 3)], [['decides', 'verdicts'], ['id', 'decides', 'about']]);
});

const reply = (...verdicts: object[]) => JSON.stringify({ verdicts });
const one = (v: object) => readVerdicts(reply({ id: 'd1', why: 'x', ...v }), past)[0]!;

test('read loosely: fences and extra text are fine; ids map back to memory ids', () => {
  const v = readVerdicts(`Sure:\n\`\`\`json\n${reply({ id: 'd1', about: 'same', new_fact: '', changes_choice: 'no', why: 'Same courier decision.' }, { id: 'd2', about: 'other', new_fact: '', changes_choice: 'no', why: 'About filters.' })}\n\`\`\``, past);
  assert.deepEqual(v, [{ id: 'mem-aaa', verdict: 'yes', why: 'Same courier decision.' }, { id: 'mem-bbb', verdict: 'no', why: 'About filters.' }]);
});

test('the same matter is asked again only when something new could change the choice', () => {
  assert.equal(one({ about: 'same', new_fact: '', changes_choice: 'no' }).verdict, 'yes');
  assert.equal(one({ about: 'same', new_fact: 'none', changes_choice: 'yes' }).verdict, 'yes', '"none" is no fact');
  assert.equal(one({ about: 'same', new_fact: 'before I write the opening post', changes_choice: 'no' }).verdict, 'yes', 'why the agent asks changes nothing');
  assert.deepEqual(one({ about: 'same', new_fact: 'the other courier went out of business', changes_choice: 'yes' }), { id: 'mem-aaa', verdict: 'partly', newFact: 'the other courier went out of business', why: 'x' });
  assert.equal(one({ about: 'related', new_fact: '', changes_choice: 'no' }).verdict, 'partly', 'close, but it settles something else');
});

test('judge strictly: unknown ids drop, skipped ones and answers outside the list never count as a yes', () => {
  const v = readVerdicts(reply({ id: 'd2', about: 'same', new_fact: '', changes_choice: 'no', why: 'Same.' }, { id: 'd9', about: 'same', new_fact: '', changes_choice: 'no', why: 'x' }), past);
  assert.equal(v.length, 2);
  assert.equal(v.find((x) => x.id === 'mem-bbb')!.verdict, 'yes');
  assert.equal(v.find((x) => x.id === 'mem-aaa')!.verdict, 'error');
  assert.equal(one({ about: 'maybe' }).verdict, 'error');
  assert.throws(() => one({ about: 'other', why: 'As an AI, I cannot know.' }), is('meta_talk'));
  assert.throws(() => readVerdicts('no json here', past), is('bad_json'));
  assert.throws(() => readVerdicts('{"answer":"yes"}', past), is('bad_answer'));
});

test('waiting questions: a new fact stands in the question itself; what only the options say does not keep two askers apart', () => {
  const now = { recipient: 'mina', situation: 'Setting up the photo upload. How large may a file be?', options: [{ id: 'a', label: '5 MB', consequence: 'Fast on a phone.' }, { id: 'b', label: '20 MB or more', consequence: 'Full quality; about $9 a month.' }] };
  const open = [{ id: 'card-1', situation: 'What is the largest photo people can upload?', options: [{ id: 'a', label: '10 MB', consequence: 'Enough for most phones.' }] }];
  const read = (situation: string, new_fact: string, more: object = {}) => readWaiting(JSON.stringify({ decides: 'photo size', waiting: [{ id: 'd1', decides: 'photo size', about: 'same', new_fact, changes_choice: 'yes', why: 'Both ask for the size limit.', ...more }] }), { ...now, situation }, open)[0]!;
  for (const fact of ['5 MB or 20 MB', '"20 MB or more"', 'Full quality', 'about $9 a month', 'the 5 MB photo upload']) assert.deepEqual(read(now.situation, fact), { id: 'card-1', verdict: 'yes', why: 'Both ask for the size limit.' }, `only an option: ${fact}`);
  const school = `The school pays for storage up to 20 MB per photo. ${now.situation}`;
  assert.deepEqual(read(school, 'The school pays for storage up to 20 MB per photo'), { id: 'card-1', verdict: 'partly', newFact: 'The school pays for storage up to 20 MB per photo', why: 'Both ask for the size limit.' });
  assert.equal(read(school, 'up to 20 MB').verdict, 'partly', 'the question says it too, so it is not only an option');
  assert.equal(read(school, 'school pays, full quality').verdict, 'partly', 'one word of its own is enough');
  assert.equal(read(now.situation, 'uploads from the second shop').verdict, 'partly', 'said nowhere: in doubt the person gets both');
  assert.equal(read(now.situation, 'photo upload').verdict, 'partly', 'nothing to tell it by: in doubt the person gets both');
  assert.equal(read(school, 'Setting up the photo upload', { changes_choice: 'no' }).verdict, 'yes', 'what the agent is working on changes nothing');
  assert.equal(read(now.situation, '5 MB', { about: 'related' }).verdict, 'partly', 'the options never turn a related question into the same one');
});

test('budget: the same request goes out once, calls are spaced, a per-minute limit waits and retries, the cap stops', async () => {
  let n = 0;
  const waits: number[] = [];
  const inner: Llm = { label: 'x', async complete() { n++; if (n === 2) throw new LlmError('rate_limited', 'slow down'); return { text: `t${n}`, usage: { input: 3, output: 2 }, model: 'm' }; } };
  const b = new BudgetLlm(inner, { gapMs: 1000, maxCalls: 3, wait: async (ms) => { waits.push(ms); } });
  const a1 = await b.complete({ system: 's', prompt: 'p1' });
  const a2 = await b.complete({ system: 's', prompt: 'p1' });
  assert.equal(a1.text, a2.text);
  assert.equal(n, 1);
  assert.equal(b.meter.reused, 1);
  assert.equal(b.meter.input, 6, 'a reused reply still counts as tokens the task used');
  assert.equal((await b.complete({ system: 's', prompt: 'p2' })).text, 't3');
  assert.ok(waits.some((w) => w >= 20_000), 'waited after the per-minute limit');
  assert.ok(waits.some((w) => w > 0 && w <= 1000), 'spaced the calls');
  await assert.rejects(b.complete({ system: 's', prompt: 'p3' }), is('daily_limit'));
  assert.equal(b.sent.calls, 3);
  assert.equal(b.sent.input, 6, 'only real replies count as sent tokens');
});

test('budget: a call the cap turns away counts as failed, so a run cut short is not taken for a whole one', async () => {
  const inner: Llm = { label: 'x', async complete() { return { text: 't', usage: { input: 1, output: 1 }, model: 'm' }; } };
  const b = new BudgetLlm(inner, { gapMs: 0, maxCalls: 1 });
  await b.complete({ system: 's', prompt: 'p1' });
  await assert.rejects(b.complete({ system: 's', prompt: 'p2' }), is('daily_limit'));
  assert.equal(b.sent.calls, 1, 'nothing more was sent');
  assert.equal(b.sent.failed, 1);
  assert.equal(b.meter.failed, 1, 'the run knows one of its questions went without the model');
  assert.equal((await b.complete({ system: 's', prompt: 'p1' })).text, 't', 'a reply it already has can still be read');
});

test('budget: a busy service (HTTP 500 or 503) is tried again after a wait', async () => {
  let n = 0;
  const waits: number[] = [];
  const inner: Llm = { label: 'x', async complete() { n++; if (n === 1) throw new LlmError('busy', 'Gemini is busy (HTTP 503)'); return { text: 'ok', usage: { input: 1, output: 1 }, model: 'm' }; } };
  const b = new BudgetLlm(inner, { gapMs: 0, maxCalls: 3, wait: async (ms) => { waits.push(ms); } });
  assert.equal((await b.complete({ system: 's', prompt: 'p' })).text, 'ok');
  assert.equal(n, 2);
  assert.ok(waits.some((w) => w >= 20_000));
});

test('budget: a run of its own asks again, and reads its own replies back', async () => {
  let sent = 0;
  const llm = new BudgetLlm({ label: 'x', complete: async () => ({ text: String(++sent), usage: { input: 1, output: 1 }, model: 'x' }) }, { gapMs: 0 });
  const ask = async (scope: string) => { llm.scope = scope; return (await llm.complete({ system: 's', prompt: 'p' })).text; };
  assert.deepEqual([await ask('run 1: '), await ask('run 1: '), await ask('run 2: '), await ask('run 1: ')], ['1', '1', '2', '1']);
});

test('fixed replies answer by request kind', async () => {
  const f = new FixedLlm({ judge: '{"verdicts":[]}' });
  assert.equal((await f.complete({ system: 's', prompt: 'p', schema: { type: 'object', properties: { verdicts: {} } } })).text, '{"verdicts":[]}');
  await assert.rejects(f.complete({ system: 's', prompt: 'p', schema: { type: 'object', properties: { cause: {} } } }), is('not_recorded'));
});

test('the ids the model works with never reach the reason a person reads', () => {
  const why = (w: string) => one({ about: 'same', new_fact: '', changes_choice: 'no', why: w }).why;
  assert.equal(why('Decision d1 already settled that prices update within an hour.'), 'The earlier decision already settled that prices update within an hour.');
  assert.equal(why('Past decision d2 is about card fees.'), 'The earlier decision is about card fees.');
  assert.equal(why('This was settled. The team decision (d1) still fits.'), 'This was settled. The earlier decision still fits.');
  assert.equal(why('Nothing new compared with d1.'), 'Nothing new compared with the earlier decision.');
  assert.equal(why('Past decisions d1, d2 and d3 are about other orders.'), 'The earlier decisions are about other orders.');
});

test('the cases of the fresh set: 8 of each kind, every matter its own, and options that do what the kind says', () => {
  const fresh = AGAIN.filter((c) => c.set === 'fresh'), of = (kind: string) => fresh.filter((c) => c.kind === kind);
  assert.deepEqual(['same', 'other', 'new'].map((k) => of(k).length), [8, 8, 8]);
  assert.equal(new Set(AGAIN.map((c) => c.id)).size, AGAIN.length);
  assert.equal(new Set([...fresh, ...AGAIN.filter((c) => c.set === 'held' && c.kind !== 'new')].map((c) => c.past.situation)).size, 24 + 16, 'no matter comes twice');
  for (const c of fresh) assert.ok(c.past.options.some((o) => o.id === c.past.chose) && c.past.situation !== c.now.situation, c.id);
  const words = (xs: Array<{ label: string }>) => xs.flatMap((o) => o.label.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !['the', 'with', 'for', 'and', 'one'].includes(w));
  for (const c of of('other')) assert.deepEqual(words(c.now.options).filter((w) => words(c.past.options).includes(w)), [], `${c.id}: no option comes back`);
});

test('the twin cases: eight questions built like a decided one but about another thing, four that a decision for all covers', () => {
  const twin = AGAIN.filter((c) => c.set === 'twin'), covered = twin.filter((c) => c.kind === 'same');
  assert.deepEqual([twin.length, covered.length], [12, 4]);
  assert.equal(new Set(AGAIN.filter((c) => c.set === 'twin' || c.set === 'fresh').map((c) => c.past.situation)).size, 12 + 24, 'no matter comes twice');
  const words = (t: string) => new Set(t.toLowerCase().match(/[a-z0-9:]{3,}/g) ?? []);
  for (const c of twin) {
    const past = words(c.past.situation), now = words(c.now.situation), shared = [...now].filter((w) => past.has(w)).length / now.size;
    if (c.kind === 'new') assert.ok(shared >= 0.5, `${c.id}: built alike (${shared.toFixed(2)})`);
  }
  for (const c of covered) {
    const chosen = words(c.past.options.find((o) => o.id === c.past.chose)!.label);
    assert.ok(c.now.options.some((o) => [...words(o.label)].some((w) => chosen.has(w))), `${c.id}: the agent can follow it`);
  }
});

test('the check of waiting questions: joining is right for the same matter, on its own card, and wrong when something new was said', async () => {
  const joins = (id: string): DecisionJudge => ({ label: 'test', judge: async () => ({ verdicts: [] }), waiting: async (_q, open) => ({ verdicts: open.map((o) => ({ id: o.id, verdict: o.id === id ? 'yes' : 'no', why: '' })) }) });
  const cases = (['same', 'other', 'new'] as const).map((k) => AGAIN.find((c) => c.set === 'held' && c.kind === k)!);
  const right = async (id: string) => (await checkWaiting(joins(id), cases)).map((r) => r.right);
  assert.deepEqual(await right('own'), [true, true, false]);
  assert.deepEqual(await right('other-0'), [false, false, false]);
  assert.deepEqual(await right('nobody'), [false, false, true]);
});
