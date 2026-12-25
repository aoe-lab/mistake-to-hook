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

**`op`**: `client`, `type` (`"shell"` or `"edit"`), `command`, `files` (`[{ path, text }]`, where `text` is only the new text), `cwd`, `shell` (`"zsh"`, `"bash"`, `"powershell"`, …, or `"unknown"`).

**`tools`**
- `exists(path, folder?)` → true or false, or `null` if it cannot tell.
- `glob(pattern, folder?)` → matching paths, or `null` if it cannot tell. Treat `null` as "let it through".
- `shell(command)` → `{ commands: [{ words: [{ value, glob, dynamic, quoted }], redirects, folder, nested? }] }`. Use this instead of splitting text: `echo "git push --force"` must not match. `glob` means an unquoted pattern, `folder` is where that command runs after any earlier `cd`; pass it to `exists` and `glob`. It is `null` when it cannot be known, and then they return `null` too; so does `glob` when that folder does not exist. `dynamic` means the value holds a variable or substitution. `redirects` lists the files after `>` or `<`. Leading keywords such as `if`, `then`, `!` and `{` are removed; `VAR=x`, `sudo` and `env` are not.

Nothing else exists: no modules, `process`, timers, promises or network. The script is refused if its code uses such names, `constructor` or `prototype`. This is only a first filter for obvious cases; the reviewer still has to read the code.

Keep it narrow. When unsure, return `null`. Do not give up on a whole line because of one command in it: agents often start with `cd folder &&`. An earlier command in the same line may create the files you look for, so judge a pattern only when everything before it just reads. Consider several commands in one line, options in another order, `VAR=x cmd`, a full path to the program, and other ways to the same result, such as `gh api` for `gh pr merge`.

## Code review

When the script and its examples are written, and before `m2h draft`, have the code reviewed. Problems fixed now cost no revision.

- If the client has a code review skill or command that can review a file you name, use it. Otherwise start a fresh subagent, or a separate session as in the table in `references/review.md`. It must not be the session that wrote the check, nor the reviewer of the safety and effect reviews.
- One review may cover all checks of this round.
- Give it the script, the details file and this file, and this task:

> Review the check scripts in <files>. They run before every operation of an AI coding agent. <write-check.md> describes the interface they use. Only read: do not run the scripts or any command in them, and change nothing. Look for: normal commands that would be refused; common forms of the mistake that would be missed; input that makes the script throw or run long; examples that do not test what they claim; a refusal text that is wrong or does not say what to do instead. Give a concrete command or edit for each problem. Leave out matters of style. Reply with JSON only: [{"file": "…", "problem": "…", "input": "…", "fix": "…"}], or [] if there is nothing to fix.

Check each problem against the script yourself. Fix what can happen in this user's work, and add the reported input to `examples`. Keep the check small: do not add code for rare forms, but record them with the result `not covered`, so that the user sees them. Only if you changed the logic a lot, have it reviewed once more. Two rounds are the limit. Then record the result in the details file as `codeReview`. If no separate review is possible, use `"by": "none"` with a `reason`; the user will see it.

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
  "codeReview": {
    "by": "subagent",
    "findings": [{ "problem": "git -C dir push --force was missed", "result": "fixed" }]
  },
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
- `codeReview`: who reviewed the code, and for each finding what became of it: `fixed`, or why it was not changed.
- `examples`: at least one `hit` and one `pass`. `files` lists the files assumed to exist. A folder exists when a file in it is listed, or when it is listed itself: for `cd sub && ls foo*`, write `"sub/other"`, or `"sub"` for an empty folder. Set `op.shell` when the shell matters.

Run `m2h draft --run <run> --file <details.json> --source <check.js>`. If it reports reasons, fix them and run it again; each refusal uses one of the two revisions.
