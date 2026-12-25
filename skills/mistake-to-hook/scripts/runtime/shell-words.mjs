// A small POSIX-style lexer: splits a command line into simple commands and words,
// so checks do not match text inside quotes, comments or here-documents.
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!', 'time']);
const BLOCK_START = new Set(['if', 'while', 'until', 'for', 'case', 'select', '{']);
const BLOCK_END = new Set(['fi', 'done', 'esac', '}']);
const OPERATORS = ['&&', '||', ';;', '|&', ';', '|', '&', '\n', '(', ')'];
const REDIRECT = /^(?:\d*|&)(?:>>|>\||>&|<&|<<<|<>|>|<)(&?\d+|-)?/;
const WILD = /[*?[\]]/;

/** Folder after a "cd": a path relative to the start folder, an absolute one, or null when it cannot be known. */
function changeFolder(folder, words) {
  const to = words[1];
  if (
    words[0].value !== 'cd' ||
    words.length !== 2 ||
    to.dynamic ||
    !to.value ||
    to.value.startsWith('-') ||
    WILD.test(to.value) ||
    (to.quoted && to.value.startsWith('~'))
  )
    return null;
  if (/^(?:~|[\\/]|[A-Za-z]:[\\/])/.test(to.value)) return to.value;
  return folder === null ? null : folder ? `${folder}/${to.value}` : to.value;
}

/**
 * Reads commands from `start`. With `inside`, stops after the ")" that closes a substitution.
 * Every command has `words`, `redirects` and `folder` (see changeFolder; '' is the start folder).
 */
