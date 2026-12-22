function check(op, tools) {
  if (op.type !== 'shell' || op.shell !== 'zsh') return null;
  const { commands } = tools.shell(op.command);
  const names = commands.map((c) => c.words[0]?.value);
  if (names.some((n) => ['cd', 'pushd', 'popd', 'setopt', 'unsetopt', 'noglob', 'case', '[['].includes(n))) return null;
  for (const c of commands) {
    for (const w of c.words) {
      if (!w.glob || w.dynamic || /^\w+=/.test(w.value)) continue;
      const found = tools.glob(w.value);
      if (found && found.length === 0) return `"${w.value}" matches no file, and zsh stops the whole command. Quote the pattern, or list the parent folder first.`;
    }
  }
  return null;
}
