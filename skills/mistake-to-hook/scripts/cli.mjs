#!/usr/bin/env node
// The only script the skill calls. Prints JSON; errors go to stderr with exit code 1.
const major = Number(process.versions.node.split('.')[0]);
if (major < 22) {
  console.error(`Node.js 22 or later is required; this is ${process.versions.node}. Install it from https://nodejs.org and try again.`);
  process.exit(1);
}

const { parseArgs } = await import('node:util');
const fs = await import('node:fs');
const { CLIENTS, CAN_ASK, CAN_NOTE } = await import('./runtime/adapters.mjs');
const c = await import('./lib/candidates.mjs');
const runs = await import('./lib/run.mjs');
const { historyOf, seen } = await import('./lib/seen.mjs');
const state = await import('./lib/review-state.mjs');
const { scanCheck } = await import('./lib/scan.mjs');
const { replay } = await import('./lib/replay.mjs');
const { replayFile, tally } = await import('./lib/tally.mjs');
const { asData, reviewMaterial } = await import('./lib/material.mjs');
const inst = await import('./lib/install.mjs');
const { ensureDir, inHome } = await import('./lib/store.mjs');

const many = { type: 'string', multiple: true, default: [] };
const one = { type: 'string' };
const options = {
  days: one,
  run: one,
  batch: one,
  check: many,
  client: many,
  level: one,
  project: one,
  stage: one,
  session: one,
  file: one,
  source: one,
  plan: one,
  id: one,
  match: one,
  'match-file': one,
  corrected: { type: 'boolean' },
  from: one,
  op: many,
  'exclude-client': many,
  'exclude-project': many,
};
const split = (l) =>
  l
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter(Boolean);

