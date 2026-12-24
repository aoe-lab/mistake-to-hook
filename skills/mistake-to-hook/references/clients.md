# What each client can do

| | Claude Code | Codex | Antigravity CLI | pi |
|---|---|---|---|---|
| Refuse | yes | yes | yes | yes |
| Ask | yes | no, refuses instead | yes | yes; refuses when it has no interface |
| Only note | yes | yes | no, has no effect | yes |
| Shell | the user's default shell | the user's default shell | unknown | bash |
| Extra step | trust the folder for project level | trust the entry in `/hooks`; trust the project for project level | trust the folder for project level | `/reload`; trust the project for project level |

- Do not offer a check to a client where the mistake cannot happen. Example: zsh stops on a pattern without matches and bash does not, so that check is not for pi.
- At user level, Antigravity shares hooks between its CLI, IDE and desktop app.
- At project level the files can be committed and then apply to everyone who trusts the project. Do not commit them for the user.
- If a check breaks or takes too long, the operation goes ahead and the user sees a message.
- These hooks prevent accidents. They do not stop someone who wants to get around them.
- Antigravity support follows its documentation and was not tested with the real client.
