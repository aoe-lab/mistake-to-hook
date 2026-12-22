function check(op, tools) {
  if (op.type !== 'shell') return null;
  for (const c of tools.shell(op.command).commands) {
    const w = c.words.map((x) => x.value);
    const gh = w.findIndex((x) => x === 'gh' || x.endsWith('/gh'));
    if (gh < 0) continue;
    const rest = w.slice(gh + 1);
    if (rest.includes('pr') && rest.includes('merge')) return 'This merges a pull request.';
    if (rest[0] === 'api' && rest.some((x) => /pulls\/\d+\/merge$/.test(x) || /mergePullRequest/.test(x))) return 'This merges a pull request.';
  }
  return null;
}
