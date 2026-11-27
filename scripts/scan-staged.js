// Pre-commit check: this repo is public, so the staged change may carry no live value (CLAUDE.md § Never commit).
// It reads the added lines of the staged diff, and every staged workflow JSON whole for its credential ids.
// Run by .githooks/pre-commit (enable once per clone: git config core.hooksPath .githooks), or by hand.
const fs = require('node:fs');
const { execSync } = require('node:child_process');

const git = (args) => execSync(`git ${args}`, { encoding: 'utf8', maxBuffer: 1 << 27 });
const SHAPES = [
  // A Google file id is 33-44 id characters starting with 1, and mixed case unlike a commit hash.
  ['Google document id', /(?<![\w-])1[\w-]{32,43}(?![\w-])/g, (m) => /[A-Z]/.test(m)],
  ['Telegram bot token', /\d{8,10}:[\w-]{35}/g],
  ['numeric Telegram chat id', /"chatId":\s*"=?-?\d{6,}"/g],
  ['JWT', /eyJ[\w-]{10,}\.eyJ[\w-]{10,}/g],
];
const envFile = '.claude/n8n-api.env';
if (fs.existsSync(envFile)) {
  const url = /^N8N_API_URL=["']?([^"'\r\n]+)/m.exec(fs.readFileSync(envFile, 'utf8'))?.[1];
  if (url) SHAPES.push(['n8n instance host', new RegExp(new URL(url).host.replace(/\./g, '\\.'), 'g')]);
}

const hits = [];
let file = '';
for (const line of git('diff --cached -U0 --no-color').split('\n')) {
  if (line.startsWith('+++ ')) { file = line.slice(6); continue; }
  if (!line.startsWith('+')) continue;
  for (const [what, re, keep = () => true] of SHAPES) {
    for (const m of line.match(re) || []) if (keep(m)) hits.push(`${file}: ${what} ${m.slice(0, 6)}…`);
  }
}
for (const f of git('diff --cached --name-only --diff-filter=AM -- "*.json"').split('\n').filter(Boolean)) {
  let wf;
  try { wf = JSON.parse(git(`show :"${f}"`)); } catch { continue; }
  for (const n of wf.nodes || []) {
    for (const c of Object.values(n.credentials || {})) {
      if (!String(c.id).startsWith('CREDENTIAL_ID_')) hits.push(`${f}: node "${n.name}" credential id is not a CREDENTIAL_ID_ placeholder`);
    }
  }
}
if (hits.length) {
  console.error(`scan-staged: ${hits.length} live value(s) staged; use a placeholder (CLAUDE.md § Never commit):`);
  for (const h of hits) console.error('  ' + h);
  process.exit(1);
}
