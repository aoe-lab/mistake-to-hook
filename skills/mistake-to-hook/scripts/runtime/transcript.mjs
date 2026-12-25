// Finds what the user recently said about an operation, in the current session's transcript.
import fs from 'node:fs';
import { humanText } from './human.mjs';
import { redact } from './redact.mjs';

const CHUNK = 256 * 1024;
const MAX_READ = 16 * 1024 * 1024;

/** Text the user typed in one transcript line, or null. */
export function userText(client, o) {
  if (client === 'claude') {
    if (o?.type !== 'user' || o.isMeta || o.isSidechain || o.isCompactSummary || o.toolUseResult) return null;
    return humanText(o.message?.content);
  } else if (client === 'codex') {
    const p = o?.payload;
    if (o?.type !== 'response_item' || p?.type !== 'message' || p.role !== 'user') return null;
    return humanText(p.content);
  } else if (client === 'antigravity') {
    if (o?.type !== 'USER_INPUT' || (o.source && !/USER/.test(o.source))) return null;
    return humanText(typeof o.content === 'string' ? o.content.replace(/^\s*<USER_REQUEST>|<\/USER_REQUEST>[\s\S]*$/g, '') : o.content);
  } else if (client === 'pi') {
    if (o?.type !== 'message' || o.message?.role !== 'user') return null;
    return humanText(o.message.content);
  }
  return null;
}

function* linesFromEnd(file) {
  const fd = fs.openSync(file, 'r');
  try {
    let pos = fs.fstatSync(fd).size;
    let rest = Buffer.alloc(0);
    let read = 0;
    while (pos > 0 && read < MAX_READ) {
      const size = Math.min(CHUNK, pos);
      pos -= size;
      read += size;
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, pos);
      let data = Buffer.concat([buf, rest]);
      for (let k = data.lastIndexOf(10); k >= 0; k = data.lastIndexOf(10)) {
        yield data.subarray(k + 1).toString('utf8');
        data = data.subarray(0, k);
      }
      rest = data;
    }
    if (pos === 0) yield rest.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

const matches = (text, words) => words.some((w) => text.toLowerCase().includes(String(w).toLowerCase()));
const shorten = (text) => {
  const t = redact(text).replace(/\s+/g, ' ').trim();
  return t.length > 300 ? `${t.slice(0, 300)}…` : t;
};

/** Latest user message containing one of the words, or null. `source` is a file path or pi's entry list. */
export function recentUserWords(client, source, words, { limitMs = 800 } = {}) {
  if (!source || !words?.length) return null;
  const end = performance.now() + limitMs;
  try {
    if (Array.isArray(source)) {
      for (let i = source.length - 1; i >= 0 && performance.now() <= end; i--) {
        const t = userText(client, source[i]);
        if (t && matches(t, words)) return shorten(t);
      }
      return null;
    }
    for (const line of linesFromEnd(source)) {
      if (performance.now() > end) return null;
      if (!/"user"|USER_INPUT/.test(line)) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      const t = userText(client, o);
      if (t && matches(t, words)) return shorten(t);
    }
  } catch {
    /* an unreadable transcript only costs the quote */
  }
  return null;
}
