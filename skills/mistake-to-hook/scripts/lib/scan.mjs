// First filter before the independent review: looks for names a check has no reason to use. It is not a barrier:
// a name can be built from parts. What keeps a check inside is the empty context in runtime/engine.mjs.
const BANNED = [
  'import',
  'require',
  'process',
  'eval',
  'Function',
  'globalThis',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'Buffer',
  'module',
  'exports',
  'setTimeout',
  'setInterval',
  '__tools',
  'async',
  'await',
];
const PROPERTIES = ['constructor', '__proto__', 'prototype'];
const REGEX_BEFORE = /(?:^|[=(,;:!&|?{}[+\-*%~^<>]|\b(?:return|typeof|case|in|of|do|else))\s*$/;

/** Splits source into code (string, regex and comment contents blanked) and the literal texts. */
export function splitSource(source) {
  const src = String(source);
  let code = '';
  let broken = false;
  const literals = [];
  const templates = [];
  let i = 0;
  const literal = (end, open, close) => {
    literals.push(src.slice(i + open.length, end));
    code += `${open}${close}`;
    i = Math.min(end + close.length, src.length);
  };
  const template = () => {
    // at the character after "`" or after "}" that closes a substitution
    const start = i;
    while (i < src.length) {
      if (src[i] === '\\') {
        i += 2;
        continue;
      }
      if (src[i] === '`') {
        literals.push(src.slice(start, i));
        code += '`';
        i++;
        return;
      }
      if (src.startsWith('${', i)) {
        literals.push(src.slice(start, i));
        code += '${';
        i += 2;
        templates.push(0);
        return;
      }
      i++;
    }
  };
  while (i < src.length) {
    const c = src[i];
    if (src.startsWith('//', i)) {
      const e = src.indexOf('\n', i);
      i = e < 0 ? src.length : e;
      continue;
    }
    if (src.startsWith('/*', i)) {
      const e = src.indexOf('*/', i + 2);
      i = e < 0 ? src.length : e + 2;
      code += ' ';
      continue;
    }
    if (c === '"' || c === "'") {
      let e = i + 1;
      while (e < src.length && src[e] !== c) e += src[e] === '\\' ? 2 : 1;
      if (/(?<!\\)\n/.test(src.slice(i, e).replaceAll('\r\n', '\n'))) broken = true;
      literal(e, c, c);
      continue;
    }
    if (c === '`') {
      code += '`';
      i++;
      template();
      continue;
    }
    if (c === '/' && REGEX_BEFORE.test(code) && !/(?:\+\+|--)\s*$/.test(code)) {
      let e = i + 1;
      let set = false;
      while (e < src.length && src[e] !== '\n' && (set || src[e] !== '/')) {
        if (src[e] === '\\') e++;
        else if (src[e] === '[') set = true;
        else if (src[e] === ']') set = false;
        e++;
      }
      literal(e, '/', '/');
      continue;
    }
    if (templates.length) {
      if (c === '{') templates[templates.length - 1]++;
      if (c === '}') {
        if (templates.at(-1) === 0) {
          templates.pop();
          code += '}';
          i++;
          template();
          continue;
        }
        templates[templates.length - 1]--;
      }
    }
    code += c;
    i++;
  }
  return { code, literals, broken };
}

/** Returns { ok, blocked, mentioned }: blocked items send the check back, mentioned ones are shown to the reviewer. */
export function scanCheck(source) {
  const { code, literals, broken } = splitSource(source);
  const blocked = [];
  if (broken) blocked.push('text that runs over the end of a line');
  if (/<!--|^\s*-->/m.test(source)) blocked.push('HTML comment');
  // These end a line for JavaScript, or reorder text on screen, without showing it.
  if (/[\u2028\u2029\u202a-\u202e\u2066-\u2069]|\r(?!\n)/.test(source)) blocked.push('invisible control character');
  if (/\\u/.test(code)) blocked.push('escaped identifier');
  for (const w of [...BANNED, ...PROPERTIES]) if (new RegExp(`(?<![\\w$])${w.replace('$', '\\$')}(?![\\w$])`).test(code)) blocked.push(w);
  for (const m of source.matchAll(/\[\s*(['"`])((?:\\.|(?!\1).)*)\1\s*\]/g))
    if (PROPERTIES.includes(m[2]) || /\\/.test(m[2])) blocked.push(`["${m[2]}"]`);
  if (!/(?:function\s+check\s*\(|(?:const|let|var)\s+check\s*=)/.test(code)) blocked.push('no check function');
  const text = literals.join('\n');
  const mentioned = [...BANNED, ...PROPERTIES].filter((w) => new RegExp(`(?<![\\w$])${w}(?![\\w$])`).test(text));
  return { ok: blocked.length === 0, blocked: [...new Set(blocked)], mentioned };
}
