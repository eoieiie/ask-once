// The one place that knows how to find things on the desk. Roles and names only, never classes, so the look can change
// without touching a test. What a person cannot find by reading the screen, a test does not get to click.
import { readFileSync, readdirSync } from 'node:fs';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

// What the numbers page should say first: the share of questions that took one answer or none, in the newest record.
export const measuredShare = () => {
  const runs = new URL('../../docs/runs/', import.meta.url);
  const newest = readdirSync(runs).filter((f) => /^measure_\d{8}_\d{4}\.json$/.test(f)).sort().at(-1)!;
  const { summary } = JSON.parse(readFileSync(new URL(newest, runs), 'utf8'));
  const arm = Object.keys(summary).find((k) => k !== 'raw' && k !== 'off')!;
  return `${Math.round(summary[arm].settled.mean * 1000) / 10}%`;
};

export type PageName = 'Inbox' | 'Decided' | 'Memory' | 'Numbers' | 'Connect';
const plain = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class DeskScreen {
  readonly page: Page;
  readonly errors: string[] = [];
  constructor(page: Page) {
    this.page = page;
    page.on('console', (m) => { if (m.type() === 'error') this.errors.push(m.text()); });
    page.on('pageerror', (e) => this.errors.push(e.message));
  }
  async open(path = '/') {
    await this.page.goto(path);
    await expect(this.list().getByRole('heading', { level: 1 })).toBeVisible();
  }
  async go(name: PageName) {
    await this.page.getByRole('link', { name: new RegExp(`^${name}`) }).click();
    await expect(this.list().getByRole('heading', { level: 1, name })).toBeVisible();
  }
  list() { return this.page.locator('#list'); }
  read() { return this.page.locator('#read'); }
  guide() { return this.page.locator('#guide'); }
  row(text: string | RegExp) { return this.list().getByRole('button', { name: text }).first(); }
  // An option's name starts with its label. The settled ones are no longer buttons.
  option(label: string) { return this.read().getByRole('button', { name: new RegExp(`^${plain(label)}`) }); }
  button(name: string) { return this.read().getByRole('button', { name, exact: true }); }
  ownAnswer() { return this.read().getByRole('textbox', { name: 'Your own answer' }); }
  rule() { return this.read().getByRole('textbox', { name: 'Rule text' }); }
  words() { return this.read().getByRole('textbox', { name: 'Words you did not know' }); }
  note() { return this.read().getByRole('textbox', { name: 'Private note' }); }
  noteWords() { return this.read().getByRole('textbox', { name: 'Words that give it away' }); }
  approveInList() { return this.list().getByRole('button', { name: 'Approve', exact: true }); }
  title() { return this.read().getByRole('heading', { level: 2 }).first(); }
}

// Seeding goes through the same HTTP API the agents and the page use.
export async function call(request: APIRequestContext, path: string, body?: unknown, person: string | null = 'mina') {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (person) headers['X-Ask-Once-Person'] = person;
  const r = body === undefined ? await request.get(path, { headers }) : await request.post(path, { headers, data: body });
  const j = await r.json();
  if (!r.ok()) throw new Error(`${path}: ${j.message ?? j.error}`);
  return j;
}

// Everything a finger has to hit on a phone, and what is too small for it (WCAG 2.5.8 asks for 24 pixels, we ask for 34).
export const tooSmall = (page: Page, min = 34) => page.evaluate((min) => [...document.querySelectorAll('button, a[href], input, textarea')]
  .map((el) => ({ name: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40), box: el.getBoundingClientRect(), inText: el.classList.contains('link') }))
  .filter(({ box, inText }) => box.width > 0 && !inText && Math.min(box.width, box.height) < min)
  .map(({ name, box }) => `${name}: ${Math.round(box.width)} x ${Math.round(box.height)}`), min);
// A card slides in from the side on a phone, so the width counts once nothing moves.
export const widerThanScreen = (page: Page) => page.evaluate(async () => {
  for (let moving; (moving = document.getAnimations().filter((a) => a.playState === 'running')).length;) await Promise.allSettled(moving.map((a) => a.finished));
  return [...document.querySelectorAll('body, #list, #read, #guide')]
    .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1).map((el) => `${el.id || 'body'} ${el.scrollWidth} in ${el.clientWidth}`);
});
