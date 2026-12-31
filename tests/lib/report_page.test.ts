import test from 'node:test';
import assert from 'node:assert/strict';
import { reportBody, reportPage } from '../../src/lib/report_page.ts';

test('a report page keeps every line of the file and sets its marks in type', () => {
  const md = '# Audit report: card-4\n\nMade today.\n\n## 1. Question\n\n- Release agent asked Mina: Ship it?\n- She said yes.\n\n**Input**\n\n> Line one.\n>\n> Line two.\n\n1. Read the rules.\n2. Saved it.\n\nTurn `8c0b` of a conversation.\n\n| # | Who |\n|---|---|\n| 4 | Ask Once |\n';
  assert.equal(reportBody(md), ['<h1>Audit report: card-4</h1>', '<p>Made today.</p>', '<h2>1. Question</h2>', '<ul><li>Release agent asked Mina: Ship it?</li><li>She said yes.</li></ul>', '<p><strong>Input</strong></p>',
    '<blockquote><p>Line one.</p><p>Line two.</p></blockquote>', '<ol><li>Read the rules.</li><li>Saved it.</li></ol>', '<p>Turn <code>8c0b</code> of a conversation.</p>',
    '<div class="wide"><table><thead><tr><th>#</th><th>Who</th></tr></thead><tbody><tr><td>4</td><td>Ask Once</td></tr></tbody></table></div>'].join('\n'));
});

test('words from an agent never become part of the page', () => {
  const page = reportPage('# Audit report: <b>x</b>\n\n- Agent wrote: "<script>alert(1)</script>" & `<img src=x onerror=y>`\n> <a href="javascript:z">\n', 'ab<');
  assert.doesNotMatch(page.replace(/^<!doctype html>[\s\S]*?<\/head>/, ''), /<(script|img|b>|a href="j)/);
  assert.match(page, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.match(page, /<title>Audit report: &#60;b&#62;x&#60;\/b&#62;<\/title>/);
});
