// Installs, lists, disables and removes checks. Every change is planned first and applied after the user agrees.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAN_ASK, CAN_NOTE, CLIENTS } from '../runtime/adapters.mjs';
import { loadRegistry, sha256 } from '../runtime/engine.mjs';
import { addEntry, configFile, entryFor, hasEntry, registeredNode, removeEntry } from './configs.mjs';
import { requireStage, setStage } from './review-state.mjs';
import { home, inHome, readJson, writeFile, writeJson } from './store.mjs';

const RUNTIME = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'runtime');
const runtimeFiles = () => fs.readdirSync(RUNTIME).filter((f) => /\.m?js$/.test(f));
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const digest = (text) => (text === null ? null : sha256(text));
const isLink = (file) => { try { return fs.lstatSync(file).isSymbolicLink(); } catch { return false; } };
const recordKey = (dir, client) => `${client}:${dir}`;
const records = () => readJson(inHome('installed.json'), {});

const AFTER = {
  claude: 'New sessions use the hook. Check it with /hooks.',
  codex: 'Open /hooks in Codex and trust the new entry. Until then the hook does not run.',
  antigravity: 'New sessions use the hook. This client was not tested with a real installation.',
  pi: 'Run /reload or start a new session.',
};
const PROJECT_TRUST = { claude: 'Claude Code must trust this folder.', codex: 'Codex must also trust this project.', antigravity: 'Antigravity must trust this folder.', pi: 'pi must trust this project.' };

/** The real location of a path whose last parts may not exist yet. */
function realLocation(file) {
  let base = file; const rest = [];
  while (!fs.existsSync(base)) {
    if (isLink(base)) throw new Error(`${base} is a link to something that does not exist`);
    rest.unshift(path.basename(base)); base = path.dirname(base);
  }
  return path.join(fs.realpathSync(base), ...rest);
}

function place(level, project) {
  if (level === 'user') return { level, project: null, dir: home() };
  if (level !== 'project') throw new Error('level must be "user" or "project"');
  if (!project || !fs.existsSync(project)) throw new Error('an existing project folder is required');
  const root = path.resolve(project);
  let git = root; while (!fs.existsSync(path.join(git, '.git')) && path.dirname(git) !== git) git = path.dirname(git);
  if (git !== root && fs.existsSync(path.join(git, '.git'))) throw new Error(`install at the repository root instead: ${git}`);
  if (fs.realpathSync(root) === path.dirname(realLocation(inHome()))) throw new Error('this folder is your home folder; use the user level');
  return { level, project: root, dir: path.join(root, '.mistake-to-hook') };
}

