// A team's desk: what a person can do on it, step by step, on the real pages.
import { test, expect } from '@playwright/test';
import { DeskScreen, call, measuredShare, tooSmall, widerThanScreen } from './desk.page.ts';

test.beforeEach(async ({ request }) => { await call(request, '/api/reset', {}); });

test('one tap decides, and the report explains it', async ({ page, request }) => {
  const asked = await call(request, '/api/ask', { agentId: 'agent-ops' });
  const desk = new DeskScreen(page);
  await desk.open();
  await expect(desk.list().getByText('1 needs you')).toBeVisible();
  await desk.option('Shorten to 1 hour').click();
  await expect(desk.list().getByText('Nothing needs you')).toBeVisible();
  await expect(desk.read().getByText('You chose this')).toBeVisible();
  await expect(desk.option('Shorten to 1 hour')).toHaveCount(0); // a settled question cannot be answered twice

  await desk.go('Decided');
  await expect(desk.row('Shorten to 1 hour')).toBeVisible();
  await desk.button('Audit report').click();
  const link = desk.read().getByRole('link', { name: 'Open report' });
  await expect(link).toHaveAttribute('href', /^\/report\/[0-9a-f]{64}$/);
  expect(await (await request.get((await link.getAttribute('href'))!)).text()).toContain(`# Audit report: ${asked.card.id}`);
  const [report] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await expect(report.getByRole('heading', { level: 2 })).toContainText(['1. Question', '2. Question rules found', '3. How the card was built', '4. Answer', '5. Result']);
  await report.close();
  await desk.button('Replay').click();
  await expect(desk.read().getByText(/^Replayed from the record: .* came out the same\.$/)).toBeVisible();
  expect(desk.errors).toEqual([]);
});

test('a reply that is no answer becomes a rule, in the words the person approves', async ({ page, request }) => {
  await call(request, '/api/ask', { agentId: 'agent-build' });
  const desk = new DeskScreen(page);
  await desk.open();
  await desk.ownAnswer().fill('What is a canary? What is p95?');
  await desk.ownAnswer().press('Enter');
  await expect(desk.rule()).toHaveValue('Use plain words. I do not know canary or p95.');
  await expect(desk.list().getByText('1 needs you')).toBeVisible(); // the rule still waits
  await desk.rule().fill('Use plain words, please. I do not know canary or p95.');
  await desk.button('Approve rule').click();
  await expect(desk.read().getByText('Rule you approved:')).toBeVisible();

  await desk.go('Memory');
  await expect(desk.title()).toHaveText('Use plain words, please. I do not know canary or p95.');
  const { rules } = await call(request, '/api/state');
  expect(rules.map((r: { status: string }) => r.status)).toEqual(['approved']);
});

test('the person can name another cause than the one the desk picked', async ({ page, request }) => {
  await call(request, '/api/ask', { agentId: 'agent-build' });
  const desk = new DeskScreen(page);
  await desk.open();
  await desk.button("Don't know").click();
  await expect(desk.rule()).toBeVisible();
  await desk.button('Something else?').click();
  await expect(desk.button('Words I did not know')).toHaveAttribute('aria-pressed', 'true');
  await expect(desk.words()).toHaveValue('canary, p95');
  await desk.button('Did not say what changes').click();
  await desk.button('Write the rule again').click();
  await expect(desk.rule()).not.toHaveValue(/plain words/);
  await desk.button('Approve rule').click();
  await expect(desk.read().getByText('Rule you approved:')).toBeVisible();
  const { failures, rules } = await call(request, '/api/state');
  expect(failures[0].cause).toBe('consequences_hidden');
  expect(rules.filter((r: { status: string }) => r.status === 'approved')).toHaveLength(1);
});

