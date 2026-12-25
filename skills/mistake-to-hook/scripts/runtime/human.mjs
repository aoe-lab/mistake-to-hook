// Text that a client, or another agent, puts into the "user" role.
const INJECTED = [
  /^<(?:task-notification|system-reminder|command-|local-command|bash-|environment_context|user_instructions|permissions|instructions|skill|turn_aborted|subagent|collaboration|ide_)/i,
  /^# AGENTS\.md/,
  /^Caveat: The messages below/,
  /^This session is being continued/,
  /^Base directory for this skill:/,
  /^\[Request interrupted/,
  /^\[[^\]\n]{0,300}sent this message, not the user\.?\]/,
  /^\[[^\]\n]{0,300}scheduled task/i,
  /^Delegated task node:/,
  /^Update on pull request #\d+/,
];

export function isHumanText(text) {
  const t = String(text ?? '').trim();
  return t !== '' && !INJECTED.some((re) => re.test(t));
}

/** Text blocks a person wrote; blocks added by the client are left out one by one. */
export function humanText(content) {
  const blocks =
    typeof content === 'string'
      ? [content]
      : (Array.isArray(content) ? content : []).filter((b) => b && ['text', 'input_text'].includes(b.type)).map((b) => b.text);
  return blocks.filter(isHumanText).join('\n').trim() || null;
}

export function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && ['text', 'input_text', 'output_text'].includes(b.type))
    .map((b) => b.text ?? '')
    .join('\n');
}
