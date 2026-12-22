// Judges past operations with a draft check. It never executes an operation or looks at today's files.
import path from 'node:path';
import { runCheck, segmentToRegExp } from '../runtime/engine.mjs';
import { shellOf } from '../runtime/operation.mjs';
import { reject, requireStage, setStage } from './review-state.mjs';
import { scoped } from './run.mjs';
import { inHome, readJson, writeJson } from './store.mjs';

const replayFile = (id) => inHome('drafts', id, 'replay.json');
export const readReplay = (id) => readJson(replayFile(id));

/** File answers that the recorded error itself proves. Everything else is unknown. */
function historyFiles(op, used) {
  const missing = new Set([...op.output.matchAll(/no matches found: (.+)/g)].map((m) => m[1].trim()));
  return { exists: () => undefined, glob: (p, cwd, written) => { if (missing.has(written)) { used.estimated = true; return []; } return undefined; } };
}

/** File answers from the list an example declares. */
function exampleFiles(list) {
  const segments = (p, cwd) => path.posix.resolve(cwd || '/', p).split('/').filter(Boolean);
  const all = (cwd) => list.map((f) => segments(f, cwd));
  return {
    exists: (p, cwd) => { const s = segments(p, cwd); return all(cwd).some((f) => s.every((x, i) => f[i] === x)); },
    glob: (p, cwd) => { const s = segments(p, cwd).map(segmentToRegExp); return [...new Set(all(cwd).filter((f) => f.length >= s.length && s.every((re, i) => re.test(f[i]))).map((f) => `/${f.slice(0, s.length).join('/')}`))]; },
  };
}

const median = (v) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : 0);
const brief = (o) => ({ ref: o.ref, client: o.client, ok: o.ok, operation: o.type === 'edit' ? `edit ${o.files.map((f) => f.path).join(', ')}` : o.command.slice(0, 500), output: o.output.slice(0, 200) });

export function replay(id) {
  const { source, meta, state } = requireStage(id, ['safe', 'replayed'], 'replay');
  const records = scoped(meta.run);
  const examples = meta.examples.map((e) => {
    const r = runCheck(source, { cwd: '/work', shell: shellOf(e.op.client), command: '', files: [], ...e.op }, { files: exampleFiles(e.files ?? []) });
    const got = r.status === 'hit' ? 'hit' : r.status === 'pass' ? 'pass' : `${r.status}${r.error ? `: ${r.error}` : ''}`;
    return { ...e, got, ok: got === e.expect };
  });
  const wrong = examples.filter((e) => !e.ok);
  if (wrong.length) {
    const reasons = wrong.map((e) => `example expected "${e.expect}" but got "${e.got}": ${e.op.command || (e.op.files ?? []).map((f) => f.path).join(', ')}`);
    const next = reject(id, 'examples', reasons);
    return { failed: true, stage: next.stage, reasons };
  }
  const ops = records.ops.filter((o) => meta.clients.includes(o.client) && meta.types.includes(o.type));
  const known = new Set(meta.known);
  const pattern = meta.errorPattern ? new RegExp(meta.errorPattern) : null;
  const buckets = { correct: [], missed: [], pending: [], undetermined: [], errors: [] };
  const used = { estimated: false }; const times = []; let normal = 0;
  for (const o of ops) {
    const target = known.has(o.ref) || (pattern && pattern.test(o.output)); // the error may be followed by a command that succeeds
    const start = performance.now();
    const r = runCheck(source, o, { files: historyFiles(o, used) });
    times.push(performance.now() - start);
    const item = { ...brief(o), ...(r.reason ? { reason: r.reason } : {}), ...(r.error ? { error: r.error } : {}) };
    if (r.status === 'error') buckets.errors.push(item);
    else if (r.status === 'unknown') buckets.undetermined.push(item);
    else if (r.status === 'hit') (target ? buckets.correct : buckets.pending).push(item);
    else if (target) buckets.missed.push(item); else normal++;
  }
  const result = { hash: state.hash, operations: ops.length, normal, ...buckets, estimated: used.estimated || buckets.undetermined.length > 0, examples, medianMs: Number(median(times).toFixed(2)), maxMs: Number(Math.max(0, ...times).toFixed(2)) };
  writeJson(replayFile(id), result);
  setStage(id, 'replayed');
  return result;
}

/** Final numbers, using the reviewer's judgement for hits outside the known list. */
export function tally(id, judged = {}) {
  const r = readReplay(id);
  const as = (v) => r.pending.filter((p) => (judged[p.ref] ?? 'unknown') === v);
  return {
    correct: r.correct.length + as('correct').length, false: as('false').length, missed: r.missed.length,
    undetermined: r.undetermined.length + r.pending.length - as('correct').length - as('false').length,
    errors: r.errors.length, normal: r.normal, operations: r.operations, estimated: r.estimated, medianMs: r.medianMs, maxMs: r.maxMs,
  };
}
