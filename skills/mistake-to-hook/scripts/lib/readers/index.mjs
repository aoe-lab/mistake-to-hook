import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as antigravity from './antigravity.mjs';
import * as claude from './claude.mjs';
import * as codex from './codex.mjs';
import { Collector, listFiles } from './common.mjs';
import * as pi from './pi.mjs';

const READERS = { claude, codex, antigravity, pi };

async function readClient(name, { since, home, env }) {
  const reader = READERS[name]; const root = reader.root(home, env); const c = new Collector(name, since);
  const done = (status, reason = '') => ({ client: name, status, reason, ops: c.ops, messages: c.messages, stats: c.stats });
  try {
    fs.statSync(root);
  } catch (e) { return e.code === 'ENOENT' ? done('no data') : done('unreadable', e.message); }
  const failed = [];
  try {
    const roots = reader.folders ? reader.folders.map((f) => path.join(root, f)).filter((f) => fs.existsSync(f)) : [root];
    fs.readdirSync(root);
    for (const file of roots.flatMap((r) => listFiles(r, reader.accept))) {
      try {
        if (fs.statSync(file).mtimeMs < since) continue;
        c.stats.files++;
        await reader.read(file, c);
      } catch (e) { failed.push(e.message); }
    }
  } catch (e) { return done('unreadable', e.message); }
  c.finish();
  if (failed.length) return done(c.ops.length || c.messages.length ? 'partly unreadable' : 'unreadable', `${failed.length} file(s): ${failed[0]}`);
  if (!c.stats.files) return done('no data');
  if (!c.known) return done('unknown format', `${c.stats.files} file(s) held no record this version understands`);
  // The last line of a session in use may be half written, so one bad line per file is normal.
  const { files, badLines, unparsed } = c.stats;
  const { withoutProject, withoutResult } = c.stats; const reasons = [];
  if (badLines > files || unparsed) reasons.push(`${badLines} line(s) and ${unparsed} command(s) could not be read`);
  // An operation that was cut off has no result, so a few are normal. Without results, failures cannot be found.
  if (withoutResult > 2 && withoutResult > c.ops.length / 5) reasons.push(`${withoutResult} of ${c.ops.length} operation(s) have no readable result, so their errors are not counted`);
  if (withoutProject) reasons.push(`the project of ${withoutProject} session(s) is unknown`);
  if (reasons.length) return done('partly unreadable', reasons.join('; '));
  return done('ok');
}

export async function readAll({ days = 7, now = Date.now(), home = os.homedir(), env = process.env, clients = Object.keys(READERS) } = {}) {
  const out = [];
  for (const name of clients) out.push(await readClient(name, { since: now - days * 86400000, home, env }));
  return out;
}
