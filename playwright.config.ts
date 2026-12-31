// Screen tests. Two servers, both with the test double memory: a team's desk with fixed model replies, and the public
// demo with the replies it ships with. Neither needs Meko, a key or the network.
import { defineConfig } from '@playwright/test';

const DESK = Number(process.env.UI_PORT ?? 7831), DEMO = DESK + 1;
const server = (port: number, env: Record<string, string>) => ({
  command: 'node src/server.ts', url: `http://127.0.0.1:${port}/`, reuseExistingServer: false, timeout: 20_000,
  env: { PORT: String(port), ASK_ONCE_STORE: 'double', ...env },
});
export default defineConfig({
  testDir: 'tests/ui',
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  reporter: [['list']],
  use: { viewport: { width: 1280, height: 900 }, contextOptions: { reducedMotion: 'reduce' } },
  projects: [
    { name: 'desk', testMatch: 'desk.spec.ts', use: { baseURL: `http://127.0.0.1:${DESK}` } },
    { name: 'demo', testMatch: 'demo.spec.ts', use: { baseURL: `http://127.0.0.1:${DEMO}` } },
    { name: 'demo on a phone', testMatch: 'demo.spec.ts', use: { baseURL: `http://127.0.0.1:${DEMO}`, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
  ],
  webServer: [
    server(DESK, { ASK_ONCE_DB: ':memory:', LLM_FIXED_FILE: 'tests/ui/fixed_llm.json' }),
    server(DEMO, { ASK_ONCE_DEMO: '1' }),
  ],
});
