function check(op, tools) {
  if (op.type !== 'shell') return null;
  for (const c of tools.shell(op.command).commands) {
    const w = c.words.map((x) => x.value);
    while (w.length && (/^\w+=/.test(w[0]) || ['sudo', 'env', 'command', 'exec', 'nohup'].includes(w[0]))) w.shift();
    if (w[0] !== 'gh' && !w[0]?.endsWith('/gh')) continue;
    const rest = w.slice(1);
    const names = rest.filter((x, i) => !x.startsWith('-') && !['-R', '--repo'].includes(rest[i - 1]));
    if (names[0] === 'pr' && names[1] === 'merge') return 'This merges a pull request.';
    if (names[0] === 'api' && rest.some((x) => /pulls\/\d+\/merge$/.test(x) || /mergePullRequest/.test(x))) return 'This merges a pull request.';
  }
  return null;
}
