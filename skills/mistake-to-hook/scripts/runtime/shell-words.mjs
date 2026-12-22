// A small POSIX-style lexer: splits a command line into simple commands and words,
// so checks do not match text inside quotes, comments or here-documents.
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '!', 'time']);
const OPERATORS = ['&&', '||', ';;', '|&', ';', '|', '&', '\n', '(', ')'];

/** Folder after a "cd": a path relative to the start folder, an absolute one, or null when it cannot be known. */
function changeFolder(folder, words) {
  const to = words[1];
  if (words[0].value !== 'cd' || words.length !== 2 || to.dynamic || !to.value || to.value.startsWith('-') || /[*?[\]]/.test(to.value) || (to.quoted && to.value.startsWith('~'))) return null;
  if (/^(?:~|[\\/]|[A-Za-z]:[\\/])/.test(to.value)) return to.value;
  return folder === null ? null : folder ? `${folder}/${to.value}` : to.value;
}

/** Every command carries `folder`: where it runs, as described at changeFolder; '' is the start folder. */
export function parseShell(source, startFolder = '') {
  const src = String(source ?? '');
  const commands = [];
  let words = [];
  let word = null;
  let i = 0;
  const heredocs = [];
  let folder = startFolder;
  let alternative = false; // the command follows "||", so it may not run
  const outer = [];
  const ensure = () => (word ??= { value: '', glob: false, dynamic: false, quoted: false });
  const endWord = () => { if (word) { words.push(word); word = null; } };
  const endCommand = () => { endWord(); while (words.length && !words[0].quoted && KEYWORDS.has(words[0].value)) words.shift(); if (words.length) {
    commands.push({ words, folder });
    if (['cd', 'pushd', 'popd'].includes(words[0].value)) folder = alternative ? null : changeFolder(folder, words);
  } words = []; };
  const nested = (text) => { for (const c of parseShell(text, folder).commands) commands.push({ ...c, nested: true }); };
  const substitution = () => { // at "$("; returns the inner text and moves past the closing parenthesis
    let depth = 1; let j = i + 2; let q = '';
    for (; j < src.length && depth > 0; j++) {
      const c = src[j];
      if (q) { if (c === '\\' && q === '"') j++; else if (c === q) q = ''; } else if (c === '\\') j++;
      else if (c === "'" || c === '"') q = c; else if (c === '(') depth++; else if (c === ')') depth--;
    }
    const inner = src.slice(i + 2, depth === 0 ? j - 1 : j);
    i = j;
    return inner;
  };
  const dollar = () => {
    ensure().dynamic = true;
    if (src.startsWith('$((', i)) { const end = src.indexOf('))', i); i = end < 0 ? src.length : end + 2; return; }
    if (src.startsWith('$(', i)) { nested(substitution()); return; }
    if (src.startsWith('${', i)) { const end = src.indexOf('}', i); i = end < 0 ? src.length : end + 1; return; }
    i += 1;
    while (i < src.length && /[\w@*#?!$-]/.test(src[i])) { const one = /[@*#?!$-]/.test(src[i]); i++; if (one) break; }
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') { if (src[i + 1] === '\n') { i += 2; continue; } const w = ensure(); w.value += src[i + 1] ?? ''; w.quoted = true; i += 2; continue; }
    if (c === "'") { const end = src.indexOf("'", i + 1); const w = ensure(); w.quoted = true; w.value += src.slice(i + 1, end < 0 ? src.length : end); i = end < 0 ? src.length : end + 1; continue; }
    if (c === '"') {
      const w = ensure(); w.quoted = true; i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') { w.value += src[i + 1] ?? ''; i += 2; } else if (src[i] === '$' && /[\w({@*#?!$]/.test(src[i + 1] ?? '')) dollar(); else if (src[i] === '`') { w.dynamic = true; w.value += '`'; i++; } else { w.value += src[i]; i++; }
      }
      i++; continue;
    }
    if (c === '$' && /[\w({@*#?!$'"]/.test(src[i + 1] ?? '')) { if (/['"]/.test(src[i + 1])) i++; else dollar(); continue; }
    if (c === '`') { const end = src.indexOf('`', i + 1); ensure().dynamic = true; nested(src.slice(i + 1, end < 0 ? src.length : end)); i = end < 0 ? src.length : end + 1; continue; }
    if (c === '#' && !word) { const end = src.indexOf('\n', i); i = end < 0 ? src.length : end; continue; }
    const here = /^<<(-?)[ \t]*(['"]?)([\w.-]+)\2/.exec(src.slice(i, i + 80));
    if (here && src[i + 2] !== '<') { endWord(); heredocs.push({ tag: here[3], strip: here[1] === '-' }); i += here[0].length; continue; }
    const redirect = /^(?:\d*|&)(?:>>|>\||>&|<&|<<<|<>|>|<)(?:&?\d+|-)?/.exec(!word || /^\d+$/.test(word.value) ? src.slice(i, i + 8) : (/[<>]/.test(c) ? src.slice(i, i + 8) : ''));
    if (redirect && redirect[0] && /[<>]/.test(redirect[0])) {
      if (word && /^\d+$/.test(word.value)) word = null; else endWord();
      if ((src[i] === '<' || src[i] === '>') && src[i + 1] === '(') { i += 1; const w = ensure(); w.dynamic = true; i -= 1; nested(substitution()); continue; }
      i += redirect[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (op) {
      endCommand(); i += op.length; alternative = op === '||';
      if (op === '(') outer.push(folder);
      if (op === ')' && outer.length) folder = outer.pop();
      if (op === '\n') {
        for (const h of heredocs.splice(0)) {
          while (i < src.length) {
            const end = src.indexOf('\n', i); const line = src.slice(i, end < 0 ? src.length : end); i = end < 0 ? src.length : end + 1;
            if ((h.strip ? line.replace(/^\t+/, '') : line) === h.tag) break;
          }
        }
      }
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
    const w = ensure(); if (c === '*' || c === '?' || c === '[') w.glob = true; w.value += c; i++;
  }
  endCommand();
  return { commands };
}