test('nothing leaves the team without an approval, and a private fact stops a message', async ({ page, request }) => {
  await call(request, '/api/private', { fact: 'Mina is out Friday afternoon for a dentist appointment.', phrases: ['dentist'] });
  await call(request, '/api/actions', { agentId: 'agent-build', kind: 'publish', to: 'status page', content: 'Checkout gets faster tonight. No downtime expected.' }, null);
  await call(request, '/api/actions', { agentId: 'agent-support', kind: 'send', to: 'newsletter', content: 'Replies may be slow because Mina is at the dentist on Friday.' }, null);
  const desk = new DeskScreen(page);
  await desk.open();
  await desk.row(/Stopped before sending/).click();
  await expect(desk.read().getByText('Why it stopped:')).toBeVisible();
  await expect(desk.approveInList()).toHaveCount(1); // the stopped one offers no way around
  await desk.approveInList().click();
  await expect(desk.approveInList()).toHaveCount(0);
  const { actions } = await call(request, '/api/state');
  expect(Object.fromEntries(actions.map((a: { kind: string; state: string }) => [a.kind, a.state]))).toEqual({ publish: 'approved', send: 'blocked' });
});

test('a private note goes in on the Memory page, and a message that repeats it is stopped', async ({ page, request }) => {
  const desk = new DeskScreen(page);
  await desk.open('/memory');
  await desk.row('Add a private note').click();
  await desk.button('Save note').click();
  await expect(desk.note()).toBeFocused(); // nothing to save yet
  await desk.note().fill('I am at the dentist on Friday afternoon.');
  await desk.noteWords().fill('dentist, root canal');
  await desk.button('Save note').click();
  await expect(desk.title()).toHaveText('I am at the dentist on Friday afternoon.');
  await expect(desk.read()).toContainText('Any message that says dentist or root canal is stopped before it leaves.');
  await call(request, '/api/actions', { agentId: 'agent-support', kind: 'send', to: 'newsletter', content: 'Replies may be slow because Mina is at the dentist on Friday.' }, null);
  await expect(desk.list().getByText('Stopped 1 message.')).toBeVisible();
  await expect(desk.read().getByRole('heading', { name: 'What it stopped' })).toBeVisible();
});

test('a question the team already decided is not asked, and requests between agents are shown', async ({ page, request }) => {
  const first = await call(request, '/api/ask', { agentId: 'agent-ops' });
  await call(request, `/api/cards/${first.card.id}/answer`, { kind: 'option', optionId: 'hour' });
  expect((await call(request, '/api/ask', { agentId: 'agent-ops' })).state).toBe('followed');
  const req = await call(request, '/api/requests', { from: 'agent-ops', to: 'agent-build', text: 'Hold the checkout release until the price refresh is live.' }, null);
  await call(request, `/api/requests/${req.id}/accept`, { by: 'agent-build' }, null);
  const desk = new DeskScreen(page);
  await desk.open();
  await expect(desk.list().getByText('Not asked. The team already decided: Shorten to 1 hour.')).toBeVisible();
  const between = page.getByRole('region', { name: 'Agent requests' });
  await expect(between).toContainText('Hold the checkout release until the price refresh is live.');
  await expect(between).toContainText('is on it');
  await desk.go('Decided');
  await expect(desk.read().getByText('You had already decided')).toBeVisible();
});

test("what an answer taught the team: Meko's score before and after, and words alone from a memory that has none", async ({ page, request }) => {
  const asked = await call(request, '/api/ask', { agentId: 'agent-ops' });
  await call(request, `/api/cards/${asked.card.id}/answer`, { kind: 'option', optionId: 'hour' });
  const desk = new DeskScreen(page), search = desk.read().getByRole('heading', { name: 'The same search in team memory' });
  await desk.open(`/memory#learned-${asked.card.id}`);
  await expect(desk.row('Nothing close before, found now.')).toBeVisible();
  await expect(desk.title()).toHaveText('Shorten to 1 hour');
  await expect(search).toHaveCount(0);

  await page.route('**/api/state', async (route) => { // the same record the way Meko leaves it, with its two grades
    const state = await (await route.fetch()).json();
    Object.assign(state.cards[0], { firstLook: { band: 'low', best: 0.3 }, learned: { before: 'low', after: 'high', match: 0.82, by: 'meko' } });
    await route.fulfill({ json: state });
  });
  await page.reload();
  await expect(desk.row('Closest match was 0.30, now 0.82.')).toBeVisible();
  await expect(search).toBeVisible();
  await expect(desk.read()).toContainText('Meko ran it again and graded both. 1.00 is a perfect match.');
  expect(desk.errors).toEqual([]);
});

