// Installs, lists, disables and removes checks. Every change is planned first and applied after the user agrees.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAN_ASK, CAN_NOTE, CLIENTS } from '../runtime/adapters.mjs';
import { loadRegistry, SCRIPT_FILE, sha256 } from '../runtime/engine.mjs';
import { addEntry, configFile, entryFor, hasEntry, nodePath, pinned, registeredNode, removeEntry } from './configs.mjs';
import { requireStage, setStage } from './review-state.mjs';
import { home, inHome, readJson, writeFile, writeJson } from './store.mjs';

const RUNTIME = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'runtime');
const runtimeFiles = () => fs.readdirSync(RUNTIME).filter((f) => /\.m?js$/.test(f));
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const digest = (text) => (text === null ? null : sha256(text));
const isLink = (file) => {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};
const recordKey = (dir, client) => `${client}:${dir}`;
const records = () => readJson(inHome('installed.json'), {});

const AFTER = {
  claude: 'New sessions use the hook. Check it with /hooks.',
  codex: 'Open /hooks in Codex and trust the new entry. Until then the hook does not run.',
  antigravity: 'New sessions use the hook.',
  pi: 'Run /reload or start a new session.',
};
const PROJECT_TRUST = {
  claude: 'Claude Code must trust this folder.',
  codex: 'Codex must also trust this project.',
  antigravity: 'Antigravity must trust this folder.',
  pi: 'pi must trust this project.',
};

/** The real location of a path whose last parts may not exist yet. */
function realLocation(file) {
  let base = file;
  const rest = [];
  while (!fs.existsSync(base)) {
    if (isLink(base)) throw new Error(`${base} is a link to something that does not exist`);
    const up = path.dirname(base);
    if (up === base) throw new Error(`${file} is on a drive or share that is not available`);
    rest.unshift(path.basename(base));
    base = up;
  }
  return path.join(fs.realpathSync(base), ...rest);
}

function place(level, project) {
  if (level === 'user') return { level, project: null, dir: home() };
  if (level !== 'project') throw new Error('level must be "user" or "project"');
  if (!project || !fs.existsSync(project)) throw new Error('an existing project folder is required');
  const root = path.resolve(project);
  let git = root;
  while (!fs.existsSync(path.join(git, '.git')) && path.dirname(git) !== git) git = path.dirname(git);
  if (git !== root && fs.existsSync(path.join(git, '.git'))) throw new Error(`install at the repository root instead: ${git}`);
  if (fs.realpathSync(root) === realLocation(os.homedir()) || realLocation(path.join(root, '.mistake-to-hook')) === realLocation(inHome()))
    throw new Error('this folder is your home folder; use the user level');
  return { level, project: root, dir: path.join(root, '.mistake-to-hook') };
}

function inside(project, file) {
  const root = fs.realpathSync(project);
  const real = realLocation(file);
  const rel = path.relative(root, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel))
    throw new Error(`${file} is really ${real}, which is outside the project; nothing was changed`);
  return real;
}

// Git may change line endings on checkout, and then no script matches its recorded SHA-256.
const ATTRIBUTES = '* -text\n';

/** At project level, every file this project reads, writes or deletes must really be inside the project. */
function contained(at, scripts) {
  if (at.level === 'project')
    for (const f of [
      'registry.json',
      '.gitattributes',
      'checks/x.js',
      'runtime/hook.mjs',
      ...scripts.map((s) => `checks/${s}`),
      ...runtimeFiles().map((r) => `runtime/${r}`),
    ])
      inside(at.project, path.join(at.dir, f));
}

