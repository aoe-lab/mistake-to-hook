# Mistake to Hook

[简体中文](README.zh-CN.md)

Your AI coding agent keeps making the same mistakes, and rules in `CLAUDE.md` or `AGENTS.md` do not always stop it. This skill reads your past sessions, shows which mistakes keep coming back, and turns the ones you pick into hooks that stop them before they run.

It works with Claude Code, Codex, Antigravity CLI and pi, on macOS and Windows.

Two examples:

- `ls foo*` in zsh when nothing matches: refused, and the agent is told how to write it.
- `gh pr merge`: you are asked first, and shown what you last said about merging. Codex cannot ask, so it refuses.

## Quick start

Copy this into Claude Code, Codex, Antigravity CLI or pi. The agent installs the skill and starts it.

```text
Install the mistake-to-hook skill and start it.

1. Run `node --version`. If Node.js is missing or older than 22, tell me how to install it and stop.
2. Run `npx -y skills add aoe-lab/mistake-to-hook -g -y -a claude-code -a codex -a antigravity-cli -a pi`. If it fails, show me the error and stop.
3. Read all of `~/.agents/skills/mistake-to-hook/SKILL.md`. If it is not there, use the folder the installer printed.
4. Follow that file to find the mistakes you kept making in my sessions of the last 7 days.

Wait for my answer every time the skill tells you to stop. Do not install any hook until I have seen its code and agreed.
```

Your client may ask you to allow the commands and network access. The skill reads your sessions and installs code, so you may want to [read it](skills/mistake-to-hook/SKILL.md) first.

### Install it yourself

You need Node.js 22 or later.

```sh
npx skills add aoe-lab/mistake-to-hook -g -a claude-code -a codex -a antigravity-cli -a pi
```

Then say this in your client:

> Use mistake-to-hook: find the mistakes you kept making in the last 30 days and turn them into hooks.

Without a number of days, it reads the last 7.

## What happens next

It stops for you three times:

1. **Before a model reads session text**: the script has scanned your sessions on your computer and saved a masked copy in `~/.mistake-to-hook`. You see how much text there is per client and project, and can leave some out. The model has already seen this list of project folders and counts, but no text from the sessions. Leaving out a folder also leaves out every project below it. What you leave out is deleted from the copy before the model reads anything.
2. **After the report**: you choose what to stop, where, in which clients, and how.
3. **Before installing**: you see the full code, the test results against your own history, and every file that will change.

Later, ask it to list, disable or uninstall your hooks.

## How it works

| Step | Uses tokens |
|---|---|
| Read sessions of the last 7 days, remove duplicates, mask secrets | no |
| Find repeated errors and your corrections | no |
| Read the selected text and write the report | **yes**, up to 100,000 characters per batch; more only if you ask |
| Write a small check for each mistake you chose | **yes** |
| Have the code reviewed and fix what is found | **yes** |
| Check in a separate session that the code is safe, before it runs | **yes** |
| Replay it against past operations, without executing them | no |
| Review the results in the same separate session | **yes** |
| Install, and check every later operation | no |

Calling the script and reading its short answers also uses a few tokens. The skill's description is loaded in every session.

Checks are plain functions in `~/.mistake-to-hook/checks`, or in the project's `.mistake-to-hook/checks`. A check that is edited after you approved it stops running until it is reviewed again. With five checks installed, one hook run took about 55 ms on an Apple silicon Mac.

## Your data

- The scripts never use the network.
- The text you agree to share goes to the model provider of the client you are using. Known secret formats are masked, but masking can miss some.
- Reports, drafts, backups and ignored suggestions stay in `~/.mistake-to-hook`. Copied session text, working files and review material are deleted by the first scan after 7 days. Reports and drafts keep the short examples in them until you delete them.

## What each client supports

| | Claude Code | Codex | Antigravity CLI | pi |
|---|---|---|---|---|
| Refuse | yes | yes | yes | yes |
| Ask you first | yes | no, refuses | yes, but not when it skips permission prompts | yes |
| Only note | yes | yes | no | yes |
| After installing | nothing | trust the hook in `/hooks` | nothing | `/reload` |

At project level, every client must also trust the project.

**Not tested with the real program:** every client on Windows. In Antigravity CLI 1.6.4 a project's hooks start and receive the command, but refusing and asking in an interactive session are not confirmed yet. On Linux, the automated tests pass and user-level hooks stop real operations in Claude Code; Codex finds the skill there, but its hooks are not tested on Linux yet. Also not confirmed in real sessions: stopping `gh pr merge` in Claude Code and Codex, and loading user-level hooks in Codex and pi.

## Limits

- Hooks prevent accidents. They do not stop someone who wants to get around them, and the checks are not isolated from your computer; the reviews and your own reading are the protection.
- If a check fails or takes too long, the operation goes ahead and you see a message. In pi, checks run inside pi itself, so one that uses too much memory affects pi.
- The script makes sure that the reviews happen in order and are about the current version. That the reviewer really is a separate session depends on your agent.
- User-level hooks remember where Node.js is. If you use a version manager such as nvm and remove that version, the checks stop running; ask your agent to install them again.
- A later version of your client may already have fixed a mistake. The report says when each one last happened and on which version, but pi and Antigravity CLI do not record their version.
- Mistakes that need judgement, such as misreading a requirement, are only reported.
- Corrections are never dropped by a keyword filter; keywords only decide what is read first. In the 44 labelled samples in this repository, 27 are read first and 17 may come in a later batch.
- If your client runs in a sandbox, it may have to ask you for access to other clients' session folders and `~/.mistake-to-hook`.
- Once a project's `.mistake-to-hook/` is committed, it runs on the computer of everyone who trusts the project. Review changes to it as code.

## Uninstall

1. Tell your client: "Uninstall all mistake-to-hook hooks." Do the same in each project that uses them. Your other hooks stay; Codex may ask you to trust hooks listed after the removed one again.
2. `npx skills remove mistake-to-hook -g`
3. Delete `~/.mistake-to-hook` if you do not want the reports and backups.

## Development

```sh
npm test
```

There are no dependencies and no build. [Measured client behaviour](docs/client-capabilities.md) and [requirements](docs/requirements/mistake-to-hook.md) are in Chinese.

MIT