test('a decision taken back is asked again, with the earlier choice on the card', async ({ page, request }) => {
  const first = await call(request, '/api/ask', { agentId: 'agent-ops' });
  await call(request, `/api/cards/${first.card.id}/answer`, { kind: 'option', optionId: 'hour' });
  const desk = new DeskScreen(page);
  await desk.open();
  await desk.go('Decided');
  await desk.button('Ask me next time').click();
  await expect(desk.read().getByText('You will be asked next time.')).toBeVisible();
  await expect(desk.button('Let agents follow it again')).toBeVisible();
  expect((await call(request, '/api/ask', { agentId: 'agent-ops' })).state).toBe('shown');
  await expect(page.getByRole('link', { name: 'Inbox 1' })).toBeVisible();
  await desk.go('Inbox');
  await expect(desk.read().getByRole('heading', { name: 'Your earlier decision' })).toBeVisible();
  await expect(desk.read().getByText('You chose Shorten to 1 hour')).toBeVisible();
});

test('a question that arrives while the page is open shows up, and what is being typed stays', async ({ page, request }) => {
  await call(request, '/api/ask', { agentId: 'agent-ops' });
  const desk = new DeskScreen(page);
  await desk.open();
  await desk.ownAnswer().fill('Every six hours, and');
  await call(request, '/api/ask', { agentId: 'agent-build' });
  await expect(desk.list().getByText('2 need you')).toBeVisible();
  await expect(desk.ownAnswer()).toHaveValue('Every six hours, and');
  await expect(desk.ownAnswer()).toBeFocused();
});

test('the numbers and the address for a real agent are there on an empty desk', async ({ page }) => {
  const desk = new DeskScreen(page), asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await desk.open('/numbers');
  await expect(desk.read().getByText(measuredShare(), { exact: true }).first()).toBeVisible();
  expect(asked.filter((path) => path === '/api/numbers')).toHaveLength(1); // the page asks early, and that answer is the one it uses
  await desk.go('Connect');
  await expect(desk.read().getByText(`claude mcp add --transport http ask-once ${new URL(page.url()).origin}/mcp`)).toBeVisible();
  for (const name of ['Gemini CLI', 'Codex', 'Cursor', 'Any other agent']) { await desk.row(name).click(); await expect(desk.read().getByText('/mcp').first()).toBeVisible(); }
  expect(desk.errors).toEqual([]);
});

test('on a phone the list, one question and the bar fit the screen', async ({ page, request }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await call(request, '/api/ask', { agentId: 'agent-ops' });
  const desk = new DeskScreen(page);
  await desk.open();
  await expect(desk.read()).toBeHidden();
  await desk.row(/Store agent/).click();
  await expect(desk.option('Shorten to 1 hour')).toBeVisible();
  expect(await widerThanScreen(page)).toEqual([]);
  expect(await tooSmall(page)).toEqual([]);
  await desk.button('Inbox').click();
  await expect(desk.list()).toBeVisible();
  await desk.go('Memory');
  await desk.row('Add a private note').click();
  await expect(desk.button('Save note')).toBeVisible();
  expect(await widerThanScreen(page)).toEqual([]);
  expect(await tooSmall(page)).toEqual([]);
  await desk.button('Memory').click();
  for (const name of ['Decided', 'Memory', 'Numbers', 'Connect'] as const) { await desk.go(name); expect(await widerThanScreen(page)).toEqual([]); }
});
