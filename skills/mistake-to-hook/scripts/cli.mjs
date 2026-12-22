#!/usr/bin/env node
// The only script the skill calls. Prints JSON; errors go to stderr with exit code 1.
const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { console.error(`Node.js 22 or later is required; this is ${process.versions.node}. Install it from https://nodejs.org and try again.`); process.exit(1); }

const { parseArgs } = await import('node:util');
const fs = await import('node:fs');
const { CLIENTS, CAN_ASK, CAN_NOTE } = await import('./runtime/adapters.mjs');
const c = await import('./lib/candidates.mjs');
const runs = await import('./lib/run.mjs');
const state = await import('./lib/review-state.mjs');
const { scanCheck } = await import('./lib/scan.mjs');
const { replay, readReplay, tally } = await import('./lib/replay.mjs');
const { asData, reviewMaterial } = await import('./lib/material.mjs');
const inst = await import('./lib/install.mjs');
const { ensureDir, inHome } = await import('./lib/store.mjs');

const many = { type: 'string', multiple: true, default: [] };
const one = { type: 'string' };
const options = { days: one, run: one, batch: one, check: many, client: many, level: one, project: one, stage: one, session: one, file: one, source: one, plan: one, id: one, title: one, problem: one, key: many, 'exclude-client': many, 'exclude-project': many };
const split = (l) => l.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);

const commands = {
  doctor: () => ({ node: process.versions.node, platform: process.platform, work: ensureDir(inHome('work')), reports: ensureDir(inHome('reports')), clients: CLIENTS.map((client) => ({ client, ask: CAN_ASK[client], note: CAN_NOTE[client] })) }),
  scan: async (o) => { const days = Number(o.days ?? 7); if (!(days > 0)) throw new Error('--days must be a positive number'); return runs.createRun({ days, ...(o.client.length ? { clients: known(split(o.client)) } : {}) }); },
  consent: (o) => { const sources = runs.saveConsent(need(o, 'run'), { excludeClients: known(split(o['exclude-client'])), excludeProjects: o['exclude-project'] }); return { sources, batches: c.buildBatches(runs.scoped(o.run)).map((b, i) => ({ batch: i + 1, characters: b.characters, messages: b.messages })) }; },
  fragments: (o) => { const n = Number(o.batch ?? 1); const ignored = c.readIgnored(); const { text, ...info } = c.renderBatch(c.buildBatches(runs.scoped(need(o, 'run')), ignored), n, ignored); return { ...info, file: runs.saveBatch(o.run, n, asData(text)) }; },
  ignore: (o, [action]) => {
    if (action === 'add') return { id: c.addIgnored({ title: o.title, problem: o.problem, keys: o.key }) };
    if (action === 'remove') { c.removeIgnored(need(o, 'id')); return { removed: o.id }; }
    return c.readIgnored();
  },
  draft: (o) => {
    const d = JSON.parse(fs.readFileSync(need(o, 'file'), 'utf8')); if (o.source) d.source = fs.readFileSync(o.source, 'utf8');
    const refs = new Set(runs.scoped(need(o, 'run')).ops.map((x) => x.ref)); const wrong = (d.known ?? []).filter((r) => !refs.has(r));
    if (wrong.length) throw new Error(`unknown operation ids: ${wrong.join(', ')}`);
    state.saveDraft(d, o.run);
    const found = scanCheck(d.source);
    if (!found.ok) { const s = state.reject(d.id, 'scan', found.blocked.map((b) => `not allowed: ${b}`)); return { id: d.id, stage: s.stage, rejections: s.rejections, reasons: s.history.at(-1).reasons }; }
    state.markScanned(d.id); return { id: d.id, stage: 'draft', scan: 'passed', next: 'safety review' };
  },
  material: (o) => ({ file: reviewMaterial(single(o), need(o, 'stage')) }),
  review: (o) => { let v = null; try { v = JSON.parse(fs.readFileSync(o.file ?? 0, 'utf8')); } catch (e) { if (e.code) throw e; } const s = state.recordVerdict(single(o), need(o, 'stage'), v, need(o, 'session')); return { stage: s.stage, rejections: s.rejections, ...(s.stage === 'draft' || s.stage === 'dropped' ? { reasons: s.history.at(-1).reasons } : {}) }; },
  replay: (o) => { const r = replay(single(o)); return r.failed ? r : { ...tally(o.check[0]), waitingForReviewer: r.pending.length }; },
  show: (o) => { const id = single(o); const { source, meta, state: s } = state.load(id); const { known: refs, ...rest } = meta; const v = s.verdicts; return { ...rest, stage: s.stage, rejections: s.rejections, history: s.history, verdicts: v, ...(['replayed', 'ready', 'installed'].includes(s.stage) ? { replay: tally(id, v.effect?.judged), examples: readReplay(id).examples } : {}), source }; },
  install: (o) => (o.plan ? inst.applyInstall(o.plan) : inst.planInstall({ ids: split(o.check), clients: known(split(o.client)), level: need(o, 'level'), project: o.project })),
  uninstall: (o) => (o.plan ? inst.applyUninstall(o.plan) : inst.planUninstall({ ids: split(o.check), level: need(o, 'level'), project: o.project })),
  list: (o) => inst.list({ level: need(o, 'level'), project: o.project }),
  disable: (o) => inst.setEnabled({ id: single(o), enabled: false, level: need(o, 'level'), project: o.project }),
  enable: (o) => inst.setEnabled({ id: single(o), enabled: true, level: need(o, 'level'), project: o.project }),
};
function need(o, name) { if (!o[name]) throw new Error(`--${name} is required`); return o[name]; }
function single(o) { if (o.check.length !== 1) throw new Error('give exactly one --check'); return o.check[0]; }
function known(list) { for (const x of list) if (!CLIENTS.includes(x)) throw new Error(`unknown client "${x}"; use ${CLIENTS.join(', ')}`); return list; }

try {
  const { values, positionals: [name, ...rest] } = parseArgs({ options, allowPositionals: true });
  if (!Object.hasOwn(commands, name ?? '')) throw new Error(`usage: cli.mjs <${Object.keys(commands).join('|')}> [options]`);
  console.log(JSON.stringify(await commands[name](values, rest), null, 2));
} catch (e) { console.error(`Error: ${e.message}`); process.exitCode = 1; }
