import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { redact } from '../../runtime/redact.mjs';

export const OUTPUT_LIMIT = 600;
export const TEXT_LIMIT = 4000;

/** Lists files under a folder, sorted so that two runs give the same order. */
export function listFiles(root, accept) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (accept(p)) out.push(p);
    }
  };
  walk(root);
  return out;
}

/** A cut string keeps the whole original in memory; copying it does not. */
const copy = (text) => Buffer.from(text, 'utf16le').toString('utf16le');
export const mask = (text, limit) => {
  const t = redact(text);
  return t.length > limit ? copy(`${t.slice(0, limit)}…`) : t;
};

/** Collects records of one client, dropping copies made when a session is duplicated. */
export class Collector {
  constructor(client, since) {
    Object.assign(this, {
      client,
      since,
      ops: [],
      messages: [],
      seen: new Map(),
      stats: { files: 0, badLines: 0, cutLines: 0, unparsed: 0 },
    });
    this.known = 0;
    this.starts = new Map();
  }

  /** Remembers where a session started. Its main file counts more than the files of its subagents. */
  start(session, folder, main) {
    if (folder && (!this.starts.has(session) || (main && !this.starts.get(session).main))) this.starts.set(session, { folder, main });
  }

  finish() {
    for (const r of [...this.ops, ...this.messages]) r.project = this.starts.get(r.session)?.folder ?? r.project;
    this.stats.withoutProject = new Set([...this.ops, ...this.messages].filter((r) => !r.project).map((r) => r.session)).size;
    this.stats.withoutResult = this.ops.filter((o) => o.ok === null).length;
  }

  inRange(time) {
    return !time || time >= this.since;
  }

  addOp(o) {
    const key = `op:${o.id}`;
    if (this.seen.has(key) || !this.inRange(o.time)) return this.seen.get(key) ?? null;
    const op = {
      ok: null,
      output: '',
      ...o,
      client: this.client,
      version: typeof o.version === 'string' ? o.version : undefined,
      command: mask(o.command ?? '', TEXT_LIMIT),
      files: (o.files ?? []).map((f) => ({ path: redact(f.path), text: mask(f.text, TEXT_LIMIT) })),
    };
    this.seen.set(key, op);
    this.ops.push(op);
    return op;
  }

  result(id, ok, output) {
    const op = this.seen.get(`op:${id}`);
    if (op && op.ok === null) {
      op.ok = ok;
      const t = redact(output);
      op.output = t.length > OUTPUT_LIMIT ? copy(`${t.slice(0, OUTPUT_LIMIT / 2)}\n…\n${t.slice(-OUTPUT_LIMIT / 2)}`) : t;
    }
  }

  addMessage(m) {
    // The same text at the same millisecond is a copy, also in another session: resumed sessions repeat old messages.
    const key = `msg:${m.time || `${m.session}:${m.line}`}:${m.text}`;
    if (this.seen.has(key) || !this.inRange(m.time)) return;
    this.seen.set(key, true);
    const text = redact(m.text);
    this.messages.push({
      ...m,
      client: this.client,
      text: text.length > 1000 ? copy(`${text.slice(0, 500)}\n[… ${text.length - 1000} characters cut …]\n${text.slice(-500)}`) : text,
    });
  }
}

/** Reads a JSONL file line by line. `wanted` skips lines cheaply before parsing. */
export async function eachLine(file, collector, wanted, handle) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let n = 0;
  let broken = false;
  for await (const line of rl) {
    n++;
    if (!line.trim()) continue;
    if (broken) {
      collector.stats.badLines++;
      broken = false;
    }
    if (!wanted.test(line)) {
      if (n <= 3 && line[0] !== '{') collector.stats.badLines++;
      continue;
    }
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      broken = true;
      continue;
    }
    try {
      handle(o, n);
    } catch {
      collector.stats.badLines++;
    } // one record in an unknown form must not hide the rest
  }
  if (broken) collector.stats.cutLines++; // the last line of a session in use may be half written
}

export const timeOf = (v) => {
  const t = typeof v === 'number' ? v : Date.parse(v ?? '');
  return Number.isFinite(t) ? t : 0;
};
