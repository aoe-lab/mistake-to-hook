// One analysis run: the masked records and the sources the user agreed to analyse.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { readAll } from './readers/index.mjs';
import { inHome, KEEP_DAYS, localDay, readJson, writeFile, writeJson } from './store.mjs';

const RUN_ID = /^[0-9]{8}-[0-9a-f]{6}$/;
const file = (run, name) => {
  if (!RUN_ID.test(run)) throw new Error(`invalid run id "${run}"`);
  return inHome('runs', run, name);
};

/** Runs, review material and the files an agent prepared in "work" can hold session text, so old ones are deleted. */
function dropOldRuns() {
  const old = (f) => fs.statSync(f).mtimeMs < Date.now() - KEEP_DAYS * 86400000;
  const names = (d) => (fs.existsSync(inHome(d)) ? fs.readdirSync(inHome(d)) : []);
  for (const id of names('drafts'))
    for (const f of ['replay.json', 'review-safety.txt', 'review-effect.txt']) {
      const p = inHome('drafts', id, f);
      if (fs.existsSync(p) && old(p)) fs.rmSync(p);
    }
  for (const name of names('work')) {
    const p = inHome('work', name);
    if (fs.statSync(p).isFile() && old(p)) fs.rmSync(p);
  }
  for (const name of names('runs'))
    if (RUN_ID.test(name) && old(inHome('runs', name))) fs.rmSync(inHome('runs', name), { recursive: true });
}

export async function createRun(options) {
  dropOldRuns();
  const clients = await readAll(options);
  const run = `${localDay(Date.now()).replaceAll('-', '')}-${crypto.randomBytes(3).toString('hex')}`;
  const ops = clients.flatMap((c) => c.ops).map((o, i) => ({ ref: `o${i + 1}`, ...o }));
  const messages = clients.flatMap((c) => c.messages);
  const status = clients.map(({ client, status: s, reason, stats }) => ({ client, status: s, reason, stats }));
  writeFile(file(run, 'records.json'), JSON.stringify({ days: options.days, status, ops, messages }));
  return { run, status, sources: overview({ ops, messages }) };
}

/** Counts by client and project. Contains no session text. `characters` is all text that later steps could read. */
export function overview({ ops, messages }) {
  const groups = new Map();
  const at = (r) => {
    const k = JSON.stringify([r.client, r.project]);
    if (!groups.has(k))
      groups.set(k, { client: r.client, project: r.project, sessions: new Set(), operations: 0, messages: 0, characters: 0 });
    const g = groups.get(k);
    g.sessions.add(r.session);
    return g;
  };
  for (const o of ops) {
    const g = at(o);
    g.operations++;
    g.characters += o.command.length + o.output.length + o.files.reduce((n, f) => n + f.text.length, 0);
  }
  for (const m of messages) {
    const g = at(m);
    g.messages++;
    g.characters += m.text.length;
  }
  return [...groups.values()].map((g) => ({ ...g, sessions: g.sessions.size })).sort((a, b) => b.characters - a.characters);
}

export function saveConsent(run, { excludeClients = [], excludeProjects = [] }) {
  const records = readJson(file(run, 'records.json'));
  const covers = membership(records);
  const gone = readJson(file(run, 'scope.json'), null)?.deleted;
  for (const p of excludeProjects)
    if (!gone?.excludeProjects.includes(p) && !records.ops.concat(records.messages).some((r) => covers(r, p)))
      throw new Error(`no record belongs to project "${p}"`);
  if (
    gone &&
    (gone.excludeClients.some((c) => !excludeClients.includes(c)) || gone.excludeProjects.some((p) => !excludeProjects.includes(p)))
  )
    throw new Error('what was left out before is already deleted from this run; scan again to include it');
  const scope = { excludeClients, excludeProjects, ...(gone ? { deleted: gone } : {}) };
  const all = overview(records);
  if (all.length && !overview(within(records, scope)).length)
    throw new Error(
      [
        'this leaves nothing to analyse; leaving out a folder also leaves out every project below it',
        ...leftOut(run, excludeProjects).map((x) => `"${x.folder}" covers ${x.projects} project(s)`),
      ].join('; '),
    );
  writeJson(file(run, 'scope.json'), scope);
  return overview(scoped(run));
}

