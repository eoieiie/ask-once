// An audit report shown as a page. The file kept in Meko stays exactly as it was saved; this only sets it in type.
// Its words come from people and agents, so every line is escaped before any mark in it is read.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const inline = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
const cells = (row: string, tag: string) => `<tr>${row.replace(/\s*\|\s*$/, '').split('|').map((c) => `<${tag}>${inline(c.trim())}</${tag}>`).join('')}</tr>`;

/** The few marks a report uses: headings, lists, quotes, a table and plain lines. */
export function reportBody(md: string): string {
  const lines = md.split('\n'), out: string[] = [];
  let i = 0;
  const run = (mark: RegExp) => { const got: string[] = []; for (; i < lines.length && mark.test(lines[i]!); i += 1) got.push(lines[i]!.replace(mark, '')); return got; };
  const items = (mark: RegExp) => run(mark).map((x) => `<li>${inline(x)}</li>`).join('');
  while (i < lines.length) {
    const line = lines[i]!, head = /^(##?) (.*)$/.exec(line);
    if (head) { out.push(`<h${head[1]!.length}>${inline(head[2]!)}</h${head[1]!.length}>`); i += 1; }
    else if (line.startsWith('- ')) out.push(`<ul>${items(/^- /)}</ul>`);
    else if (/^\d+\. /.test(line)) out.push(`<ol>${items(/^\d+\. /)}</ol>`);
    else if (line.startsWith('>')) out.push(`<blockquote>${run(/^> ?/).filter(Boolean).map((x) => `<p>${inline(x)}</p>`).join('')}</blockquote>`);
    else if (line.startsWith('|')) { const [top, , ...rows] = run(/^\| ?/); out.push(`<div class="wide"><table><thead>${cells(top!, 'th')}</thead><tbody>${rows.map((r) => cells(r, 'td')).join('')}</tbody></table></div>`); }
    else { if (line.trim()) out.push(`<p>${inline(line)}</p>`); i += 1; }
  }
  return out.join('\n');
}

const STYLE = `body{margin:0;background:#fff;color:var(--gray-900);font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main,footer{max-width:940px;margin:0 auto;padding:36px 32px 0;display:grid;grid-template-columns:210px minmax(0,1fr);column-gap:36px}
h1,main>p:nth-of-type(-n+2){grid-column:1/-1}h1{margin:0 0 6px;font-size:var(--fs-24);line-height:1.25;letter-spacing:-.01em}h1~p{margin:0;color:var(--gray-600);font-size:var(--fs-13)}
h2{grid-column:1;grid-row:span 3;margin:22px 0 0;font-size:var(--fs-15);line-height:1.5}main>:not(h1,h2){grid-column:2}h1~p{grid-column:1/-1}h2~p{grid-column:2;margin:10px 0 0}
ul,ol,blockquote{margin:10px 0 0;padding:0}ul{list-style:none}ol{padding-left:20px}li+li,blockquote p+p{margin-top:5px}blockquote p{margin:0}h2~p strong{color:var(--gray-900)}
code{font:.92em/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}.wide{overflow-x:auto}table{border-collapse:collapse;font-size:var(--fs-13)}th,td{text-align:left;padding:4px 18px 4px 0;vertical-align:top}th{color:var(--gray-600);font-weight:500}
footer{padding-top:28px;padding-bottom:56px;color:var(--gray-600);font-size:var(--fs-13)}footer p{grid-column:2;margin:0}footer a{color:#2457d6}main h2+*{margin-top:22px}
@media (max-width:700px){main,footer{display:block;padding-left:20px;padding-right:20px}main h2+*{margin-top:8px}}`;

export const reportPage = (md: string, sha: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(/^# (.*)$/m.exec(md)?.[1] ?? 'Audit report')}</title><link rel="stylesheet" href="/web/tokens.css"><style>${STYLE}</style></head>
<body><main>
${reportBody(md)}
</main><footer><p>This is the file saved in Meko, set in type. sha256 <code>${esc(sha)}</code> <a href="?raw">Open the file itself</a></p></footer></body></html>
`;
