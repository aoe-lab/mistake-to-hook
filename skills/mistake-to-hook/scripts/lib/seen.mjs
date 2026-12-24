// Tells when a mistake last happened, and whether newer client versions seem to be free of it.
const parts = (v) => v.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
export function compareVersions(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** Operations by client, and the order of all versions. Made once, because every mistake is compared with it. */
export function historyOf(ops) {
  const byClient = new Map(); const versions = new Set();
  for (const o of ops) { if (!byClient.has(o.client)) byClient.set(o.client, []); byClient.get(o.client).push(o); if (o.version) versions.add(o.version); }
  return { byClient, order: new Map([...versions].sort(compareVersions).map((v, i) => [v, i])) };
}

// With this many expected and none seen, chance alone explains it in about 1 of 20 cases.
const EXPECTED = 3;
const contains = (o, word) => !word || [o.command, ...o.files.flatMap((f) => [f.path, f.text])].some((t) => t.toLowerCase().includes(word));

/**
 * `hits` are the operations of one mistake. When some of them failed, those that succeeded did no harm.
 * One without a known result may have, so it still counts.
 * `match` limits the comparison to operations with that text, which says much more than all operations.
 */
export function seen({ byClient, order }, hits, match = '') {
  const word = match.toLowerCase();
  if (word && !hits.some((o) => contains(o, word))) throw new Error('the text to match is in none of these operations');
  const rank = (o) => order.get(o.version) ?? -1;
  const newest = (ops) => ops.reduce((best, o) => (rank(o) > rank(best) ? o : best), {}).version ?? null;
  return [...new Set(hits.map((o) => o.client))].map((client) => {
    const own = hits.filter((o) => o.client === client); const all = byClient.get(client) ?? [];
    const failed = own.filter((o) => o.ok === false);
    const harm = (failed.length ? own.filter((o) => o.ok !== true) : own).filter((o) => contains(o, word)); // only what the comparison below can find again
    const types = new Set(own.map((o) => o.type));
    const like = all.filter((o) => types.has(o.type) && (!failed.length || o.ok !== null) && contains(o, word));
    if (!harm.length) return { client, times: own.length, failed: failed.length, last: null, version: null, newest: newest(all), laterOperations: 0, maybeFixed: null };
    const version = newest(harm); const last = order.get(version);
    const later = version ? like.filter((o) => rank(o) > last) : [];
    const earlier = like.length - later.length;
    const expected = earlier ? Math.min(1, harm.length / earlier) * later.length : 0;
    const time = harm.reduce((t, o) => Math.max(t, o.time), 0);
    return { client, times: own.length, failed: failed.length, last: time ? new Date(time).toISOString().slice(0, 10) : null, version, newest: newest(all), laterOperations: later.length, maybeFixed: version ? expected >= EXPECTED : null };
  });
}

export const seenLine = (s) => `last: ${s.client} ${s.last ?? 'unknown date'}${s.version ? ` on version ${s.version}` : ''}${s.laterOperations ? `; not seen in ${s.laterOperations} later operations on newer versions up to ${s.newest}` : ''}${s.maybeFixed ? '; MAYBE FIXED' : ''}`;
