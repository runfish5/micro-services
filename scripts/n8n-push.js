#!/usr/bin/env node
/*
 * n8n-push.js — sends one registered workflow's repo JSON to its live copy: the one way the repo
 * reaches live. Dry by default: prints what the PUT would change.
 *
 * Usage:
 *   node scripts/n8n-push.js <id|file>            # dry run
 *   node scripts/n8n-push.js <id|file> --apply    # backs up live, PUTs, re-reads, rewrites the .local copy
 *
 * The body is the repo file with the registry row's declared live values laid in. A node paired
 * with live keeps live's id, webhookId and credentials; a node new to live binds the instance's one
 * credential of its type. A placeholder takes the value live holds at the same place, else the one it
 * holds for that placeholder elsewhere in the workflow, else `.claude/n8n-values.env` (TOKEN=value);
 * YOUR_ERROR_WORKFLOW_ID is the registry's error-handler. Live's staticData rides along, re-keyed to
 * the new node names. Refused: a live-edited copy, an unpublished draft, a body failing hygiene.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const P = require('./n8n-parity');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const target = args.find((a) => !a.startsWith('--'));

const unfilled = (v) => new RegExp(P.UNFILLED.source).test(v);
// A token in a code comment labels the value beside it; `://` is a URL, not a comment.
const inComment = (s, at) => /(^|[^:\\])\/\//.test(s.slice(s.lastIndexOf('\n', at) + 1, at));

// What each placeholder occurrence stood for, read from the one live line its repo line matches, so
// an edit elsewhere in a code string leaves it readable. An occurrence no single line gives stays undefined.
function capture(r, l) {
  if (!P.PLACEHOLDER.test(r) || typeof l !== 'string') return null;
  // A whole-value placeholder takes live's value, a stray space around it trimmed.
  if (P.WHOLE.test(r)) return l.trim() && !unfilled(l) ? [l.trim()] : null;
  const liveLines = P.refQuotes(l).split('\n');
  const got = [];
  for (const line of P.refQuotes(r).split('\n')) {
    // A placeholder in a comment labels the value beside it, so it matches as written.
    const slots = [...line.matchAll(P.PLACEHOLDERS)].map((m) => ({ m, value: !inComment(line, m.index) }));
    if (!slots.length) continue;
    let src = '^';
    let last = 0;
    for (const { m, value } of slots) {
      src += P.esc(line.slice(last, m.index)) + (value ? '([^\\s\'"`]+)' : P.esc(m[0]));
      last = m.index + m[0].length;
    }
    const re = new RegExp(src + P.esc(line.slice(last)) + '$');
    const hits = new Set(liveLines.map((x) => re.exec(x)).filter(Boolean).map((m) => JSON.stringify(m.slice(1))));
    const caught = hits.size === 1 ? JSON.parse([...hits][0]) : [];
    let i = 0;
    for (const { value } of slots) got.push(value ? caught[i++] : undefined);
  }
  return got.some((v) => v !== undefined) ? got : null;
}

// Visits repo and live side by side, calling fn(repoString, liveValue, at) on every repo string.
function walk(r, l, at, fn) {
  if (typeof r === 'string') return fn(r, l, at);
  if (Array.isArray(r)) {
    const keyed = r.every((x) => x && typeof x === 'object' && 'id' in x);
    r.forEach((x, i) => walk(x, Array.isArray(l) ? (keyed ? l.find((y) => y?.id === x.id) : l[i]) : undefined, `${at}.${i}`, fn));
  } else if (r && typeof r === 'object') {
    for (const [k, v] of Object.entries(r)) walk(v, l && typeof l === 'object' ? l[k] : undefined, `${at}.${k}`, fn);
  }
  return undefined;
}

function valuesFile() {
  const file = path.join(ROOT, '.claude', 'n8n-values.env');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/)
    .map((l) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(l.trim())).filter(Boolean).map((m) => [m[1], m[2]]));
}

function build(row, repo, live, creds, rows) {
  const want = P.declared(repo, row);
  const { renamed, map, onlyLive } = P.align(want, live);
  const liveByName = new Map(renamed.nodes.map((n) => [n.name, n]));
  const notes = [];
  // What each placeholder stood for: at its own place first, then anywhere in this workflow.
  const here = new Map();
  const anywhere = new Map();
  const learn = (r, l, at) => {
    const got = capture(r, l);
    if (!got) return;
    here.set(at, got);
    r.match(P.PLACEHOLDERS).forEach((t, i) => {
      if (got[i] !== undefined && !unfilled(got[i])) anywhere.set(t, (anywhere.get(t) || new Set()).add(got[i]));
    });
  };
  for (const rn of want.nodes) walk(rn.parameters, liveByName.get(rn.name)?.parameters, rn.name, learn);
  walk(want.settings, live.settings, 'settings', learn);
  const values = valuesFile();
  const handler = rows.find((r) => r.name === 'error-handler')?.id;
  const fill = (s, at) => {
    let k = 0;
    return s.replace(P.PLACEHOLDERS, (t, offset) => {
      const own = here.get(at)?.[k++];
      if (inComment(s, offset)) return t;
      const set = anywhere.get(t);
      const v = (own !== undefined && !unfilled(own) ? own : undefined) ?? (set?.size === 1 ? [...set][0] : undefined)
        ?? values[t] ?? (t === 'YOUR_ERROR_WORKFLOW_ID' ? handler : undefined);
      if (v === undefined) notes.push(`unfilled ${t} at ${at}${set?.size > 1 ? ' (live holds two values)' : ''}`);
      return v ?? t;
    });
  };
  const deep = (v, at) => {
    if (typeof v === 'string') return fill(v, at);
    if (Array.isArray(v)) return v.map((x, i) => deep(x, `${at}.${i}`));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, `${at}.${k}`)]));
    return v;
  };

  const nodes = want.nodes.map((rn) => {
    const ln = liveByName.get(rn.name);
    const n = { ...structuredClone(rn), parameters: deep(rn.parameters || {}, rn.name) };
    if (ln) {
      n.id = ln.id;
      if (ln.webhookId) n.webhookId = ln.webhookId;
      // A trigger whose path n8n set to its webhook id keeps it: the URL callers hold.
      if (n.parameters.path === undefined && ln.parameters?.path && ln.parameters.path === ln.webhookId) n.parameters.path = ln.parameters.path;
    }
    if (rn.credentials) {
      n.credentials = {};
      for (const type of Object.keys(rn.credentials)) {
        const held = ln?.credentials?.[type];
        const of = creds.filter((c) => c.type === type);
        if (held) n.credentials[type] = held;
        else {
          // One of its type binds; among several, the one the repo names (placeholder id, real name).
          const named = of.filter((c) => c.name === rn.credentials[type]?.name);
          const pick = of.length === 1 ? of : named;
          if (pick.length === 1) {
            n.credentials[type] = { id: pick[0].id, name: pick[0].name };
            notes.push(`binds ${type} "${pick[0].name}" on "${rn.name}"`);
          } else notes.push(`unfilled credential ${type} on "${rn.name}": the instance has ${of.length}, ${named.length} named "${rn.credentials[type]?.name}"`);
        }
      }
    } else if (ln?.credentials) {
      // A repo file that strips credentials keeps live's: a PUT without them cannot publish
      // and leaves a draft with none.
      n.credentials = ln.credentials;
    }
    return n;
  });
  const renames = Object.entries(map).filter(([, to]) => !to.endsWith(' (live only)'));
  if (renames.length) notes.push(`renames live ${renames.map(([a, b]) => `"${a}" → "${b}"`).join(', ')}`);
  if (onlyLive.length) notes.push(`drops live-only ${onlyLive.map((n) => `"${n.name}"`).join(', ')}`);
  const body = {
    name: want.name || live.name,
    nodes,
    connections: want.connections || {},
    settings: { ...live.settings, ...deep(want.settings || {}, 'settings') },
    staticData: renamed.staticData ?? null,
  };
  return { body, notes };
}

async function main() {
  if (!target) throw new Error('usage: node scripts/n8n-push.js <id|file> [--apply]');
  const rows = P.registry();
  const file = path.resolve(P.repoPath(target));
  const matches = rows.filter((r) => r.id === target || path.join(P.N8N, r.file) === file).filter((r) => r.id);
  if (matches.length !== 1) throw new Error(`${matches.length} registry rows with an id match "${target}": name the id`);
  const row = matches[0];
  if (row.copy) throw new Error(`${row.name} is a live-edited copy: the base file would overwrite its edits`);
  const get = P.api();
  const live = await get(`/workflows/${row.id}`);
  if (!live) throw new Error(`live id ${row.id} not found`);
  if (live.activeVersionId && live.versionId !== live.activeVersionId) throw new Error('unpublished draft on live: publish or discard it first');
  const repo = JSON.parse(fs.readFileSync(path.join(P.N8N, row.file), 'utf8'));
  const creds = await P.pages(get, 'credentials');
  const { body, notes } = build(row, repo, live, creds, rows);

  const label = `${row.name}  ${row.id}  push`;
  for (const n of notes) console.log(`      ${n}`);
  const refused = [...P.hygiene(row, { ...body, active: live.active }), ...notes.filter((n) => n.startsWith('unfilled credential')).map((what) => ({ cls: 'body', what }))];
  const changes = P.compare(body, live);
  P.print(label, changes);
  if (refused.length) {
    P.print(`${row.name}: REFUSED`, refused);
    process.exitCode = 1;
    return;
  }
  if (!apply) { console.log('dry run: add --apply to send it'); return; }
  const local = P.localCopy(path.join(P.N8N, row.file));
  const keepLocal = (wf) => {
    if (!fs.existsSync(local)) return;
    const { name, nodes, connections, settings } = wf;
    fs.writeFileSync(local, JSON.stringify({ name, nodes, connections, settings, pinData: {} }, null, 2) + '\n');
    console.log(`rewrote ${path.relative(ROOT, local)} from live`);
  };
  if (!changes.some((i) => !i.quiet)) { console.log('nothing to send'); keepLocal(live); return; }

  const backup = path.join(ROOT, '.claude', 'tmp', `backup-${row.id}-${live.versionId}.json`);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.writeFileSync(backup, JSON.stringify(live, null, 2));
  const { url, key } = P.access();
  const r = await fetch(`${url}/workflows/${row.id}`, { method: 'PUT', headers: { 'X-N8N-API-KEY': key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`PUT ${r.status}: ${(await r.text()).slice(0, 300)} (live unchanged; backup ${path.relative(ROOT, backup)})`);
  const after = await get(`/workflows/${row.id}`);
  console.log(`sent; backup ${path.relative(ROOT, backup)}; active ${after.active}; published ${!after.activeVersionId || after.versionId === after.activeVersionId}`);
  // What n8n changed on save is a SAVE_DEFAULTS candidate, never a reason to re-send.
  const saved = P.compare(body, after).filter((i) => !i.quiet);
  if (saved.length) P.print('n8n changed on save', saved);
  P.print(`${row.name}  after`, P.check(row, repo, after));
  keepLocal(after);
}

main().catch((e) => { console.error(e.message); process.exitCode = 2; });
