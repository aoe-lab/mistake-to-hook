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
    if (c !== '\\') {
      value += c;
      continue;
    }
    const e = src[++j];
    if (e === '\r' && src[j + 1] === '\n') {
      j++;
      continue;
    }
    if (e === 'x' || e === 'u') {
      const m = (e === 'x' ? /^[0-9a-f]{2}/i : /^(?:\{([0-9a-f]{1,6})\}|[0-9a-f]{4})/i).exec(src.slice(j + 1, j + 9));
      const code = m ? parseInt(m[1] ?? m[0], 16) : Infinity;
      if (code > 0x10ffff) return null; // not a valid literal
      value += String.fromCodePoint(code);
      j += m[0].length;
    } else if (e !== '\n') value += ESCAPES[e] ?? e; // a backslash before a line break joins the lines
  }
  return null;
}

/** Text of the call's arguments from `at` to its closing parenthesis, with string contents blanked except for quoted keys. */
function callArguments(src, at) {
  let out = '';
  let depth = 1;
  let i = at;
  while (i < src.length && depth > 0) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      let e = i + 1;
      while (e < src.length && src[e] !== c) e += src[e] === '\\' ? 2 : 1;
      const text = src.slice(i, e + 1);
      out += /^\s*:/.test(src.slice(e + 1, e + 20)) ? text : `${c}${' '.repeat(Math.max(0, text.length - 2))}${c}`.slice(0, text.length);
      i = e + 1;
      continue;
    }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    out += c;
    i++;
  }
  return out;
}

/** The script with comments and the contents of strings blanked, so that only real code is searched. Keeps every position. */
function codeOnly(src) {
  let out = '';
  let i = 0;
  let last = '';
  const open = []; // for each "${" that is open: how many braces are open in it
  const keep = (n) => {
    out += src.slice(i, i + n);
    last = src[i + n - 1] ?? last;
    i += n;
  };
  const blank = (end) => {
    out += src.slice(i, end).replace(/[^\n]/g, ' ');
    i = Math.min(end, src.length);
  };
  const template = () => {
    let e = i;
    while (e < src.length && src[e] !== '`' && !src.startsWith('${', e)) e += src[e] === '\\' ? 2 : 1;
    blank(e);
    if (src[i] === '$') {
      keep(2);
      open.push(0);
    } else keep(1);
  };
  while (i < src.length) {
    const c = src[i];
    if (src.startsWith('//', i)) {
      const e = src.indexOf('\n', i);
      blank(e < 0 ? src.length : e);
      continue;
    }
    if (src.startsWith('/*', i)) {
      const e = src.indexOf('*/', i + 2);
      blank(e < 0 ? src.length : e + 2);
      continue;
    }
    if (c === '"' || c === "'") {
      let e = i + 1;
      while (e < src.length && src[e] !== c && src[e] !== '\n') e += src[e] !== '\\' ? 1 : src.startsWith('\r\n', e + 1) ? 3 : 2;
      keep(1);
      if (src[e] === c) {
        blank(e);
        keep(1);
      }
      continue;
    } // without an end in its line it is no string
    if (c === '`') {
      keep(1);
      template();
      continue;
    }
    // A slash where a value is expected starts a pattern, which may hold quotes.
    const pattern =
      c === '/' &&
      (last === '' ||
        '(,=:[!&|?{};+<>~^%*'.includes(last) ||
        /(?<![\w$]|\.\s*)(?:return|typeof|case|in|await|void|delete)\s*$/.test(out.slice(-20))) &&
      /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//.exec(src.slice(i, i + 2000));
    if (pattern) {
      keep(1);
      blank(i + pattern[0].length - 2);
      keep(1);
      continue;
    }
    if (open.length && c === '{') open[open.length - 1]++;
    if (open.length && c === '}' && open[open.length - 1]-- === 0) {
      open.pop();
      keep(1);
      template();
      continue;
    }
    if (/\s/.test(c)) {
      out += c;
      i++;
    } else keep(1);
  }
  return out;
}

