// Turns each client's tool call into one shape, shared by history reading and live interception.
/** The tools a check can judge. The entries in the clients are built from this list. */
export const TOOLS = {
  claude: ['Bash', 'PowerShell', 'Write', 'Edit', 'NotebookEdit'],
  codex: ['Bash', 'apply_patch'],
  antigravity: ['run_command', 'write_file', 'edit_file'],
  pi: ['bash', 'powershell', 'write', 'edit'],
};

const file = (p, text) => ({ path: String(p ?? ''), text: String(text ?? '') });

export function parsePatch(patch) {
  const files = [];
  let current = null;
  for (const line of String(patch).split(/\r?\n/)) {
    const m = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (m) {
      current = { path: m[2].trim(), text: '' };
      files.push(current);
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move) {
      current = { path: move[1].trim(), text: '' };
      files.push(current);
      continue;
    }
    if (current && line.startsWith('+')) current.text += `${line.slice(1)}\n`;
  }
  return files;
}

/** Returns { type, command, files, shell? } or null when the tool is neither a shell call nor a file edit. */
export function fromTool(client, name, input) {
  if (!TOOLS[client]?.includes(name)) return null;
  const i = input ?? {};
  const shell = (command) =>
    typeof command === 'string'
      ? { type: 'shell', command, files: [], ...(/^powershell$/i.test(name) ? { shell: 'powershell' } : {}) }
      : null;
  const edit = (files) => ({ type: 'edit', command: '', files });
  if (client === 'claude') {
    if (name === 'Bash' || name === 'PowerShell') return shell(i.command);
    if (name === 'Write') return edit([file(i.file_path, i.content)]);
    if (name === 'Edit') return edit([file(i.file_path, i.new_string)]);
    if (name === 'NotebookEdit') return edit([file(i.notebook_path, i.new_source)]);
  }
  if (client === 'codex') {
    if (name === 'Bash') return shell(i.command);
    if (name === 'apply_patch') return edit(parsePatch(i.command ?? ''));
  }
  if (client === 'pi') {
    if (name === 'bash' || name === 'powershell') return shell(i.command);
    if (name === 'write') return edit([file(i.path, i.content)]);
    if (name === 'edit')
      return edit([file(i.path, (Array.isArray(i.edits) ? i.edits : []).map((e) => e?.newText ?? '').join('\n') || i.newText)]);
  }
  if (client === 'antigravity') {
    if (name === 'run_command') return shell(i.CommandLine);
    if (name === 'write_file') return edit([file(i.Path, i.Content)]);
    if (name === 'edit_file') return edit([file(i.Path, i.Replacement)]);
  }
  return null;
}

export function shellOf(client, env = process.env) {
  if (client === 'pi') return 'bash';
  if (client === 'antigravity' || !env.SHELL) return 'unknown';
  return env.SHELL.split(/[\\/]/)
    .pop()
    .replace(/\.exe$/i, '');
}

/** The only fields a check may see: all of them are known before the operation runs. */
export function toCheckInput(op) {
  return {
    client: op.client,
    type: op.type,
    command: op.command ?? '',
    files: (op.files ?? []).map((f) => ({ path: f.path, text: f.text })),
    cwd: op.cwd ?? '',
    shell: op.shell ?? 'unknown',
  };
}