/** Reads the registry only after making sure that it is not a link out of the project. */
function registryOf(at) {
  contained(at, []);
  return loadRegistry(at.dir);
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
  const file = inHome('plans', `${id}.json`);
  const plan = readJson(file);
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

/** What the registry holds about a check: everything that decides how it behaves. */
const itemOf = (id, d) => ({
  id,
  title: d.title,
  mode: d.mode,
  kind: d.kind,
  words: d.words ?? [],
  types: d.types,
  sha256: sha256(d.source),
  file: `${id}.${sha256(d.source).slice(0, 12)}.js`,
  ...(d.notReviewed ? { notReviewed: d.notReviewed } : {}),
});
const behaviour = ({ title, mode, kind, words, types, sha256: s }) => JSON.stringify([title, mode, kind, words ?? [], types, s]);
const approvedFile = (sha) => inHome('approved', `${sha}.js`);

/** The reviewed draft, or else the version that is already installed, so that an installation can be repaired without the draft. */
function versionOf(at, registry, id) {
  let problem;
  try {
    const { source, meta, state } = requireStage(id, ['ready', 'installed'], 'install');
    return { from: 'draft', source, ...meta, hash: state.hash, notReviewed: state.tally?.notReviewed };
  } catch (e) {
    problem = e;
  }
  const old = registry.checks.find((c) => c.id === id);
  if (!old) throw problem;
  const source = [path.join(at.dir, 'checks', old.file), approvedFile(old.sha256)]
    .map(read)
    .find((s) => s !== null && sha256(s) === old.sha256);
  if (source === undefined)
    throw new Error(`the approved version of "${id}" is not on this computer; review its current script as a new check instead`);
  return { ...old, from: 'installed', source, hash: old.sha256 };
}

export function planInstall({ ids, clients, level, project }) {
  const at = place(level, project);
  if (!ids?.length || !clients?.length) throw new Error('choose at least one check and one client');
  for (const c of clients) if (!CLIENTS.includes(c)) throw new Error(`unknown client "${c}"`);
  const registry = registryOf(at);
  contained(
    at,
    registry.checks.map((c) => c.file),
  );
  const warnings = [];
  const checks = ids.map((id) => {
    const meta = versionOf(at, registry, id);
    const { source, hash, from } = meta;
    const used = clients.filter((c) => meta.clients.includes(c));
    if (!used.length) throw new Error(`"${id}" was not written for ${clients.join(', ')}`);
    for (const c of clients) {
      if (!meta.clients.includes(c)) warnings.push(`"${meta.title}" was not written for ${c} and will not run there`);
      else if (meta.mode === 'ask' && !CAN_ASK[c]) warnings.push(`${c} cannot ask, so "${meta.title}" refuses the operation there`);
      else if (meta.mode === 'note' && !CAN_NOTE[c]) warnings.push(`${c} cannot show notes, so "${meta.title}" has no effect there`);
    }
    const old = registry.checks.find((c) => c.id === id);
    if (from === 'installed')
      warnings.push(`"${meta.title}" has no reviewed draft here; this repairs the version that is already installed`);
    const changed = Boolean(old) && behaviour(old) !== behaviour(itemOf(id, meta));
    if (changed) {
      warnings.push(`this replaces the installed check "${old.title}"`);
      const lost = old.clients.filter((c) => !used.includes(c));
      if (lost.length) warnings.push(`"${old.title}" stops working in ${lost.join(', ')}; choose these clients too to keep it there`);
    }
    if (meta.notReviewed)
      warnings.push(`"${meta.title}" stops ${meta.notReviewed} past operation(s) that nobody judged; it may be too broad`);
    if (old?.enabled === false) warnings.push(`"${old.title}" is turned off and stays off until you enable it`);
    return { id, title: meta.title, mode: meta.mode, clients: used, hash, from, changed, file: itemOf(id, meta).file, source };
  });
  contained(
    at,
    checks.map((c) => c.file),
  );
  const targets = clients
    .filter((c) => checks.some((k) => k.clients.includes(c)))
    .map((c) => {
      const t = target(c, at);
      const entry = entryFor(c, level, at.dir);
      const { text } = addEntry(c, t.before, entry, at.dir, t.file);
      return {
        client: c,
        file: t.file,
        real: t.real,
        digest: t.digest,
        entry,
        action: t.before === null ? 'create' : text === t.before ? 'keep' : 'modify',
      };
    });
  // A client that no check uses after this installation loses its entry.
  const after = new Set([
    ...registry.checks.filter((c) => !ids.includes(c.id)).flatMap((c) => c.clients),
    ...checks.flatMap((c) => {
      const old = registry.checks.find((k) => k.id === c.id);
      return [...c.clients, ...(old && !c.changed ? old.clients : [])];
    }),
  ]);
  for (const c of CLIENTS)
    if (!after.has(c) && registry.checks.some((k) => k.clients.includes(c))) {
      const t = target(c, at);
      const r = removeEntry(c, t.before, at.dir, t.file, records()[recordKey(at.dir, c)]?.created);
      if (!r.found) continue;
      targets.push({
        client: c,
        file: t.file,
        real: t.real,
        digest: t.digest,
        removes: true,
        action: r.text === null ? 'delete' : 'modify',
      });
      warnings.push(`no check is left for ${c}, so its entry is removed${c === 'codex' && r.shifted ? `. ${MOVED}` : ''}`);
    }
  const files = [
    path.join(at.dir, 'registry.json'),
    ...(level === 'project' ? [path.join(at.dir, '.gitattributes')] : []),
    ...checks.map((c) => path.join(at.dir, 'checks', c.file)),
    ...runtimeFiles().map((f) => path.join(at.dir, 'runtime', f)),
  ];
  if (level === 'user' && clients.includes('antigravity'))
    warnings.push('Antigravity shares user-level hooks between its CLI, IDE and desktop app, so the check applies to all three.');
  if (level === 'user' && pinned(nodePath()) && targets.some((t) => t.client !== 'pi' && !t.removes))
    warnings.push(
      `The hook starts Node.js from ${nodePath()}. If you remove that version, the checks stop running; install again to repair them.`,
    );
  if (level === 'project')
    warnings.push(
      'Once .mistake-to-hook/ is committed, everyone who trusts this project runs its code on their computer. The recorded SHA-256 does not mean they approved it. Review changes to that folder as executable code.',
    );
  if (level === 'project' && clients.includes('codex'))
    warnings.push('On Windows, Codex finds this hook only when it is started in the project folder.');
  // Checks that came with the repository start running too, and this user has not seen them.
  const alsoActive =
    level === 'project'
      ? registry.checks
          .filter((c) => !ids.includes(c.id) && c.enabled !== false && c.clients.some((k) => clients.includes(k)))
          .map((c) => ({ id: c.id, title: c.title, mode: c.mode, clients: c.clients, source: read(path.join(at.dir, 'checks', c.file)) }))
      : [];
  if (alsoActive.length)
    warnings.push(`the project already holds ${alsoActive.length} other check(s) that will run as well; see alsoActive`);
  const plan = savePlan({ kind: 'install', ...at, checks: checks.map(({ source, ...c }) => c), targets, registry: registryDigest(at.dir) });
  return {
    plan,
    level,
    folder: at.dir,
    checks,
    configs: targets.map(({ real, digest: d, ...t }) => ({ ...t, ...(real !== t.file ? { writesTo: real } : {}) })),
    files,
    ...(alsoActive.length ? { alsoActive } : {}),
    warnings,
  };
}

function backup(t) {
  if (t.before === null) return null;
  const file = inHome(
    'backups',
    `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(2).toString('hex')}`,
    t.client,
    path.basename(t.real),
  );
  writeFile(file, t.before, 0o600);
  return file;
}
const modeFor = (plan, file) => (fs.existsSync(file) ? undefined : plan.level === 'project' ? 0o644 : 0o600);
const put = (plan, file, text) => {
  if (plan.level === 'project') fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFile(file, text, modeFor(plan, file));
};
const putRegistry = (plan, registry) => put(plan, path.join(plan.dir, 'registry.json'), `${JSON.stringify(registry, null, 2)}\n`);

export function applyInstall(planId) {
  const plan = takePlan(planId, 'install');
  const before = registryOf(plan);
  unchanged(plan);
  const versions = plan.checks.map((c) => {
    if (c.from === 'draft') requireStage(c.id, ['ready', 'installed'], 'install');
    const v = versionOf(plan, before, c.id);
    if (v.hash !== c.hash || v.from !== c.from) throw new Error(`"${c.id}" changed after you saw the plan`);
    return { ...v, use: c.clients };
  });
  contained(plan, [...before.checks.map((c) => c.file), ...plan.checks.map((c) => c.file)]);
  // New scripts get new names, so what is installed keeps working until the registry is replaced at the end.
  if (plan.level === 'project') put(plan, path.join(plan.dir, '.gitattributes'), ATTRIBUTES);
  for (const v of versions) {
    writeFile(approvedFile(v.sha256 ?? sha256(v.source)), v.source);
    put(plan, path.join(plan.dir, 'checks', itemOf(v.id, v).file), v.source);
  }
  for (const f of runtimeFiles()) put(plan, path.join(plan.dir, 'runtime', f), fs.readFileSync(path.join(RUNTIME, f), 'utf8'));
  const results = plan.targets
    .filter((t) => !t.removes)
    .map((t) => {
      try {
        const now = same(t, plan);
        const { text, created } = addEntry(t.client, now.before, t.entry, plan.dir, t.file);
        const saved = text === now.before ? null : backup(now);
        if (text !== now.before) {
          const all = records();
          const key = recordKey(plan.dir, t.client);
          if (!all[key])
            writeJson(inHome('installed.json'), {
              ...all,
              [key]: {
                created: [
                  ...(now.before === null ? ['file'] : []),
                  ...(fs.existsSync(path.dirname(now.real)) ? [] : ['folder']),
                  ...created,
                ],
              },
            });
          try {
            put(plan, now.real, text);
          } catch (e) {
            writeJson(inHome('installed.json'), all);
            throw e;
          }
        }
        return {
          client: t.client,
          ok: true,
          file: t.file,
          backup: saved,
          next: [AFTER[t.client], ...(plan.level === 'project' ? [PROJECT_TRUST[t.client]] : [])].join(' '),
        };
      } catch (e) {
        return { client: t.client, ok: false, file: t.file, error: e.message };
      }
    });
  const done = results.filter((r) => r.ok).map((r) => r.client);
  const registry = loadRegistry(plan.dir);
  const fromDrafts = [];
  for (const v of versions) {
    const at = registry.checks.findIndex((c) => c.id === v.id);
    const old = registry.checks[at];
    const next = itemOf(v.id, v);
    const same = old && behaviour(old) === behaviour(next);
    const clients = CLIENTS.filter(
      (c) => (v.use.includes(c) && done.includes(c)) || (old?.clients.includes(c) && (same || v.use.includes(c))),
    );
    if (!clients.length) continue;
    const item = { ...next, clients, enabled: old?.enabled ?? true };
    if (at < 0) registry.checks.push(item);
    else registry.checks[at] = item;
    if (v.from === 'draft') fromDrafts.push(v);
  }
  if (registry.checks.length) putRegistry(plan, registry);
  // A session that read the old registry a moment ago may still need the scripts it names.
  dropScripts(plan, [...before.checks, ...registry.checks]);
  for (const t of plan.targets)
    if (t.removes && !registry.checks.some((c) => c.clients.includes(t.client))) results.push(takeEntry(t, plan));
  if (!registry.checks.length) removeFiles(plan);
  for (const v of fromDrafts) setStage(v.id, 'installed', v.hash);
  return { results, installed: registry.checks.map((c) => ({ id: c.id, clients: c.clients })) };
}

const MOVED =
  'Codex hooks listed after this entry move up by one. Codex may ask you to trust them again in /hooks, and they do not run until then.';

/** Removes our entry from one client's configuration. */
function takeEntry(t, plan) {
  try {
    const now = same(t, plan);
    const all = records();
    const key = recordKey(plan.dir, t.client);
    const r = removeEntry(t.client, now.before, plan.dir, t.file, all[key]?.created);
    const saved = backup(now);
    if (r.text === null) {
      fs.rmSync(now.real);
      const dir = path.dirname(now.real);
      if (all[key]?.created.includes('folder') && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
    } else writeFile(now.real, r.text);
    delete all[key];
    writeJson(inHome('installed.json'), all);
    return { client: t.client, ok: true, removed: true, file: t.file, backup: saved };
  } catch (e) {
    return { client: t.client, ok: false, file: t.file, error: e.message };
  }
}

/** Deletes script versions that no listed check uses. Only names this project gives are touched. */
function dropScripts(at, checks) {
  const dir = path.join(at.dir, 'checks');
  const used = new Set(checks.map((c) => c.file));
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    if (SCRIPT_FILE.test(f) && !used.has(f)) fs.rmSync(path.join(dir, f), { force: true });
}

export function planUninstall({ ids, level, project }) {
  const at = place(level, project);
  const { checks } = registryOf(at);
  const chosen = ids?.length ? ids : checks.map((c) => c.id);
  for (const id of chosen) if (!checks.some((c) => c.id === id)) throw new Error(`"${id}" is not installed at this level`);
  contained(
    at,
    checks.map((c) => c.file),
  );
  const left = checks.filter((c) => !chosen.includes(c.id));
  const warnings = [];
  const targets = CLIENTS.filter((c) => !left.some((k) => k.clients.includes(c))).flatMap((c) => {
    const file = configFile(c, at.level, at.project);
    if (!fs.existsSync(file)) return [];
    const record = records()[recordKey(at.dir, c)];
    let t;
    let r;
    try {
      t = target(c, at);
      r = removeEntry(c, t.before, at.dir, t.file, record?.created);
    } catch (e) {
      if (record || checks.some((k) => k.clients.includes(c))) throw e;
      warnings.push(`${c} was not checked: ${e.message}`);
      return [];
    }
    if (!r.found) return [];
    if (c === 'codex' && r.shifted) warnings.push(MOVED);
    return [{ client: c, file: t.file, real: t.real, digest: t.digest, action: r.text === null ? 'delete' : 'modify' }];
  });
  const plan = savePlan({ kind: 'uninstall', ...at, ids: chosen, targets, registry: registryDigest(at.dir), warnings });
  return { plan, checks: chosen, configs: targets.map(({ real, digest: d, ...t }) => t), removesRuntime: left.length === 0, warnings };
}

export function applyUninstall(planId) {
  const plan = takePlan(planId, 'uninstall');
  contained(
    plan,
    registryOf(plan).checks.map((c) => c.file),
  );
  unchanged(plan);
  const results = plan.targets.map((t) => takeEntry(t, plan));
  const failed = results.filter((r) => !r.ok).map((r) => r.client);
  const registry = loadRegistry(plan.dir);
  // Where an entry could not be removed, the check stays installed, so the same uninstall can be repeated.
  const removed = registry.checks;
  registry.checks = registry.checks.flatMap((c) => {
    if (!plan.ids.includes(c.id)) return [c];
    const clients = c.clients.filter((k) => failed.includes(k));
    return clients.length ? [{ ...c, clients }] : [];
  });
  if (registry.checks.length || failed.length) putRegistry(plan, registry);
  for (const c of removed)
    if (!registry.checks.some((k) => k.id === c.id)) fs.rmSync(path.join(plan.dir, 'checks', c.file), { force: true });
  dropScripts(plan, registry.checks);
  if (!registry.checks.length && !failed.length) removeFiles(plan);
  return { results, warnings: plan.warnings };
}

/** Deletes only the files this project writes. */
function removeFiles(plan) {
  for (const f of runtimeFiles()) fs.rmSync(path.join(plan.dir, 'runtime', f), { force: true });
  for (const f of ['registry.json', ...(plan.level === 'project' ? ['.gitattributes'] : [])])
    fs.rmSync(path.join(plan.dir, f), { force: true });
  for (const d of ['runtime', 'checks', ...(plan.level === 'project' ? ['.'] : [])]) {
    const p = path.join(plan.dir, d);
    if (fs.existsSync(p) && !fs.readdirSync(p).length) fs.rmdirSync(p);
  }
}

export function setEnabled({ id, enabled, level, project }) {
  const at = place(level, project);
  const registry = registryOf(at);
  const c = registry.checks.find((k) => k.id === id);
  if (!c) throw new Error(`"${id}" is not installed at this level`);
  c.enabled = enabled;
  putRegistry(at, registry);
  return { id, enabled };
}

/** Installed checks at one level, with everything that would stop them from working. */
export function list({ level, project }) {
  const at = place(level, project);
  const { checks } = registryOf(at);
  const problems = [];
  contained(
    at,
    checks.map((c) => c.file),
  );
  const config = (file) => read(at.level === 'project' ? inside(at.project, file) : file);
  const clients = CLIENTS.filter((c) => checks.some((k) => k.clients.includes(c)));
  for (const f of checks.length ? runtimeFiles() : []) {
    const text = read(path.join(at.dir, 'runtime', f));
    if (text === null) problems.push(`runtime file ${f} is missing`);
    else if (text !== fs.readFileSync(path.join(RUNTIME, f), 'utf8'))
      problems.push(`runtime file ${f} differs from this version of the skill`);
  }
  for (const c of CLIENTS) {
    const file = configFile(c, at.level, at.project);
    if (!clients.includes(c)) {
      try {
        if (hasEntry(c, config(file), at.dir, file))
          problems.push(`${c}: ${file} still holds an entry although no check is installed; uninstall again to remove it`);
      } catch {
        /* not ours to report */
      }
      continue;
    }
    try {
      const text = config(file);
      if (text === null || !hasEntry(c, text, at.dir, file)) {
        problems.push(`${c}: its entry is missing from ${file}`);
        continue;
      }
      const command = registeredNode(c, text);
      if (command && path.isAbsolute(command) && !fs.existsSync(command))
        problems.push(`${c}: Node.js is no longer at ${command}; install again to repair it`);
    } catch (e) {
      problems.push(`${c}: ${e.message}`);
    }
  }
  return {
    level,
    folder: at.dir,
    checks: checks.map((c) => {
      const script = path.join(at.dir, 'checks', c.file);
      const s = read(script);
      return {
        id: c.id,
        script,
        title: c.title,
        mode: c.mode,
        clients: c.clients,
        status:
          s === null ? 'script missing' : sha256(s) !== c.sha256 ? 'changed after approval, needs a new review' : c.enabled ? 'on' : 'off',
      };
    }),
    problems,
  };
}
