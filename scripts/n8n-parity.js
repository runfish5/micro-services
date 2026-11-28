#!/usr/bin/env node
/*
 * n8n-parity.js — compares each registered workflow's repo JSON with its live copy. GET only.
 * Run it before and after a live PUT. The pairs come from projects/n8n/general-registry.md.
 *
 * Usage:
 *   node scripts/n8n-parity.js                        # every registry row
 *   node scripts/n8n-parity.js <id|file> ...          # those rows only
 *   node scripts/n8n-parity.js <file> --live <json>   # offline, against a saved live copy
 *   -v                                                # every line, the quiet ones too
 * Exit 1 when a pair drifts. API access: N8N_API_URL and N8N_API_KEY, or .claude/n8n-api.env.
 *
 * Equal: a repo placeholder (YOUR_*, CREDENTIAL_ID_*) and any one live token; an empty value and a
 * missing one. Ignored: node ids (they only pair nodes), positions, webhook ids, pinData, versions.
 * Quiet: cached display values, and an old node name left in plain text after the renames.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { renameNodes, eachString } = require('./n8n-template');

const ROOT = path.join(__dirname, '..');
const N8N = path.join(ROOT, 'projects', 'n8n');
// A template token must never reach live; an example.com address is a placeholder only in the repo.
const UNFILLED = /\b(?:YOUR|CREDENTIAL_ID)_[A-Z0-9_]*[A-Z0-9]\b/g;
const PLACEHOLDER = new RegExp(`${UNFILLED.source}|[\\w.+-]+@example\\.(?:com|org)\\b`);
const PLACEHOLDERS = new RegExp(PLACEHOLDER.source, 'g');
const QUIET_KEYS = new Set(['cachedResultName', 'cachedResultUrl']);
const NODE_IGNORED = new Set(['id', 'position', 'webhookId', 'credentials']);
const STICKY = 'n8n-nodes-base.stickyNote';
const TELEGRAM = 'n8n-nodes-base.telegramTrigger';
const CHAT = '@n8n/n8n-nodes-langchain.chatTrigger';
const DOORS = new Set(['n8n-nodes-base.webhook', 'n8n-nodes-base.formTrigger']);
const CAP = 6;

const args = process.argv.slice(2);
const verbose = args.includes('-v');
const liveFile = args.includes('--live') ? args[args.indexOf('--live') + 1] : null;
const targets = args.filter((a, i) => a !== '-v' && a !== '--live' && args[i - 1] !== '--live');

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isEmpty = (v) => v === undefined || v === null || v === ''
  || (typeof v === 'object' && Object.keys(v).length === 0);
const short = (v) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s === undefined) return '(none)';
  return (s.length > 90 ? s.slice(0, 87) + '…' : s).replace(/\r?\n/g, '⏎');
};
// A placeholder stands for one live token: no whitespace or quote, so an insertion beside it still shows.
// $("Name") and $('Name') are one reference.
const refQuotes = (s) => s.replace(/\$\(\s*"([^"'\\]*)"\s*\)/g, "$('$1')");
const same = (r, l) => r === l || refQuotes(r) === refQuotes(l)
  || (PLACEHOLDER.test(r) && new RegExp('^' + refQuotes(r).split(PLACEHOLDERS).map(esc).join('[^\\s\'"`]+') + '$').test(refQuotes(l)));
// A string that differs only where the live copy still names a node by its old name, line by line.
const onlyOldNames = (r, l, unrename) => {
  const R = r.split('\n');
  const L = l.split('\n');
  return R.length === L.length && R.every((x, i) => same(x, L[i]) || same(x, unrename(L[i])));
};

function describe(r, l) {
  const R = r.split('\n');
  const L = l.split('\n');
  if (R.length < 3 && L.length < 3) return `repo «${short(r)}» | live «${short(l)}»`;
  let i = 0;
  while (i < R.length && i < L.length && same(R[i], L[i])) i++;
  let j = 0;
  while (j < R.length - i && j < L.length - i && same(R[R.length - 1 - j], L[L.length - 1 - j])) j++;
  return `lines ${i + 1}-${R.length - j} (repo) / ${i + 1}-${L.length - j} (live) differ, first: repo «${short(R[i] ?? '')}» | live «${short(L[i] ?? '')}»`;
}

// Walks repo and live side by side; each difference is { at, quiet, what }.
function diff(r, l, at, out, unrename) {
  if (isEmpty(r) && isEmpty(l)) return;
  const quietKey = QUIET_KEYS.has(at.split('.').pop());
  if (typeof r === 'string' && typeof l === 'string') {
    if (same(r, l)) return;
    // An empty repo value is a setting left for the user to fill in.
    const filledIn = r === '' && !l.includes('\n');
    out.push({ at, quiet: quietKey || filledIn || onlyOldNames(r, l, unrename), what: describe(r, l) });
    return;
  }
  if (Array.isArray(r) && Array.isArray(l) && [...r, ...l].every((x) => x && typeof x === 'object' && 'id' in x)) {
    // Assignments, conditions, schema rows: paired by id, the rest by position; the id itself is noise.
    const lById = new Map(l.map((x) => [x.id, x]));
    const rest = l.filter((x) => !r.some((y) => y.id === x.id));
    let k = 0;
    r.forEach((x, i) => {
      const y = lById.get(x.id) ?? rest[k++];
      const { id: _a, ...xs } = x;
      const { id: _b, ...ys } = y || {};
      diff(xs, y ? ys : undefined, `${at}.${i}`, out, unrename);
    });
    for (const y of rest.slice(k)) diff(undefined, y, `${at}.+`, out, unrename);
    return;
  }
  if (r && l && typeof r === 'object' && typeof l === 'object' && Array.isArray(r) === Array.isArray(l)) {
    for (const k of new Set([...Object.keys(r), ...Object.keys(l)])) diff(r[k], l[k], at ? `${at}.${k}` : k, out, unrename);
    return;
  }
  if (r !== undefined && l !== undefined && String(r) === String(l)) return;
  if (typeof r === 'string' && PLACEHOLDER.test(r) && l !== undefined && typeof l !== 'object') return;
  // n8n leaves a default out, so a short token, flag or number on one side only is most likely one.
  const lone = r === undefined ? l : l === undefined ? r : null;
  const defaultLike = lone !== null && (typeof lone === 'boolean' || typeof lone === 'number' || /^[A-Za-z][\w-]{0,24}$/.test(lone));
  out.push({ at, quiet: quietKey || defaultLike, what: `repo ${short(r)} | live ${short(l)}` });
}

function edges(wf) {
  const out = new Set();
  for (const [from, outputs] of Object.entries(wf.connections || {})) {
    for (const [type, branches] of Object.entries(outputs)) {
      (branches || []).forEach((branch, i) => (branch || []).forEach((c) => out.add(`${from} [${type} ${i}] -> ${c.node} [${c.type} ${c.index}]`)));
    }
  }
  return out;
}

// Pairs nodes by id, then by name, and renames the live copy's nodes to the repo's names.
function align(repo, live) {
  const byId = new Map(live.nodes.map((n) => [n.id, n]));
  const byName = new Map(live.nodes.map((n) => [n.name, n]));
  const used = new Set();
  const map = {};
  const onlyRepo = [];
  for (const rn of repo.nodes) {
    const fits = (n) => n && !used.has(n) && n.type === rn.type;
    let ln = byId.get(rn.id);
    if (!fits(ln)) ln = byName.get(rn.name);
    if (!ln || used.has(ln)) { onlyRepo.push(rn); continue; }
    used.add(ln);
    if (ln.name !== rn.name) map[ln.name] = rn.name;
  }
  const onlyLive = live.nodes.filter((n) => !used.has(n));
  for (const n of onlyLive) if (Object.values(map).includes(n.name)) map[n.name] = `${n.name} (live only)`;
  const renamed = renameNodes(structuredClone(live), map);
  const back = Object.entries(map).filter(([, to]) => !to.endsWith(' (live only)')).sort((a, b) => b[0].length - a[0].length)
    .map(([from, to]) => [new RegExp(`(?<![\\w-])${esc(from)}(?![\\w-])`, 'g'), to]);
  const unrename = (s) => back.reduce((t, [from, to]) => t.replace(from, to), s);
  return { renamed, map, onlyRepo, onlyLive, unrename };
}

function compare(repo, live) {
  const { renamed, map, onlyRepo, onlyLive, unrename } = align(repo, live);
  const out = [];
  const add = (cls, what, quiet = false) => out.push({ cls, what, quiet });
  const liveByName = new Map(renamed.nodes.map((n) => [n.name, n]));
  const renames = Object.entries(map).filter(([, to]) => !to.endsWith(' (live only)'));
  if (renames.length) add('renamed', renames.map(([from, to]) => `"${from}" = repo "${to}"`).join(', '));
  for (const n of onlyRepo) add('only in repo', `${n.name} (${n.type.split('.').pop()})`);
  for (const n of onlyLive) add('only live', `${n.name} (${n.type.split('.').pop()})`);
  for (const rn of repo.nodes) {
    const ln = liveByName.get(rn.name);
    if (!ln || onlyRepo.includes(rn)) continue;
    const strip = (n) => Object.fromEntries(Object.entries(n).filter(([k]) => !NODE_IGNORED.has(k)));
    const found = [];
    diff(strip(rn), strip(ln), '', found, unrename);
    const loud = found.filter((d) => !d.quiet);
    if (rn.type === STICKY && loud.length) add('sticky', `${rn.name}: ${loud.map((d) => d.at.replace('parameters.', '')).join(', ')}`);
    else for (const d of found) add(`node "${rn.name}"`, `${d.at}: ${d.what}`, d.quiet);
    const rc = Object.keys(rn.credentials || {});
    const lc = ln.credentials || {};
    for (const t of rc) if (!lc[t]) add(`node "${rn.name}"`, `no ${t} credential on live`);
  }
  const re = edges(repo);
  const le = edges(renamed);
  for (const e of re) if (!le.has(e)) add('connection only in repo', e);
  for (const e of le) if (!re.has(e)) add('connection only live', e);
  const found = [];
  const { errorWorkflow: _r, ...rs } = repo.settings || {};
  const { errorWorkflow: _l, ...ls } = live.settings || {};
  diff(rs, ls, 'settings', found, unrename);
  for (const d of found) add('settings', `${d.at}: ${d.what}`, d.quiet);
  return out;
}

// What a live copy must never be, whatever the repo says. The error handler itself stays unbound.
function hygiene(row, live) {
  const out = [];
  const add = (what) => out.push({ cls: 'live', what, quiet: false });
  const isHandler = live.nodes.some((n) => n.type === 'n8n-nodes-base.errorTrigger');
  if (live.activeVersionId && live.versionId !== live.activeVersionId) add('unpublished draft: the editor holds changes that are not live');
  if (!live.settings?.errorWorkflow && !isHandler) add('no errorWorkflow');
  if (row.active && !live.active) add('inactive, the registry says it must be active');
  for (const n of live.nodes) {
    if (n.type === STICKY || n.disabled) continue;
    // A token in a code comment labels the value beside it; `://` is a URL, not a comment.
    const code = (s) => s.replace(/(^|[^:\\])\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '$1');
    const hits = new Set(JSON.stringify([eachString(n.parameters, code), n.credentials]).match(UNFILLED) || []);
    if (hits.size) add(`node "${n.name}" holds placeholder ${[...hits].join(', ')}`);
    // Only the owner reaches a workflow: a bot's name or a URL is no secret.
    const p = n.parameters || {};
    if (n.type === TELEGRAM && (!(p.additionalFields?.userIds || p.additionalFields?.chatIds) || n.typeVersion < 1.4)) {
      add(`node "${n.name}" admits any Telegram user: set Restrict to User IDs, typeVersion 1.4+`);
    }
    const open = (p.authentication ?? 'none') === 'none' && (DOORS.has(n.type) || (n.type === CHAT && p.public));
    if (open && !row.public?.includes(n.name)) add(`node "${n.name}" is open to anyone with its URL`);
  }
  return out;
}

function registry() {
  const rows = new Map();
  for (const line of fs.readFileSync(path.join(N8N, 'general-registry.md'), 'utf8').split('\n')) {
    const m = /^\|\s*(?:`([\w-]+)`|-)\s*\|\s*([^|]+?)\s*\|\s*`([^`]+)`(.*)$/.exec(line);
    if (!m) continue;
    const [, id = null, name, file, rest] = m;
    const key = `${id}|${file}`;
    const active = /\*\*active\*\*|must stay active/i.test(rest);
    // A copy edited live from a base file (an eval-harness per prompt) is known, never compared.
    const copy = /not compared/i.test(rest);
    // An entry point that is public by design (a site beacon, a public sign-up form): public: `Node`, `Node`.
    const pub = /public:\s*((?:`[^`]+`[\s,]*)+)/i.exec(rest);
    const open = pub ? [...pub[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]) : [];
    if (rows.has(key)) rows.get(key).active ||= active;
    else rows.set(key, { id, name, file, active, copy, public: open });
  }
  return [...rows.values()];
}

function api() {
  let url = process.env.N8N_API_URL;
  let key = process.env.N8N_API_KEY;
  const envFile = path.join(ROOT, '.claude', 'n8n-api.env');
  if ((!url || !key) && fs.existsSync(envFile)) {
    for (const l of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^(N8N_API_URL|N8N_API_KEY)=["']?([^"'\r\n]*)/.exec(l);
      if (m?.[1] === 'N8N_API_URL') url ||= m[2];
      if (m?.[1] === 'N8N_API_KEY') key ||= m[2];
    }
  }
  if (!url || !key) throw new Error('no API access: set N8N_API_URL and N8N_API_KEY, or fill .claude/n8n-api.env');
  const base = url.replace(/\/$/, '') + '/api/v1';
  return async (p) => {
    const r = await fetch(base + p, { headers: { 'X-N8N-API-KEY': key } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`GET ${p}: ${r.status}`);
    return r.json();
  };
}

function print(label, items) {
  const loud = items.filter((i) => !i.quiet);
  const quiet = items.length - loud.length;
  console.log(`${loud.length ? 'DRIFT' : 'OK   '} ${label}${quiet ? `  (${quiet} quiet)` : ''}`);
  const shown = verbose ? items : loud;
  const byCls = new Map();
  for (const i of shown) byCls.set(i.cls, [...(byCls.get(i.cls) || []), i]);
  for (const [cls, list] of byCls) {
    for (const i of verbose ? list : list.slice(0, CAP)) console.log(`      ${cls}: ${i.quiet ? '(quiet) ' : ''}${i.what}`);
    if (!verbose && list.length > CAP) console.log(`      ${cls}: … ${list.length - CAP} more (-v)`);
  }
  return loud.length > 0;
}

const repoPath = (t) => (fs.existsSync(path.resolve(t)) ? path.resolve(t) : path.join(N8N, t));
const localCopy = (file) => file.replace(/(\.n8n)?\.json$/, '.local.n8n.json');

async function main() {
  if (liveFile) {
    const file = repoPath(targets[0] || '');
    const repo = JSON.parse(fs.readFileSync(file, 'utf8'));
    const live = JSON.parse(fs.readFileSync(liveFile, 'utf8'));
    process.exitCode = print(`${path.relative(N8N, file)} vs ${liveFile}`, [...hygiene({}, live), ...compare(repo, live)]) ? 1 : 0;
    return;
  }
  const get = api();
  const list = [];
  for (let cursor = ''; ;) {
    const page = await get(`/workflows?limit=250${cursor ? `&cursor=${cursor}` : ''}`);
    list.push(...page.data);
    if (!(cursor = page.nextCursor)) break;
  }
  const rows = registry().filter((r) => !targets.length
    || targets.some((t) => t === r.id || path.resolve(repoPath(t)) === path.join(N8N, r.file)));
  let drift = false;
  let ok = 0;
  let undeployed = 0;
  const copies = rows.filter((r) => r.copy).length;
  const bots = new Map();
  for (const row of rows.filter((r) => !r.copy)) {
    const file = path.join(N8N, row.file);
    const label = `${row.name}  ${row.id || '-'}  ${row.file}`;
    if (!fs.existsSync(file)) { drift = print(label, [{ cls: 'registry', what: 'file not found' }]) || drift; continue; }
    const repo = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!row.id) {
      const cands = list.filter((w) => w.name === repo.name || w.name === row.name).map((w) => `${w.id} "${w.name}" active ${w.active}`);
      if (cands.length) drift = print(label, [{ cls: 'registry', what: `marked not deployed, but live has ${cands.join('; ')}` }]) || drift;
      else undeployed++;
      continue;
    }
    const live = await get(`/workflows/${row.id}`);
    if (!live) { drift = print(label, [{ cls: 'registry', what: 'live id not found' }]) || drift; continue; }
    for (const n of live.nodes.filter((x) => x.type === TELEGRAM && !x.disabled && live.active)) {
      const bot = Object.values(n.credentials || {})[0];
      if (bot) bots.set(bot.id, { name: bot.name, in: [...(bots.get(bot.id)?.in || []), live.name] });
    }
    const items = [...hygiene(row, live), ...compare(repo, live)];
    if (repo.name && repo.name !== live.name) items.push({ cls: 'name', what: `repo "${repo.name}" | live "${live.name}"`, quiet: false });
    const local = localCopy(file);
    if (fs.existsSync(local)) {
      const n = compare(JSON.parse(fs.readFileSync(local, 'utf8')), live).filter((i) => !i.quiet).length;
      if (n) items.push({ cls: 'local copy', what: `${path.relative(N8N, local)} differs from live in ${n} place(s)`, quiet: false });
    }
    const drifted = print(label, items);
    drift = drifted || drift;
    if (!drifted) ok++;
  }
  if (!targets.length) {
    const known = new Set(rows.map((r) => r.id));
    const strays = list.filter((w) => w.active && !known.has(w.id));
    for (const w of strays) console.log(`STRAY ${w.name}  ${w.id}  active on live, no registry row`);
    // Telegram delivers a bot's updates to one webhook: a second trigger on the bot steals or loses them.
    const shared = [...bots.values()].filter((b) => b.in.length > 1);
    for (const b of shared) console.log(`BOT   ${b.name}: Telegram Triggers in ${b.in.join(', ')}; only one receives`);
    drift = drift || strays.length > 0 || shared.length > 0;
  }
  console.log(`${ok} in sync, ${rows.length - copies - ok - undeployed} drifted, ${undeployed} not deployed, ${copies} live-edited copies not compared`);
  process.exitCode = drift ? 1 : 0;
}

main().catch((e) => { console.error(e.message); process.exitCode = 2; });
