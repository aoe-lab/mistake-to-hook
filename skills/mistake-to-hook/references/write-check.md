# Writing a check

A check is one synchronous function. It decides only whether to stop the operation; how to stop it is in the details file.

```js
function check(op, tools) {
  if (op.type !== 'shell') return null;
  for (const c of tools.shell(op.command).commands) {
    const words = c.words.map((w) => w.value);
    if (words[0] === 'git' && words[1] === 'push' && words.includes('--force')) return 'A forced push replaces the remote history.';
  }
  return null;
}
```

Return `null` to let it through, or a sentence that says what is wrong. For a mistake in how something was written, include the correct form.

**`op`**: `client`, `type` (`"shell"` or `"edit"`), `command`, `files` (`[{ path, text }]`, where `text` is only the new text), `cwd`, `shell` (`"zsh"`, `"bash"`, …, or `"unknown"`).

**`tools`**
- `exists(path)` → true or false.
- `glob(pattern)` → matching paths, or `null` if it cannot tell. Treat `null` as "let it through".
- `shell(command)` → `{ commands: [{ words: [{ value, glob, dynamic, quoted }], nested? }] }`. Use this instead of splitting text: `echo "git push --force"` must not match. `glob` means an unquoted pattern, `dynamic` means the value holds a variable or substitution.

Nothing else exists: no modules, `process`, timers, promises or network. The script is refused if its code uses such names, `constructor`, `prototype`, or property names built from strings.

Keep it narrow. When unsure, return `null`. Consider several commands in one line, options in another order, `VAR=x cmd`, a full path to the program, and other ways to the same result, such as `gh api` for `gh pr merge`.

## Details file

Write both files in the `work` folder.

```json
{
  "id": "force-push",
  "title": "Forced push",
  "problem": "The agent pushed with --force although the user had said not to.",
  "mode": "ask",
  "kind": "unauthorized",
  "words": ["force", "push", "强制推送"],
  "clients": ["claude", "codex"],
  "types": ["shell"],
  "known": ["o12", "o340"],
  "errorPattern": null,
  "examples": [
    { "expect": "hit", "op": { "client": "claude", "type": "shell", "command": "git push --force" }, "files": [] },
    { "expect": "pass", "op": { "client": "claude", "type": "shell", "command": "git push" }, "files": [] }
  ]
}
```

- `mode`: `deny`, `ask` or `note`, as the user chose.
- `kind`: `syntax` when the agent should correct the command and retry; `unauthorized` when it must stop and leave it to the user.
- `words`: for `unauthorized`, words that find what the user said about it, in every language they use.
- `known`: ids of all past occurrences from the report.
- `errorPattern`: a pattern found in the error text of this mistake, or `null`. The replay uses it to find occurrences you did not list.
- `examples`: at least one `hit` and one `pass`. `files` lists the files assumed to exist. Set `op.shell` when the shell matters.

Run `m2h draft --run <run> --file <details.json> --source <check.js>`. If it reports reasons, fix them and run it again; each refusal uses one of the two revisions.