/** Finds the calls written inside a code-mode script. A value that is not a plain literal counts as unparsed. */
export function parseCodeMode(src) {
  const calls = [];
  let unparsed = 0;
  for (const m of codeOnly(src).matchAll(/\btools\.(exec_command|apply_patch)\s*\(\s*/g)) {
    const at = m.index + m[0].length;
    const own = callArguments(src, at);
    const field = (name) => {
      const k = new RegExp(`(?:^|[{,\\s])["']?${name}["']?\\s*:\\s*`).exec(own);
      return k ? readLiteral(src, at + k.index + k[0].length) : undefined;
    };
    const lit =
      m[1] === 'apply_patch' && src[at] !== '{' ? readLiteral(src, at) : field(m[1] === 'apply_patch' ? '(?:input|patch|command)' : 'cmd');
    const whole = (l) => l !== null && l !== undefined && /^[,})]/.test(src.slice(l.end, l.end + 20).trimStart());
    // A folder that cannot be read counts too: the operation could belong to a project the user leaves out.
    const dir = m[1] === 'exec_command' ? field('workdir') : undefined;
    if (!whole(lit) || (dir !== undefined && !whole(dir)) || (m[1] === 'exec_command' && /[{,]\s*workdir\s*[,}]/.test(own))) {
      unparsed++;
      continue;
    }
    calls.push({ tool: m[1] === 'apply_patch' ? 'apply_patch' : 'Bash', command: lit.value, workdir: dir?.value });
  }
  return { calls, unparsed };
}

const outputText = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => x?.text ?? '').join('\n') : JSON.stringify(v ?? ''));
const exitCode = (t) => {
  const m = /"exit_code"\s*:\s*(-?\d+)|(?:exited with|exit) code:?\s*(-?\d+)/i.exec(t);
  return m ? Number(m[1] ?? m[2]) : null;
};

export async function read(file, c) {
  let session = path.basename(file, '.jsonl');
  let cwd = '';
  let version;
  const groups = new Map();
  await eachLine(file, c, /"session_meta"|"turn_context"|"response_item"/, (o, n) => {
    const p = o.payload ?? {};
    if (!['session_meta', 'turn_context', 'response_item'].includes(o.type)) return;
    c.known++;
    if (o.type === 'session_meta') {
      session = p.id ?? session;
      version = p.cli_version ?? version;
    }
    if (p.cwd) {
      cwd = p.cwd;
      c.start(session, cwd, o.type === 'session_meta');
    }
    const base = { session, project: cwd, cwd, time: timeOf(o.timestamp), line: n, version };
    const text = userText('codex', o);
    if (text) c.addMessage({ ...base, text });
    const add = (id, name, command, dir) => {
      const t = fromTool('codex', name, { command });
      if (t) c.addOp({ ...base, ...t, cwd: dir ? path.resolve(cwd || '/', dir) : cwd, id, shell: shellOf('codex') });
    };
    if (p.type === 'custom_tool_call') {
      if (p.name === 'apply_patch') {
        add(p.call_id, 'apply_patch', p.input);
        groups.set(p.call_id, 1);
      } else {
        const { calls, unparsed } = parseCodeMode(String(p.input ?? ''));
        c.stats.unparsed += unparsed;
        groups.set(p.call_id, calls.length + unparsed);
        calls.forEach((k, i) => add(calls.length + unparsed === 1 ? p.call_id : `${p.call_id}#${i}`, k.tool, k.command, k.workdir));
      }
    }
    if (p.type === 'function_call' && ['exec_command', 'shell', 'shell_command'].includes(p.name)) {
      let a = {};
      try {
        a = JSON.parse(p.arguments);
      } catch {
        c.stats.unparsed++;
      }
      const command = a.cmd ?? (Array.isArray(a.command) ? a.command.at(-1) : a.command);
      if (typeof command === 'string') {
        add(p.call_id, 'Bash', command, a.workdir);
        groups.set(p.call_id, 1);
      }
    }
    if (/^(?:custom_tool|function)_call_output$/.test(p.type ?? '') && groups.get(p.call_id) === 1) {
      const t = outputText(p.output);
      const code = exitCode(t);
      c.result(
        p.call_id,
        p.output === undefined ? null : code === null ? !/^(?:Script failed|error:|Command blocked)/im.test(t) : code === 0,
        t,
      );
    }
  });
}
