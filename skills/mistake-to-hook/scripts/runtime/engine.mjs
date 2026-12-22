// Runs checks. A check is a script that defines: function check(op, tools) { return null or "reason" }
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { toCheckInput } from './operation.mjs';
import { parseShell } from './shell-words.mjs';

export const CHECK_LIMIT_MS = 500;
export const TOTAL_LIMIT_MS = 4000; // client timeout is 10 s; the rest is for start-up and output
const STRICTNESS = ['note', 'ask', 'deny'];
const MAX_ENTRIES = 20000;

export const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

export const segmentToRegExp = (s) => new RegExp(`^${s.replace(/\[[^\]]*\]|[*?]|[^*?[]+|\[/g, (m) => {
  if (m === '*') return '.*';
  if (m === '?') return '.';
  if (m.length > 2 && m[0] === '[') return `[${m.slice(1, -1).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
  return m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
})}$`, 's');

/** Lists files matching a pattern, or null when the pattern is not supported or too large to list. */
export function globFiles(pattern, cwd) {
  if (/\*\*|[{}()~^#|]/.test(pattern.replace(/^~(?=\/|$)/, ''))) return null;
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
  const full = path.resolve(cwd || '.', pattern.replace(/^~(?=\/|$)/, home));
  const root = path.parse(full).root;
  let found = [root];
  let seen = 0;
  for (const part of full.slice(root.length).split(/[\\/]/).filter(Boolean)) {
    const next = [];
    const magic = /[*?[]/.test(part);
    const re = magic ? segmentToRegExp(part) : null;
    for (const dir of found) {
      if (!magic) { const p = path.join(dir, part); if (fs.existsSync(p)) next.push(p); continue; }
      let names;
      try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; return null; }
      seen += names.length;
      if (seen > MAX_ENTRIES) return null;
      for (const n of names) if ((part[0] === '.' || n[0] !== '.') && re.test(n)) next.push(path.join(dir, n));
    }
    found = next;
  }
  return found;
}

const expandHome = (p) => p.replace(/^~(?=[\\/]|$)/, process.env.HOME ?? process.env.USERPROFILE ?? '~');
export const diskFiles = {
  exists: (p, cwd) => fs.existsSync(path.resolve(cwd || '.', expandHome(p))),
  glob: (p, cwd) => globFiles(p, cwd),
};

const SETUP = `(function (host) { 'use strict';
  const call = (name, arg, folder) => { if (folder === null) return null; const r = JSON.parse(host(name, JSON.stringify([String(arg), String(folder ?? '')]))); if (r.unknown) throw new Error('unknown file state'); return r.value; };
  return Object.freeze({ exists: (p, folder) => call('exists', p, folder), glob: (p, folder) => call('glob', p, folder), shell: (c) => call('shell', c) });
})`;

/**
 * Runs one check. `files` answers file questions; returning undefined means "not known",
 * which stops the judgement (used when replaying history).
 */
export function runCheck(source, op, { files = diskFiles, limitMs = CHECK_LIMIT_MS } = {}) {
  const input = toCheckInput(op);
  let unknown = false;
  // The host function only takes and returns strings, and never throws, so no host object reaches the check.
  const host = (name, arg) => {
    try {
      const [a, folder] = JSON.parse(arg);
      const full = folder && !/^(?:~|[\\/]|[A-Za-z]:[\\/])/.test(a) ? `${folder}/${a}` : a;
      const value = name === 'shell' ? parseShell(a) : files[name](full, input.cwd, a);
      if (value === undefined) { unknown = true; return '{"unknown":true}'; }
      return JSON.stringify({ value });
    } catch { return '{"value":null}'; }
  };
  try {
    const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
    const install = vm.runInContext(`(function (setup) { 'use strict'; return (host) => { globalThis.__tools = setup(host); }; })(${SETUP})`, context);
    install(host);
    const code = `(function () { 'use strict'; const tools = globalThis.__tools; delete globalThis.__tools;\n${source}\n;return JSON.stringify({ r: check(JSON.parse(${JSON.stringify(JSON.stringify(input))}), tools) ?? null }); })()`;
    const text = new vm.Script(code, { filename: 'check.js' }).runInContext(context, { timeout: Math.max(1, Math.floor(limitMs)) });
    if (unknown) return { status: 'unknown' };
    const { r } = JSON.parse(String(text));
    if (r === null || r === false) return { status: 'pass' };
    const reason = typeof r === 'string' ? r : r?.reason;
    if (typeof reason !== 'string' || !reason.trim()) return { status: 'error', error: 'returned something other than null or a reason' };
    return { status: 'hit', reason: reason.slice(0, 2000) };
  } catch (e) {
    if (unknown) return { status: 'unknown' };
    const timeout = e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    let message = 'failed';
    try { message = String(e?.message ?? 'failed').slice(0, 200); } catch { /* hostile getter */ }
    return { status: 'error', error: timeout ? 'timed out' : message };
  }
}

export function loadRegistry(dir) {
  const file = path.join(dir, 'registry.json');
  if (!fs.existsSync(file)) return { version: 1, checks: [] };
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data?.version !== 1 || !Array.isArray(data.checks)) throw new Error('registry.json has an unknown format');
  return data;
}

/** Runs every installed check for this operation and combines the results. */
export function runChecks(dir, op, { totalMs = TOTAL_LIMIT_MS, now = () => performance.now() } = {}) {
  const deadline = now() + totalMs;
  const hits = [];
  const problems = [];
  for (const c of loadRegistry(dir).checks) {
    if (c.enabled === false || !c.clients.includes(op.client) || !c.types.includes(op.type)) continue;
    const left = deadline - now();
    if (left < 20) { problems.push(`"${c.title}" did not run: out of time`); continue; }
    let source;
    try { source = fs.readFileSync(path.join(dir, 'checks', `${c.id}.js`), 'utf8'); } catch { problems.push(`"${c.title}" did not run: its script is missing`); continue; }
    if (sha256(source) !== c.sha256) { problems.push(`"${c.title}" did not run: its script changed after you approved it and needs a new review`); continue; }
    const r = runCheck(source, op, { limitMs: Math.min(left, CHECK_LIMIT_MS) });
    if (r.status === 'hit') hits.push({ id: c.id, title: c.title, mode: c.mode, kind: c.kind, words: c.words ?? [], reason: r.reason });
    if (r.status === 'error') problems.push(`"${c.title}" did not run: ${r.error}`);
  }
  const mode = hits.reduce((m, h) => (STRICTNESS.indexOf(h.mode) > STRICTNESS.indexOf(m) ? h.mode : m), null);
  return { mode, hits, problems };
}
