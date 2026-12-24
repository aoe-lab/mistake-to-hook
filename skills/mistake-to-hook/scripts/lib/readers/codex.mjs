import path from 'node:path';
import { fromTool, shellOf } from '../../runtime/operation.mjs';
import { userText } from '../../runtime/transcript.mjs';
import { eachLine, timeOf } from './common.mjs';

export const root = (home, env) => env.CODEX_HOME || path.join(home, '.codex');
export const accept = (p) => /[\\/](?:archived_)?sessions[\\/]/.test(p) && p.endsWith('.jsonl');
export const folders = ['sessions', 'archived_sessions'];

const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };

/** Reads a JavaScript string literal at `i`. Returns { value, end }, or null when it is not a plain literal. */
export function readLiteral(src, i) {
  const q = src[i];
  if (!['"', "'", '`'].includes(q)) return null;
  let value = '';
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === q) return { value, end: j + 1 };
    if (q === '`' && c === '$' && src[j + 1] === '{') return null;
    if (c !== '\\') { value += c; continue; }
    const e = src[++j];
    const hex = e === 'x' ? src.slice(j + 1, j + 3) : e === 'u' ? (/^\{([0-9a-f]+)\}/i.exec(src.slice(j + 1))?.[0] ?? src.slice(j + 1, j + 5)) : '';
    if (hex) { value += String.fromCodePoint(parseInt(hex.replace(/[{}]/g, ''), 16)); j += hex.length; } else if (e === '\n') { /* line continuation */ } else value += ESCAPES[e] ?? e;
  }
  return null;
}

/** Text of the call's arguments from `at` to its closing parenthesis, with string contents blanked except for quoted keys. */
function callArguments(src, at) {
  let out = ''; let depth = 1; let i = at;
  while (i < src.length && depth > 0) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      let e = i + 1; while (e < src.length && src[e] !== c) e += src[e] === '\\' ? 2 : 1;
      const text = src.slice(i, e + 1);
      out += /^\s*:/.test(src.slice(e + 1, e + 20)) ? text : `${c}${' '.repeat(Math.max(0, text.length - 2))}${c}`.slice(0, text.length);
      i = e + 1; continue;
    }
    if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--;
    out += c; i++;
  }
  return out;
}

/** Finds the calls written inside a code-mode script. A value that is not a plain literal counts as unparsed. */
export function parseCodeMode(src) {
  const calls = []; let unparsed = 0;
  for (const m of src.matchAll(/\btools\.(exec_command|apply_patch)\s*\(\s*/g)) {
    const at = m.index + m[0].length;
    const own = callArguments(src, at);
    const field = (name) => {
      const k = new RegExp(`(?:^|[{,\\s])["']?${name}["']?\\s*:\\s*`).exec(own);
      return k ? readLiteral(src, at + k.index + k[0].length) : undefined;
    };
    const lit = m[1] === 'apply_patch' && src[at] !== '{' ? readLiteral(src, at) : field(m[1] === 'apply_patch' ? '(?:input|patch|command)' : 'cmd');
    const tail = lit ? src.slice(lit.end, lit.end + 20).trimStart() : '';
    if (!lit || !/^[,})]/.test(tail)) { unparsed++; continue; }
    const dir = m[1] === 'exec_command' ? field('workdir') : undefined;
    calls.push({ tool: m[1] === 'apply_patch' ? 'apply_patch' : 'Bash', command: lit.value, workdir: dir?.value });
  }
  return { calls, unparsed };
}

const outputText = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => x?.text ?? '').join('\n') : JSON.stringify(v ?? ''));
const exitCode = (t) => { const m = /"exit_code"\s*:\s*(-?\d+)|(?:exited with|exit) code:?\s*(-?\d+)/i.exec(t); return m ? Number(m[1] ?? m[2]) : null; };

export async function read(file, c) {
  let session = path.basename(file, '.jsonl'); let cwd = ''; let version; const groups = new Map();
  await eachLine(file, c, /"session_meta"|"turn_context"|"response_item"/, (o, n) => {
    const p = o.payload ?? {};
    if (!['session_meta', 'turn_context', 'response_item'].includes(o.type)) return;
    c.known++;
    if (o.type === 'session_meta') { session = p.id ?? session; version = p.cli_version ?? version; }
    if (p.cwd) cwd = p.cwd;
    const base = { session, project: cwd, cwd, time: timeOf(o.timestamp), line: n, version };
    const text = userText('codex', o);
    if (text) c.addMessage({ ...base, text });
    const add = (id, name, command, dir) => { const t = fromTool('codex', name, { command }); if (t) c.addOp({ ...base, ...t, cwd: dir ? path.resolve(cwd || '/', dir) : cwd, id, shell: shellOf('codex') }); };
    if (p.type === 'custom_tool_call') {
      if (p.name === 'apply_patch') { add(p.call_id, 'apply_patch', p.input); groups.set(p.call_id, 1); } else {
        const { calls, unparsed } = parseCodeMode(String(p.input ?? ''));
        c.stats.unparsed += unparsed; groups.set(p.call_id, calls.length + unparsed);
        calls.forEach((k, i) => add(calls.length + unparsed === 1 ? p.call_id : `${p.call_id}#${i}`, k.tool, k.command, k.workdir));
      }
    }
    if (p.type === 'function_call' && ['exec_command', 'shell', 'shell_command'].includes(p.name)) {
      let a = {}; try { a = JSON.parse(p.arguments); } catch { c.stats.unparsed++; }
      const command = a.cmd ?? (Array.isArray(a.command) ? a.command.at(-1) : a.command);
      if (typeof command === 'string') { add(p.call_id, 'Bash', command, a.workdir); groups.set(p.call_id, 1); }
    }
    if (/^(?:custom_tool|function)_call_output$/.test(p.type ?? '') && groups.get(p.call_id) === 1) {
      const t = outputText(p.output); const code = exitCode(t);
      c.result(p.call_id, code === null ? !/^(?:Script failed|error:|Command blocked)/im.test(t) : code === 0, t);
    }
  });
}