function parse(src, start, startFolder, inside) {
  const commands = [];
  const heredocs = [];
  const subshells = [];
  let i = start;
  let word = null;
  let words = [];
  let redirects = [];
  let redirecting = false; // the next word is the target of a redirect
  // Where the shell is. A "chain" is a list of commands joined by && and ||. `orElse` is the folder if the cd before "||" worked.
  let at = {
    folder: startFolder,
    chainFolder: startFolder,
    others: false,
    moved: false,
    uncertain: false,
    blocks: 0,
    before: '',
    orElse: undefined,
  };

  const ensure = () => (word ??= { value: '', glob: false, dynamic: false, quoted: false, bracket: -1, quotedWild: false });
  const quote = (text) => {
    const w = ensure();
    w.quoted = true;
    if (WILD.test(text)) w.quotedWild = true;
    w.value += text;
  };
  const endWord = () => {
    if (!word) return;
    const { value, glob, dynamic, quoted, quotedWild } = word;
    // A pattern that also holds a quoted wildcard cannot be written as one string, so it counts as unknown.
    (redirecting ? redirects : words).push({ value, glob, dynamic: dynamic || (glob && quotedWild), quoted });
    word = null;
    redirecting = false;
  };

  /** Follows "cd". The folder becomes null as soon as it depends on whether a command ran. */
  const move = (operator) => {
    const piped = operator === '|' || operator === '|&';
    if (!['cd', 'pushd', 'popd'].includes(words[0].value)) {
      at.others = true;
      return;
    }
    if (piped) return; // runs in a subshell
    if (at.blocks > 0 || ['||', '|', '|&'].includes(at.before)) {
      at.folder = null;
      return;
    }
    at.folder = changeFolder(at.folder, words);
    at.moved = true;
    if (at.others) at.uncertain = true;
  };
  const endCommand = (operator) => {
    endWord();
    const ends = [';', '\n', '&', ';;', ''].includes(operator);
    let negated = false;
    while (words.length && !words[0].quoted && KEYWORDS.has(words[0].value)) {
      if (words[0].value === '!') negated = true;
      if (BLOCK_START.has(words[0].value)) at.blocks++;
      words.shift();
    }
    if (words.length) {
      commands.push({ words, redirects, folder: at.folder });
      if (BLOCK_START.has(words[0].value)) at.blocks++;
      if (BLOCK_END.has(words[0].value)) at.blocks = Math.max(0, at.blocks - 1);
      const start = negated ? null : at.folder;
      const failed = at.orElse !== undefined;
      move(operator);
      if (negated && words[0].value === 'cd') at.folder = null; // "!" swaps what && and || mean
      if (failed) {
        // runs only if the cd did not work, so what follows can be in either folder, unless this leaves the shell
        const leaves = ends && at.before === '||' && ['exit', 'return'].includes(words[0].value);
        at.folder = leaves ? at.orElse : null;
        if (leaves) {
          at.orElse = undefined;
          at.uncertain = false;
        }
      } else if (operator === '||' && at.moved) {
        at.orElse = at.folder;
        at.folder = words[0].value === 'cd' ? start : null;
      }
    }
    if ([';', '\n', '&', ';;'].includes(operator)) {
      // "cd a &" runs in a subshell. In "cd a && x &", bash and zsh disagree about cd.
      if (operator === '&') at.folder = at.moved && at.before ? null : at.chainFolder;
      else if (at.uncertain || at.orElse !== undefined) at.folder = null;
      Object.assign(at, { chainFolder: at.folder, others: false, moved: false, uncertain: false, orElse: undefined });
      operator = '';
    }
    at.before = operator;
    words = [];
    redirects = [];
    redirecting = false;
  };

  const nested = (from) => {
    const inner = parse(src, from, at.folder, true);
    for (const c of inner.commands) commands.push({ ...c, nested: true });
    i = inner.end;
  };
  const dollar = () => {
    ensure().dynamic = true;
    if (src.startsWith('$((', i)) {
      const end = src.indexOf('))', i);
      i = end < 0 ? src.length : end + 2;
      return;
    }
    if (src.startsWith('$(', i)) {
      nested(i + 2);
      return;
    }
    if (src.startsWith('${', i)) {
      const end = src.indexOf('}', i);
      i = end < 0 ? src.length : end + 1;
      return;
    }
    i += 1;
    while (i < src.length && /[\w@*#?!$-]/.test(src[i])) {
      const one = /[@*#?!$-]/.test(src[i]);
      i++;
      if (one) break;
    }
  };
  const backquote = () => {
    const end = src.indexOf('`', i + 1);
    const to = end < 0 ? src.length : end;
    ensure().dynamic = true;
    for (const c of parse(src.slice(i + 1, to), 0, at.folder, false).commands) commands.push({ ...c, nested: true });
    i = Math.min(to + 1, src.length);
  };
  /** $'…', where a backslash also protects a quote. */
  const ansiQuote = () => {
    let j = i + 2;
    let text = '';
    while (j < src.length && src[j] !== "'") {
      if (src[j] === '\\') {
        text += { n: '\n', t: '\t', r: '\r' }[src[j + 1]] ?? src[j + 1] ?? '';
        j += 2;
      } else text += src[j++];
    }
    quote(text);
    i = j + 1;
  };
  const skipHeredocs = () => {
    for (const h of heredocs.splice(0)) {
      while (i < src.length) {
        const end = src.indexOf('\n', i);
        const line = src.slice(i, end < 0 ? src.length : end);
        i = end < 0 ? src.length : end + 1;
        if ((h.strip ? line.replace(/^\t+/, '') : line).replace(/\r$/, '') === h.tag) break;
      }
    }
  };
  /** Text of a balanced "( … )" at `i`, as in the zsh patterns *(N) and *.(js|ts). */
  const parentheses = () => {
    let depth = 0;
    let j = i;
    do {
      if (src[j] === '(') depth++;
      if (src[j] === ')') depth--;
      j++;
    } while (j < src.length && depth > 0);
    const text = src.slice(i, j);
    i = j;
    return text;
  };

  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      if (src[i + 1] === '\n') {
        i += 2;
        continue;
      }
      quote(src[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      quote(src.slice(i + 1, end < 0 ? src.length : end));
      i = end < 0 ? src.length : end + 1;
      continue;
    }
    if (c === '"') {
      quote('');
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') {
          const next = src[i + 1] ?? '';
          quote(next === '\n' ? '' : /[$`"\\]/.test(next) ? next : `\\${next}`);
          i += 2;
        } else if (src[i] === '$' && /[\w({@*#?!$]/.test(src[i + 1] ?? '')) dollar();
        else if (src[i] === '`') backquote();
        else {
          quote(src[i]);
          i++;
        }
      }
      i++;
      continue;
    }
    if (c === '$' && /[\w({@*#?!$'"]/.test(src[i + 1] ?? '')) {
      if (src[i + 1] === "'") ansiQuote();
      else if (src[i + 1] === '"') i++;
      else dollar();
      continue;
    }
    if (c === '`') {
      backquote();
      continue;
    }
    if (c === '#' && !word) {
      const end = src.indexOf('\n', i);
      i = end < 0 ? src.length : end;
      continue;
    }
    const here = c === '<' && /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\[^\n]|[^\s\\'"`&|;<>()])+)/.exec(src.slice(i, i + 200));
    if (here) {
      endWord();
      heredocs.push({ tag: here[2].replace(/'([^']*)'|"([^"]*)"|\\(.)/g, '$1$2$3'), strip: here[1] === '-' });
      i += here[0].length;
      continue;
    }
    if ((c === '<' || c === '>') && src[i + 1] === '(') {
      ensure().dynamic = true;
      nested(i + 2);
      continue;
    }
    const redirect = !word || /^\d+$/.test(word.value) || c === '<' || c === '>' ? REDIRECT.exec(src.slice(i, i + 8)) : null;
    if (redirect) {
      if (word && /^\d+$/.test(word.value)) word = null;
      else endWord();
      redirecting = redirect[1] === undefined;
      i += redirect[0].length;
      continue;
    }
    if (c === '(' && word?.glob) {
      word.value += parentheses();
      continue;
    }
    const op = '&|;\n()'.includes(c) ? OPERATORS.find((o) => src.startsWith(o, i)) : undefined;
    if (op === '\n' && !word && !words.length && at.before) {
      i++;
      skipHeredocs();
      continue;
    } // the list goes on in the next line
    if (op) {
      endCommand(op);
      i += op.length;
      if (op === '(') {
        subshells.push(at);
        at = { ...at, chainFolder: at.folder, others: false, moved: false, uncertain: false, blocks: 0, before: '', orElse: undefined };
      }
      if (op === ')') {
        if (subshells.length) {
          at = subshells.pop();
          at.others = true;
          at.before = '';
          if (at.orElse !== undefined) at.folder = null;
        } else if (inside) return { commands, end: i };
      }
      if (op === '\n') skipHeredocs();
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i++;
      continue;
    }
    const w = ensure();
    if (c === '*' || c === '?') w.glob = true;
    if (c === '[' && w.bracket < 0) w.bracket = w.value.length;
    if (c === ']' && w.bracket >= 0 && w.value.length > w.bracket + 1) w.glob = true;
    w.value += c;
    i++;
  }
  endCommand('');
  return { commands, end: i };
}

export function parseShell(source) {
  return { commands: parse(String(source ?? ''), 0, '', false).commands };
}