/** What each folder removes, so that a parent folder chosen by mistake is noticed. Records of an unknown project go with it. */
export function leftOut(run, folders = []) {
  if (!folders.length) return [];
  const { ops, messages } = readJson(file(run, 'records.json'));
  const covers = membership({ ops });
  const count = (folder, hit) => {
    const found = overview({ ops: ops.filter(hit), messages: messages.filter(hit) });
    const sum = (key) => found.reduce((n, s) => n + s[key], 0);
    return { folder, projects: new Set(found.map((s) => s.project)).size, sessions: sum('sessions'), characters: sum('characters') };
  };
  const rows = folders.map((folder) => count(folder, (r) => covers(r, folder)));
  const unknown = count('(unknown project)', nowhere);
  return unknown.sessions ? [...rows, unknown] : rows;
}

/** One spelling for a path. Windows paths differ only in letter case and slashes. */
const spelling = (p) => {
  const s = /^(?:[A-Za-z]:|[\\/]{2})/.test(p) ? p.replace(/[\\/]+/g, '/').toLowerCase() : p;
  return s.replace(/\/+$/, '') || s;
};
function inProject(folder, root) {
  const [a, b] = [spelling(folder), spelling(root)];
  return a === b || (b !== '' && a.startsWith(b.endsWith('/') ? b : `${b}/`));
}
/** The only rule for "this record belongs to that folder": where its session started, or where the operation ran. */
const nowhere = (r) => !r.project && !r.cwd;
function membership({ ops }) {
  // A message without a folder belongs to every folder its session worked in.
  const worked = new Map();
  const key = (r) => `${r.client}:${r.session}`;
  for (const o of ops)
    if (o.cwd) {
      if (!worked.has(key(o))) worked.set(key(o), new Set());
      worked.get(key(o)).add(o.cwd);
    }
  return (r, folder) =>
    inProject(r.project, folder) || (r.cwd ? inProject(r.cwd, folder) : [...(worked.get(key(r)) ?? [])].some((d) => inProject(d, folder)));
}

/** The only way later steps read records: without the excluded sources, and only after consent. */
export function scoped(run) {
  const scope = readJson(file(run, 'scope.json'), null);
  if (!scope) throw new Error('the user has not agreed to analyse this run yet');
  return within(readJson(file(run, 'records.json')), scope);
}

/** Deletes what the user left out from the copy on this computer. Runs before the first text is read. */
export function deleteLeftOut(run) {
  const scope = readJson(file(run, 'scope.json'), null);
  if (!scope) return;
  const { excludeClients, excludeProjects, deleted } = scope;
  const count = (s) => (s ? s.excludeClients.length + s.excludeProjects.length : 0);
  if (count(scope) === count(deleted)) return; // consent only ever adds to what is deleted
  const kept = scoped(run);
  writeFile(file(run, 'records.json'), JSON.stringify(kept));
  writeJson(file(run, 'scope.json'), { ...scope, deleted: { excludeClients, excludeProjects } });
}

function within({ ops, messages, ...rest }, scope) {
  const covers = membership({ ops });
  const keep = (r) =>
    !scope.excludeClients.includes(r.client) &&
    !(scope.excludeProjects.length && (nowhere(r) || scope.excludeProjects.some((p) => covers(r, p))));
  return { ...rest, ops: ops.filter(keep), messages: messages.filter(keep) };
}

export function saveBatch(run, n, text) {
  const f = file(run, `batch-${n}.txt`);
  writeFile(f, text);
  return f;
}
