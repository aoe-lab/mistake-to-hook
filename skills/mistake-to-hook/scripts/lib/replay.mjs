// Judges past operations with a draft check. It never executes an operation or looks at today's files.
import path from 'node:path';
import { runCheck, segmentToRegExp, supportedGlob } from '../runtime/engine.mjs';
import { shellOf } from '../runtime/operation.mjs';
import { reject, requireStage, setStage } from './review-state.mjs';
import { scoped } from './run.mjs';
import { writeJson } from './store.mjs';
import { replayFile } from './tally.mjs';

/** File answers that the recorded error itself proves. Everything else is unknown. */
function historyFiles(op, used) {
  const missing = new Set([...op.output.matchAll(/no matches found: (.+)/g)].map((m) => m[1].trim()));
  return {
    exists: () => undefined,
    glob: (p, cwd, written) => {
      if (!supportedGlob(p)) return null;
      if (missing.has(written)) {
        used.estimated = true;
        return [];
      }
      return undefined;
    },
  };
}

/** File answers from the list an example declares. */
function exampleFiles(list) {
  const drive = /^(?:[A-Za-z]:|[\\/]{2})/;
  const segments = (p, cwd) =>
    (drive.test(cwd) || drive.test(p)
      ? path.win32.resolve(cwd || '/', p).split('\\')
      : path.posix.resolve(cwd || '/', p).split('/')
    ).filter(Boolean);
  // Like the live hook on Windows: names are compared without case, patterns with it.
  const same = (a, b, windows) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  const under = (f, s) => f.length >= s.length && s.every((x, i) => same(f[i], x, drive.test(s[0])));
  const fits = (f, s) =>
    f.length >= s.length &&
    s.every((x, i) =>
      /[*?[]/.test(x) ? segmentToRegExp(x).test(f[i]) && (f[i][0] !== '.' || x[0] === '.') : same(f[i], x, drive.test(s[0])),
    );
  const all = (cwd) => list.map((f) => segments(f, cwd));
  return {
    exists: (p, cwd) => {
      const s = segments(p, cwd);
      return all(cwd).some((f) => under(f, s));
    },
    glob: (p, cwd, written, folder) => {
      const files = all(cwd);
      if (!supportedGlob(p) || (folder && !files.some((f) => under(f, segments(folder, cwd))))) return null;
      const s = segments(p, cwd);
      return [...new Set(files.filter((f) => fits(f, s)).map((f) => `${drive.test(f[0]) ? '' : '/'}${f.slice(0, s.length).join('/')}`))];
    },
  };
}

const median = (v) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : 0);
/** What the user said right before and after an operation: evidence for the reviewer, never seen by a check. */
function speech(messages) {
  const sessions = new Map();
  const key = (r) => `${r.client}:${r.session}`;
  const short = (m) => m && (m.text.length > 300 ? `${m.text.slice(0, 300)}…` : m.text);
  for (const m of messages) {
    if (!sessions.has(key(m))) sessions.set(key(m), []);
    sessions.get(key(m)).push(m);
  }
  for (const l of sessions.values()) l.sort((a, b) => a.time - b.time);
  return (o) => {
    const l = sessions.get(key(o)) ?? [];
    const next = l.findIndex((m) => m.time > o.time);
    return { userBefore: short(next < 0 ? l.at(-1) : l[next - 1]), userAfter: next < 0 ? [] : l.slice(next, next + 2).map(short) };
  };
}

const clip = (t, n) => (t.length > n ? `${t.slice(0, n)}… (${t.length - n} more characters)` : t);
/** An operation as the reviewer sees it. Hits that need a judgement show more of it. */
const brief = (o, limit = 500) => ({
  ref: o.ref,
  client: o.client,
  ok: o.ok,
  operation: o.type === 'edit' ? 'edit' : clip(o.command, limit),
  ...(o.type === 'edit'
    ? {
        files: o.files.slice(0, 5).map((f) => ({ path: f.path, newText: clip(f.text, limit) })),
        ...(o.files.length > 5 ? { moreFiles: o.files.length - 5 } : {}),
      }
    : {}),
  output: clip(o.output, 200),
});

export function replay(id) {
  const { source, meta, state } = requireStage(id, ['safe', 'replayed'], 'replay');
  const records = scoped(meta.run);
  const examples = meta.examples.map((e) => {
    const r = runCheck(
      source,
      { cwd: '/work', shell: shellOf(e.op.client), command: '', files: [], ...e.op },
      { files: exampleFiles(e.files ?? []) },
    );
    const got = r.error ? `${r.status}: ${r.error}` : r.status;
    return { ...e, got, ok: got === e.expect };
  });
  const wrong = examples.filter((e) => !e.ok);
  if (wrong.length) {
    const reasons = wrong.map(
      (e) => `example expected "${e.expect}" but got "${e.got}": ${e.op.command || (e.op.files ?? []).map((f) => f.path).join(', ')}`,
    );
    const next = reject(id, 'examples', reasons);
    return { failed: true, stage: next.stage, reasons };
  }
  const known = new Set(meta.known);
  const said = speech(records.messages);
  const here = records.ops.filter((o) => meta.clients.includes(o.client));
  const ops = here.filter((o) => meta.types.includes(o.type));
  // A known occurrence of a type the check never looks at is missed as well.
  const neverSeen = here.filter((o) => known.has(o.ref) && !meta.types.includes(o.type));
  const pattern = meta.errorPattern ? new RegExp(meta.errorPattern) : null;
  const buckets = {
    correct: [],
    missed: neverSeen.map((o) => ({ ...brief(o), ...said(o), note: `the check does not look at "${o.type}" operations` })),
    pending: [],
    undetermined: [],
    errors: [],
  };
  const used = { estimated: false };
  const times = [];
  let normal = 0;
  for (const o of ops) {
    const target = known.has(o.ref) || (pattern && pattern.test(o.output)); // the error may be followed by a command that succeeds
    const start = performance.now();
    const r = runCheck(source, o, { files: historyFiles(o, used) });
    times.push(performance.now() - start);
    const item = {
      ...brief(o, r.status === 'hit' && !target ? 2000 : 500),
      ...(target || r.status === 'hit' ? said(o) : {}),
      ...(r.reason ? { reason: r.reason } : {}),
      ...(r.error ? { error: r.error } : {}),
    };
    if (r.status === 'error') {
      buckets.errors.push(item);
      if (target) buckets.missed.push({ ...item, note: 'the script failed here, so the live hook would let it through' });
    } else if (r.status === 'unknown') buckets.undetermined.push(item);
    else if (r.status === 'hit') (target ? buckets.correct : buckets.pending).push(item);
    else if (target) buckets.missed.push(item);
    else normal++;
  }
  const result = {
    hash: state.hash,
    operations: ops.length + neverSeen.length,
    outsideClients: records.ops.filter((o) => known.has(o.ref)).length - here.filter((o) => known.has(o.ref)).length,
    normal,
    ...buckets,
    estimated: used.estimated || buckets.undetermined.length > 0,
    examples,
    medianMs: Number(median(times).toFixed(2)),
    maxMs: Number(times.reduce((a, b) => Math.max(a, b), 0).toFixed(2)),
  };
  setStage(id, 'replayed', state.hash);
  writeJson(replayFile(id), result);
  return result;
}
