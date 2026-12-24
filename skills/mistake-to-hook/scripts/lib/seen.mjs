// Tells when a mistake last happened, and whether newer client versions seem to be free of it.
const parts = (v) => v.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
export function compareVersions(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
const newest = (ops) => ops.map((o) => o.version).filter(Boolean).sort(compareVersions).at(-1) ?? null;

// With this many expected and none seen, chance alone explains it in about 1 of 20 cases.
const EXPECTED = 3;

/**
 * `hits` are the operations of one mistake. When some of them failed, only those count as harm.
 * `match` limits the comparison to operations with that text, which says much more than all operations.
 */
export function seen(ops, hits, match = '') {
  const word = match.toLowerCase();
  return [...new Set(hits.map((o) => o.client))].map((client) => {
    const own = hits.filter((o) => o.client === client);
    const failed = own.filter((o) => o.ok === false);
    const harm = failed.length ? failed : own;
    const types = new Set(own.map((o) => o.type));
    const like = ops.filter((o) => o.client === client && types.has(o.type) && o.command.toLowerCase().includes(word));
    const version = newest(harm);
    const later = version ? like.filter((o) => o.version && compareVersions(o.version, version) > 0) : [];
    const earlier = like.length - later.length;
    const expected = earlier ? Math.min(1, harm.length / earlier) * later.length : 0;
    const time = Math.max(...harm.map((o) => o.time));
    return { client, times: own.length, failed: failed.length, last: time ? new Date(time).toISOString().slice(0, 10) : null, version, newest: newest(ops.filter((o) => o.client === client)), laterOperations: later.length, maybeFixed: version ? expected >= EXPECTED : null };
  });
}

export const seenLine = (s) => `last: ${s.client} ${s.last ?? 'unknown date'}${s.version ? ` on version ${s.version}` : ''}${s.laterOperations ? `; not seen in ${s.laterOperations} later operations on newer versions up to ${s.newest}` : ''}${s.maybeFixed ? '; MAYBE FIXED' : ''}`;
