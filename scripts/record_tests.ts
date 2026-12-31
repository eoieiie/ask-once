// Runs the three test suites once and keeps what passed: unit tests, live tests on real Meko, browser tests.
// Run: node scripts/record_tests.ts   Writes docs/runs/tests_<time>.json. Needs scripts/get_meko.sh run once and Playwright's Chromium.
import { spawnSync, execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const git = (cmd: string) => { try { return execSync(`git ${cmd}`, { encoding: 'utf8' }).trim(); } catch { return ''; } };
const commit = git('rev-parse --short HEAD'), dirty = git('status --porcelain --untracked-files=no') !== '';
const SUITES = [
  { name: 'unit', command: 'npm run -s check' },
  { name: 'live on real Meko', command: 'bash scripts/with_meko.sh npm run -s test:integration' },
  { name: 'browser', command: 'npx playwright test' },
];
const num = (text: string, re: RegExp) => { const m = text.match(re); return m ? Number(m[1]) : 0; };
const suites = [];
for (const s of SUITES) {
  const t0 = Date.now();
  const r = spawnSync('bash', ['-c', s.command], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: '1' } });
  const text = `${r.stdout}\n${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, '');
  const node = /^[ℹ#] tests (\d+)/m.test(text);
  const res = node
    ? { tests: num(text, /^[ℹ#] tests (\d+)/m), pass: num(text, /^[ℹ#] pass (\d+)/m), fail: num(text, /^[ℹ#] fail (\d+)/m), skipped: num(text, /^[ℹ#] skipped (\d+)/m) }
    : { tests: num(text, /(\d+) passed/) + num(text, /(\d+) failed/) + num(text, /(\d+) skipped/), pass: num(text, /(\d+) passed/), fail: num(text, /(\d+) failed/), skipped: num(text, /(\d+) skipped/) };
  suites.push({ ...s, exitCode: r.status, ...res, ms: Date.now() - t0 });
  console.log(s.name, JSON.stringify(res), 'exit', r.status);
  if (r.status !== 0) console.log(text.split('\n').filter((l) => /fail|Error|not ok|✖/i.test(l)).slice(0, 20).join('\n'));
}
const out = { at: new Date().toISOString(), commit, dirty, node: process.version, suites };
const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).replace(/[-: ]/g, '').slice(0, 12);
const file = fileURLToPath(new URL(`../docs/runs/tests_${stamp.slice(0, 8)}_${stamp.slice(8)}.json`, import.meta.url));
writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log('wrote', file.split('/').slice(-3).join('/'));
