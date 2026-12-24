function check(op, tools) {
  if (op.type !== 'shell' || op.shell !== 'zsh') return null;
  const { commands } = tools.shell(op.command);
  const names = commands.map((c) => c.words[0].value);
  if (names.some((n) => ['setopt', 'unsetopt', 'noglob', 'case', '[['].includes(n))) return null;
  // Commands that only read. After any other command the files on disk may be different.
  const reads = ['cd', 'ls', 'cat', 'head', 'tail', 'grep', 'rg', 'wc', 'echo', 'printf', 'pwd', 'sort', 'uniq', 'cut', 'stat', 'file', 'du', 'for', 'done', 'fi', '}', 'true', 'test', '[', 'jq', 'tr', 'nl', 'diff', 'date', 'which', 'command', 'basename', 'dirname', 'readlink', 'realpath', 'ps', 'sleep', 'export'];
  const gitReads = ['status', 'log', 'diff', 'show', 'branch', 'grep', 'rev-parse', 'ls-files', 'blame', 'remote'];
  for (const c of commands) {
    for (const w of c.words) {
      if (!w.glob || w.dynamic || /^\w+=/.test(w.value)) continue;
      const found = tools.glob(w.value, c.folder);
      if (found && found.length === 0) return `"${w.value}" matches no file, and zsh stops the whole command. Quote the pattern, or list the parent folder first.`;
    }
    if (c.redirects.some((r) => r.value !== '/dev/null')) return null; // may create a file the next pattern looks for
    const [program, ...rest] = c.words.map((w) => w.value);
    const git = program === 'git' && gitReads.includes(rest[0] === '-C' ? rest[2] : rest[0]);
    if (!git && !reads.includes(program) && !/^\w+=/.test(program)) return null;
  }
  return null;
}