function inside(project, file) {
  const root = fs.realpathSync(project); const real = realLocation(file); const rel = path.relative(root, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${file} is really ${real}, which is outside the project; nothing was changed`);
  return real;
}

/** At project level, every file this project writes or deletes must really be inside the project. */
function contained(at, ids) {
  if (at.level === 'project') for (const f of ['registry.json', 'checks/x.js', 'runtime/hook.mjs', ...ids.map((i) => `checks/${i}.js`), ...runtimeFiles().map((r) => `runtime/${r}`)]) inside(at.project, path.join(at.dir, f));
}

function target(client, at) {
  const file = configFile(client, at.level, at.project);
  const real = at.level === 'project' ? inside(at.project, file) : realLocation(file);
  const before = read(real);
  return { client, file, real, before, digest: digest(before) };
}

function savePlan(plan) {
  const id = crypto.randomBytes(6).toString('hex');
  writeJson(inHome('plans', `${id}.json`), plan);
  return id;
}
function takePlan(id, kind) {
  if (!/^[0-9a-f]{12}$/.test(id ?? '')) throw new Error('invalid plan id');
  const file = inHome('plans', `${id}.json`); const plan = readJson(file);
  if (plan.kind !== kind) throw new Error(`plan ${id} is not for "${kind}"`);
  fs.rmSync(file);
  return plan;
}
const registryDigest = (dir) => digest(read(path.join(dir, 'registry.json')));
function same(t, plan) {
  const now = target(t.client, plan);
  if (now.real !== t.real || now.digest !== t.digest) throw new Error(`${t.file} changed after you saw the plan; make a new plan`);
  return now;
}
function unchanged(plan) {
  if (registryDigest(plan.dir) !== plan.registry) throw new Error('the installed checks changed after you saw the plan; make a new plan');
  for (const t of plan.targets) same(t, plan);
}

export function planInstall({ ids, clients, level, project }) {
  const at = place(level, project);
  if (!ids?.length || !clients?.length) throw new Error('choose at least one check and one client');
  for (const c of clients) if (!CLIENTS.includes(c)) throw new Error(`unknown client "${c}"`);
  contained(at, ids);
  const registry = loadRegistry(at.dir);
  const warnings = [];
  const checks = ids.map((id) => {
    const { source, meta, state } = requireStage(id, ['ready', 'installed'], 'install');
    const used = clients.filter((c) => meta.clients.includes(c));
    if (!used.length) throw new Error(`"${id}" was not written for ${clients.join(', ')}`);
    for (const c of clients) {
      if (!meta.clients.includes(c)) warnings.push(`"${meta.title}" was not written for ${c} and will not run there`);
      else if (meta.mode === 'ask' && !CAN_ASK[c]) warnings.push(`${c} cannot ask, so "${meta.title}" refuses the operation there`);
      else if (meta.mode === 'note' && !CAN_NOTE[c]) warnings.push(`${c} cannot show notes, so "${meta.title}" has no effect there`);
    }
    const old = registry.checks.find((c) => c.id === id);
    if (old && old.sha256 !== sha256(source)) {
      warnings.push(`this replaces the installed check "${old.title}"`);
      const lost = old.clients.filter((c) => !used.includes(c));
      if (lost.length) warnings.push(`"${old.title}" stops working in ${lost.join(', ')}; choose these clients too to keep it there`);
    }
    if (old?.enabled === false) warnings.push(`"${old.title}" is turned off and stays off until you enable it`);
    return { id, title: meta.title, mode: meta.mode, clients: used, hash: state.hash, source };
  });
  const targets = clients.filter((c) => checks.some((k) => k.clients.includes(c))).map((c) => {
    const t = target(c, at); const entry = entryFor(c, level, at.dir); const { text } = addEntry(c, t.before, entry, at.dir, t.file);
    return { client: c, file: t.file, real: t.real, digest: t.digest, entry, action: t.before === null ? 'create' : text === t.before ? 'keep' : 'modify' };
  });
  const files = [path.join(at.dir, 'registry.json'), ...ids.map((i) => path.join(at.dir, 'checks', `${i}.js`)), ...runtimeFiles().map((f) => path.join(at.dir, 'runtime', f))];
  if (level === 'user' && clients.includes('antigravity')) warnings.push('Antigravity shares user-level hooks between its CLI, IDE and desktop app, so the check applies to all three.');
  if (level === 'project') warnings.push('Once .mistake-to-hook/ is committed, everyone who trusts this project runs its code on their computer. The recorded SHA-256 does not mean they approved it. Review changes to that folder as executable code.');
  if (level === 'project' && clients.includes('codex')) warnings.push('On Windows, Codex finds this hook only when it is started in the project folder.');
  // Checks that came with the repository start running too, and this user has not seen them.
  const alsoActive = level === 'project' ? registry.checks.filter((c) => !ids.includes(c.id) && c.enabled !== false && c.clients.some((k) => clients.includes(k))).map((c) => ({ id: c.id, title: c.title, mode: c.mode, clients: c.clients, source: read(path.join(at.dir, 'checks', `${c.id}.js`)) })) : [];
  if (alsoActive.length) warnings.push(`the project already holds ${alsoActive.length} other check(s) that will run as well; see alsoActive`);
  const plan = savePlan({ kind: 'install', ...at, checks: checks.map(({ source, ...c }) => c), targets, registry: registryDigest(at.dir) });
  return { plan, level, folder: at.dir, checks, configs: targets.map(({ real, digest: d, ...t }) => ({ ...t, ...(real !== t.file ? { writesTo: real } : {}) })), files, ...(alsoActive.length ? { alsoActive } : {}), warnings };
}

function backup(t) {
  if (t.before === null) return null;
  const file = inHome('backups', `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(2).toString('hex')}`, t.client, path.basename(t.real));
  writeFile(file, t.before, 0o600); return file;
}
const modeFor = (plan, file) => (fs.existsSync(file) ? undefined : plan.level === 'project' ? 0o644 : 0o600);
const put = (plan, file, text) => { if (plan.level === 'project') fs.mkdirSync(path.dirname(file), { recursive: true }); writeFile(file, text, modeFor(plan, file)); };
const putRegistry = (plan, registry) => put(plan, path.join(plan.dir, 'registry.json'), `${JSON.stringify(registry, null, 2)}\n`);

export function applyInstall(planId) {
  const plan = takePlan(planId, 'install');
  unchanged(plan);
  const drafts = plan.checks.map((c) => { const d = requireStage(c.id, ['ready', 'installed'], 'install'); if (d.state.hash !== c.hash) throw new Error(`"${c.id}" changed after you saw the plan`); return { ...d, use: c.clients }; });
  contained(plan, plan.checks.map((c) => c.id));
  for (const f of runtimeFiles()) put(plan, path.join(plan.dir, 'runtime', f), fs.readFileSync(path.join(RUNTIME, f), 'utf8'));
  const results = plan.targets.map((t) => {
    try {
      const now = same(t, plan); const { text, created } = addEntry(t.client, now.before, t.entry, plan.dir, t.file);
      const saved = text === now.before ? null : backup(now);
      if (text !== now.before) {
        const all = records(); const key = recordKey(plan.dir, t.client);
        if (!all[key]) writeJson(inHome('installed.json'), { ...all, [key]: { created: [...(now.before === null ? ['file'] : []), ...created] } });
        try { put(plan, now.real, text); } catch (e) { writeJson(inHome('installed.json'), all); throw e; }
      }
      return { client: t.client, ok: true, file: t.file, backup: saved, next: [AFTER[t.client], ...(plan.level === 'project' ? [PROJECT_TRUST[t.client]] : [])].join(' ') };
    } catch (e) { return { client: t.client, ok: false, file: t.file, error: e.message }; }
  });
  const done = results.filter((r) => r.ok).map((r) => r.client);
  const registry = loadRegistry(plan.dir);
  for (const { source, meta, state, use } of drafts) {
    const at = registry.checks.findIndex((c) => c.id === meta.id); const old = registry.checks[at];
    const unchangedScript = old?.sha256 === sha256(source);
    const clients = CLIENTS.filter((c) => (use.includes(c) && done.includes(c)) || (old?.clients.includes(c) && (unchangedScript || use.includes(c))));
    if (!clients.length) continue;
    put(plan, path.join(plan.dir, 'checks', `${meta.id}.js`), source);
    const item = { id: meta.id, title: meta.title, mode: meta.mode, kind: meta.kind, words: meta.words, types: meta.types, clients, enabled: old?.enabled ?? true, sha256: sha256(source) };
    if (at < 0) registry.checks.push(item); else registry.checks[at] = item;
    setStage(meta.id, 'installed', state.hash);
  }
  if (registry.checks.length) putRegistry(plan, registry);
  else removeFiles(plan);
  return { results, installed: registry.checks.map((c) => ({ id: c.id, clients: c.clients })) };
}

export function planUninstall({ ids, level, project }) {
  const at = place(level, project); const { checks } = loadRegistry(at.dir);
  const chosen = ids?.length ? ids : checks.map((c) => c.id);
  for (const id of chosen) if (!checks.some((c) => c.id === id)) throw new Error(`"${id}" is not installed at this level`);
  contained(at, chosen);
  const left = checks.filter((c) => !chosen.includes(c.id)); const warnings = [];
  const targets = CLIENTS.filter((c) => !left.some((k) => k.clients.includes(c))).flatMap((c) => {
    const file = configFile(c, at.level, at.project); if (!fs.existsSync(file)) return [];
    const record = records()[recordKey(at.dir, c)]; let t; let r;
    try { t = target(c, at); r = removeEntry(c, t.before, at.dir, t.file, record?.created); } catch (e) {
      if (record || checks.some((k) => k.clients.includes(c))) throw e;
      warnings.push(`${c} was not checked: ${e.message}`); return [];
    }
    if (!r.found) return [];
    if (c === 'codex' && r.shifted) warnings.push('Codex hooks listed after this entry move up by one. Codex may ask you to trust them again in /hooks, and they do not run until then.');
    return [{ client: c, file: t.file, real: t.real, digest: t.digest, action: r.text === null ? 'delete' : 'modify' }];
  });
  const plan = savePlan({ kind: 'uninstall', ...at, ids: chosen, targets, registry: registryDigest(at.dir), warnings });
  return { plan, checks: chosen, configs: targets.map(({ real, digest: d, ...t }) => t), removesRuntime: left.length === 0, warnings };
}

export function applyUninstall(planId) {
  const plan = takePlan(planId, 'uninstall');
  contained(plan, plan.ids);
  unchanged(plan);
  const results = plan.targets.map((t) => {
    try {
      const now = same(t, plan); const all = records(); const key = recordKey(plan.dir, t.client);
      const r = removeEntry(t.client, now.before, plan.dir, t.file, all[key]?.created); const saved = backup(now);
      if (r.text === null) fs.rmSync(now.real); else writeFile(now.real, r.text);
      delete all[key]; writeJson(inHome('installed.json'), all);
      return { client: t.client, ok: true, file: t.file, backup: saved };
    } catch (e) { return { client: t.client, ok: false, file: t.file, error: e.message }; }
  });
  const failed = results.filter((r) => !r.ok).map((r) => r.client);
  const registry = loadRegistry(plan.dir);
  // Where an entry could not be removed, the check stays installed, so the same uninstall can be repeated.
  registry.checks = registry.checks.flatMap((c) => { if (!plan.ids.includes(c.id)) return [c]; const clients = c.clients.filter((k) => failed.includes(k)); return clients.length ? [{ ...c, clients }] : []; });
  for (const id of plan.ids) if (!registry.checks.some((c) => c.id === id)) fs.rmSync(path.join(plan.dir, 'checks', `${id}.js`), { force: true });
  if (registry.checks.length || failed.length) putRegistry(plan, registry);
  else removeFiles(plan);
  return { results, warnings: plan.warnings };
}

/** Deletes only the files this project writes. */
function removeFiles(plan) {
  for (const f of runtimeFiles()) fs.rmSync(path.join(plan.dir, 'runtime', f), { force: true });
  fs.rmSync(path.join(plan.dir, 'registry.json'), { force: true });
  for (const d of ['runtime', 'checks', ...(plan.level === 'project' ? ['.'] : [])]) { const p = path.join(plan.dir, d); if (fs.existsSync(p) && !fs.readdirSync(p).length) fs.rmdirSync(p); }
}

export function setEnabled({ id, enabled, level, project }) {
  const at = place(level, project); const registry = loadRegistry(at.dir); const c = registry.checks.find((k) => k.id === id);
  if (!c) throw new Error(`"${id}" is not installed at this level`);
  if (at.level === 'project') inside(at.project, path.join(at.dir, 'registry.json'));
  c.enabled = enabled; putRegistry(at, registry);
  return { id, enabled };
}

/** Installed checks at one level, with everything that would stop them from working. */
export function list({ level, project }) {
  const at = place(level, project); const { checks } = loadRegistry(at.dir); const problems = [];
  const clients = CLIENTS.filter((c) => checks.some((k) => k.clients.includes(c)));
  for (const f of checks.length ? runtimeFiles() : []) {
    const text = read(path.join(at.dir, 'runtime', f));
    if (text === null) problems.push(`runtime file ${f} is missing`); else if (text !== fs.readFileSync(path.join(RUNTIME, f), 'utf8')) problems.push(`runtime file ${f} differs from this version of the skill`);
  }
  for (const c of CLIENTS) {
    const file = configFile(c, at.level, at.project);
    if (!clients.includes(c)) { try { if (hasEntry(c, read(file), at.dir, file)) problems.push(`${c}: ${file} still holds an entry although no check is installed; uninstall again to remove it`); } catch { /* not ours to report */ } continue; }
    try {
      const text = read(file);
      if (text === null || !hasEntry(c, text, at.dir, file)) { problems.push(`${c}: its entry is missing from ${file}`); continue; }
      const command = registeredNode(c, text);
      if (command && path.isAbsolute(command) && !fs.existsSync(command)) problems.push(`${c}: Node.js is no longer at ${command}; install again to repair it`);
    } catch (e) { problems.push(`${c}: ${e.message}`); }
  }
  return { level, folder: at.dir, checks: checks.map((c) => { const s = read(path.join(at.dir, 'checks', `${c.id}.js`)); return { id: c.id, title: c.title, mode: c.mode, clients: c.clients, status: s === null ? 'script missing' : sha256(s) !== c.sha256 ? 'changed after approval, needs a new review' : c.enabled ? 'on' : 'off' }; }), problems };
}
