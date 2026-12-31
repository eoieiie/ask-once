// The public demo as a visitor meets it: only the guide's own buttons and the answers on the screen, from the first
// question to the end, then a full week. Runs on a desktop and on a phone.
import { test, expect, type Page } from '@playwright/test';
import { DeskScreen, measuredShare, tooSmall, widerThanScreen } from './desk.page.ts';

const step = (desk: DeskScreen, n: number) => expect(desk.guide()).toContainText(`${n} of 7`, { timeout: 15_000 });
const fits = async (page: Page) => { expect(await widerThanScreen(page)).toEqual([]); expect(await tooSmall(page, 32)).toEqual([]); };
const press = (desk: DeskScreen, name: string | RegExp) => desk.guide().getByRole('button', { name }).click();

test('one morning, from a question Mina cannot answer to agents that no longer need to ask', async ({ page }) => {
  const desk = new DeskScreen(page), onPhone = page.viewportSize()!.width < 900;
  await desk.open();
  await step(desk, 1);
  if (onPhone) await press(desk, 'Show me'); // the question first, then the reply
  await fits(page);
  await press(desk, /What is a canary/);

  await step(desk, 2);
  await expect(desk.rule()).toHaveValue('Use plain words. I do not know canary, p95 or blast radius.');
  await fits(page);
  await desk.button('Approve rule').click();

  await step(desk, 3);
  await desk.option('Try it on 5% of visitors for one hour').click();

  await step(desk, 4);
  await expect(desk.guide()).toContainText('your rule reached it too');
  await desk.option('Shorten to 1 hour').click();

  await step(desk, 5);
  await expect(desk.read()).toContainText('You had already decided');
  await expect(desk.read()).toContainText('Shorten to 1 hour');
  await press(desk, 'Next');

  await step(desk, 6);
  await expect(desk.read()).toContainText('Support agent and Books agent');
  await desk.option('Refund all 31 orders now').click();

  await step(desk, 7);
  await expect(desk.read()).toContainText('Why it stopped:');
  await fits(page);
  if (onPhone) { await press(desk, 'Open the post'); await desk.button('Approve').click(); } else await desk.approveInList().click();

  await expect(desk.guide()).toContainText('Answer once, and every agent knows.', { timeout: 15_000 });
  await fits(page);
  await press(desk, 'See what Meko learned'); // straight to the decision a second agent used
  await expect(desk.read().getByRole('heading', { name: 'Now team knowledge' })).toBeVisible();
  const onMeko = await desk.read().getByText('Kept in Meko').count(); // this file also runs against the address on the internet, which keeps its memory in Meko
  await expect(desk.read().getByRole('heading', { name: 'The same search in team memory' })).toHaveCount(onMeko); // only Meko gives a score
  if (!onMeko) await expect(desk.read()).not.toContainText(/\d\.\d\d/);
  await expect(desk.guide().getByRole('button', { name: 'See what Meko learned' })).toHaveCount(0); // already there
  await desk.guide().getByRole('link', { name: 'Connect your agent' }).click();
  await expect(desk.list().getByRole('heading', { level: 1, name: 'Connect' })).toBeVisible();
  expect(desk.errors).toEqual([]);
});

test('a full week, and back to the start', async ({ page }) => {
  const desk = new DeskScreen(page);
  await desk.open();
  await press(desk, 'Skip to a full week');
  await expect(desk.guide()).toContainText("A week of the shop's questions", { timeout: 30_000 });
  await expect(desk.row(/stopped halfway\. Pick who takes over\./)).toBeVisible(); // an agent that stopped: its request goes on from the record
  await desk.go('Decided');
  await expect(desk.list().getByRole('heading', { name: 'Not asked again' })).toBeVisible();
  await fits(page);
  await desk.go('Memory');
  await expect(desk.list().getByText('Rewrote 4 questions before you saw them.')).toBeVisible();
  await fits(page);
  await desk.go('Numbers');
  await expect(desk.row(new RegExp(`^Took one answer or none.*\\b${measuredShare().replace('.', '\\.')}`))).toBeVisible();
  await fits(page);
  await press(desk, 'Start over');
  await step(desk, 1);
  expect(desk.errors).toEqual([]);
});

test('two visitors never see each other', async ({ browser, baseURL }) => {
  const [a, b] = await Promise.all([0, 1].map(async () => new DeskScreen(await (await browser.newContext({ baseURL })).newPage())));
  await a!.open(); await b!.open();
  await a!.row(/Release agent/).click();
  await a!.option('Ship to everyone now').click();
  await expect(a!.read()).toContainText('You chose this');
  await expect(b!.list().getByText('1 needs you')).toBeVisible();
  await expect(b!.guide()).toContainText('1 of 7');
  await Promise.all([a!.page.context().close(), b!.page.context().close()]);
});