const commands = {
  doctor: () => ({
    node: process.versions.node,
    platform: process.platform,
    work: ensureDir(inHome('work')),
    reports: ensureDir(inHome('reports')),
    clients: CLIENTS.map((client) => ({ client, ask: CAN_ASK[client], note: CAN_NOTE[client] })),
  }),
  scan: async (o) => {
    const days = Number(o.days ?? 7);
    if (!(days > 0)) throw new Error('--days must be a positive number');
    return runs.createRun({ days, ...(o.client.length ? { clients: known(split(o.client)) } : {}) });
  },
  consent: (o) => {
    const sources = runs.saveConsent(need(o, 'run'), {
      excludeClients: known(split(o['exclude-client'])),
      excludeProjects: o['exclude-project'],
    });
    return {
      sources,
      leftOut: runs.leftOut(o.run, o['exclude-project']),
      batches: c.buildBatches(runs.scoped(o.run)).map((b, i) => ({ batch: i + 1, characters: b.characters, messages: b.messages })),
    };
  },
  fragments: (o) => {
    runs.deleteLeftOut(need(o, 'run'));
    const n = Number(o.batch ?? 1);
    const ignored = c.readIgnored();
    const { text, ...info } = c.renderBatch(c.buildBatches(runs.scoped(need(o, 'run')), ignored), n, ignored);
    return { ...info, file: runs.saveBatch(o.run, n, asData(text)) };
  },
  ops: (o) => {
    const { count, shown, text } = c.findOps(runs.scoped(need(o, 'run')), {
      session: o.session,
      match: textToMatch(o),
      refs: split(o.op),
      from: Number(o.from ?? 1),
    });
    return { count, shown, file: runs.saveBatch(o.run, 'lookup', asData(text || '(none)')) };
  },
  seen: (o) => {
    const { ops } = runs.scoped(need(o, 'run'));
    const refs = new Set(split(o.op));
    if (!refs.size) throw new Error('--op is required');
    const hits = ops.filter((x) => refs.has(x.ref));
    if (hits.length !== refs.size) throw new Error('some operation ids are not in this run');
    return seen(historyOf(ops), hits, textToMatch(o), { corrected: o.corrected });
  },
  ignore: (o, [action]) => {
    if (action === 'add') return { id: c.addIgnored(JSON.parse(fs.readFileSync(need(o, 'file'), 'utf8'))) };
    if (action === 'remove') {
      c.removeIgnored(need(o, 'id'));
      return { removed: o.id };
    }
    return c.readIgnored();
  },
  draft: (o) => {
    const d = JSON.parse(fs.readFileSync(need(o, 'file'), 'utf8'));
    if (o.source) d.source = fs.readFileSync(o.source, 'utf8');
    const refs = new Set(runs.scoped(need(o, 'run')).ops.map((x) => x.ref));
    const wrong = (d.known ?? []).filter((r) => !refs.has(r));
    if (wrong.length) throw new Error(`unknown operation ids: ${wrong.join(', ')}`);
    const { hash } = state.saveDraft(d, o.run);
    const found = scanCheck(d.source);
    if (!found.ok) {
      const s = state.reject(
        d.id,
        'scan',
        found.blocked.map((b) => `not allowed: ${b}`),
      );
      return { id: d.id, stage: s.stage, rejections: s.rejections, reasons: s.history.at(-1).reasons };
    }
    state.markScanned(d.id, hash);
    return { id: d.id, stage: 'draft', scan: 'passed', next: 'safety review' };
  },
  material: (o) => ({ file: reviewMaterial(single(o), need(o, 'stage')) }),
  review: (o) => {
    let v = null;
    try {
      v = JSON.parse(
        fs
          .readFileSync(o.file ?? 0, 'utf8')
          .trim()
          .replace(/^```(?:json)?\s*|\s*```$/g, ''),
      );
    } catch (e) {
      if (e.code) throw e;
    }
    const s = state.recordVerdict(single(o), need(o, 'stage'), v, need(o, 'session'));
    return {
      stage: s.stage,
      rejections: s.rejections,
      ...(s.stage === 'draft' || s.stage === 'dropped' ? { reasons: s.history.at(-1).reasons } : {}),
    };
  },
  replay: (o) => {
    const r = replay(single(o));
    return r.failed ? r : { ...tally(o.check[0], null, r), details: replayFile(o.check[0]) };
  },
  show: (o) => {
    const id = single(o);
    const { source, meta, state: s } = state.load(id);
    const { known: refs, ...rest } = meta;
    const v = s.verdicts;
    return {
      ...rest,
      stage: s.stage,
      rejections: s.rejections,
      history: s.history,
      verdicts: v,
      ...(s.tally && ['ready', 'installed'].includes(s.stage) ? { replay: s.tally } : {}),
      ...(fs.existsSync(replayFile(id)) ? { details: replayFile(id) } : {}),
      source,
    };
  },
  install: (o) =>
    o.plan
      ? inst.applyInstall(o.plan)
      : inst.planInstall({ ids: split(o.check), clients: known(split(o.client)), level: need(o, 'level'), project: o.project }),
  uninstall: (o) =>
    o.plan ? inst.applyUninstall(o.plan) : inst.planUninstall({ ids: split(o.check), level: need(o, 'level'), project: o.project }),
  list: (o) => inst.list({ level: need(o, 'level'), project: o.project }),
  disable: (o) => inst.setEnabled({ id: single(o), enabled: false, level: need(o, 'level'), project: o.project }),
  enable: (o) => inst.setEnabled({ id: single(o), enabled: true, level: need(o, 'level'), project: o.project }),
};
/** Text from a session comes in a file, so that no shell reads it. */
function textToMatch(o) {
  return o['match-file'] ? fs.readFileSync(o['match-file'], 'utf8').trim() : o.match;
}
function need(o, name) {
  if (!o[name]) throw new Error(`--${name} is required`);
  return o[name];
}
function single(o) {
  if (o.check.length !== 1) throw new Error('give exactly one --check');
  return o.check[0];
}
function known(list) {
  for (const x of list) if (!CLIENTS.includes(x)) throw new Error(`unknown client "${x}"; use ${CLIENTS.join(', ')}`);
  return list;
}

try {
  const {
    values,
    positionals: [name, ...rest],
  } = parseArgs({ options, allowPositionals: true });
  if (!Object.hasOwn(commands, name ?? '')) throw new Error(`usage: cli.mjs <${Object.keys(commands).join('|')}> [options]`);
  if (rest.length > (name === 'ignore' ? 1 : 0))
    throw new Error(`unexpected "${rest.at(-1)}"; give several values as --op o1,o2 or repeat the option`);
  console.log(JSON.stringify(await commands[name](values, rest), null, 2));
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
}
