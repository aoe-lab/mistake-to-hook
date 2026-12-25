# 各客户端的 hook 能力

日期：2026-12-22。系统：macOS 27.3，Node.js 26.7.0。

测试用的 hook 只拦带有特定标记的 `echo` 命令。Claude Code、Codex 和 pi 的结果来自真实运行；Antigravity CLI 实测了拦住操作、hook 的启动目录、输入和跳过权限时的表现，其余只依据[官方文档](https://antigravity.google/docs/hooks)。

## 结果

| 行为 | Claude Code 2.1.356 | Codex 0.179.0 | pi 1.11.0 | Antigravity CLI（文档，标明实测的除外） |
|---|---|---|---|---|
| 直接拒绝 | 命令没有执行，AI 看到原因 | 同左 | 同左 | `deny` |
| 弹确认 | 弹出，并显示原因；跳过权限的模式下只测了没有界面的情况，结果是拒绝 | **不支持，命令照样执行** | `ctx.ui.confirm` 有效；允许和拒绝都符合预期 | `force_ask` |
| 没有界面时弹确认 | 按拒绝处理 | 不适用 | `ctx.hasUI` 为假，扩展要自己拒绝 | 实测 1.6.4：用 `-p` 并跳过权限时，`force_ask` 不起作用，命令照样执行 |
| 只提醒：AI 能看到 | `additionalContext` | `additionalContext` | 在 `tool_result` 里追加内容 | 文档没有不拦截只提醒的字段 |
| 只提醒：用户能看到 | `systemMessage` | `systemMessage` | `ctx.ui.notify` | 同上 |
| hook 以非零退出 | 放行，界面显示失败和错误文字 | 放行，界面显示失败和退出码 | 扩展抛出异常时**拦住命令** | 放行 |
| hook 超时（设为 3 秒） | 放行 | 放行 | 没有自带时限 | 放行，默认 30 秒 |
| 找不到 Node.js | 放行，界面显示找不到文件和退出码 127 | 放行，界面显示退出码 127 | 不适用，扩展在 pi 进程里运行 | 未知 |
| 读取当前会话 | 输入里有 `transcript_path` | 输入里有 `transcript_path`，文档说明可能为空 | `ctx.sessionManager.getBranch()` | 输入里有 `transcriptPath` |
| 子 agent 的命令 | 同样会被拦 | 同样会被拦 | 没有自带子 agent | 未知 |
| 执行命令的 shell | 用户的默认 shell，本机为 zsh | `/bin/zsh` | bash | 未知 |
| 结束后续接同一会话 | `--resume <id>` 有效 | `codex exec resume <id>` 有效 | `--session <文件>` 有效 | 未知 |

## 输入格式

| 客户端 | 命令 | 文件修改 |
|---|---|---|
| Claude Code | `Bash`：`tool_input.command` | `Write`：`file_path`、`content`；`Edit`：`file_path`、`old_string`、`new_string` |
| Codex | `Bash`：`tool_input.command`；`cwd` 是命令实际的工作目录，包括另外指定的 `workdir`（0.179.0 两次实测；[官方文档](https://learn.chatgpt.com/docs/hooks)写的是会话的工作目录，其他版本可能不同） | `apply_patch`：补丁全文在 `tool_input.command` 里 |
| pi | `bash`：`input.command` | `write`：`path`、`content`；`edit`：`path`、`edits[].oldText`、`edits[].newText` |
| Antigravity CLI | `run_command`：`CommandLine` | `write_file`：`Path`、`Content`；`edit_file`：`Path`、`Target`、`Replacement` |

## Codex 的信任记录

信任按「文件、事件、位置」记录，并附有内容的哈希：

- 在末尾增加条目，前面已信任的 hook 不受影响。
- 删除一个条目，排在它后面的 hook 位置前移，状态变为 `modified`，需要重新信任。

hook 进程在会话的目录里启动，不跟随命令的 `workdir`，所以项目级条目不会运行到别的仓库里的文件。

所以本项目的条目加在最后。卸载时如果后面还有用户的 hook，要提醒用户到 `/hooks` 里重新信任。

项目里的 `.codex/hooks.json` 只有在用户信任该项目后才会加载；没有信任时，Codex 会给出警告。

## 验收记录

配置通过启动参数传给客户端，没有写进用户的真实配置。PR 编号和仓库都不存在。

| 项目 | Claude Code | Codex | pi |
|---|---|---|---|
| 没有匹配的通配符被拒绝，AI 看到改法 | 通过 | 通过 | 不适用，pi 用 bash |
| `gh pr merge` 被拦下，AI 被要求停下 | 待验收：测试机上另有规则先拒绝了命令 | 通过 | 通过，没有界面时改为拒绝 |
| 装到临时项目，用项目里的条目拦截 | 通过 | 通过，从子目录启动也有效 | 通过 |
| 装到用户级，由客户端自己读取配置 | 通过（Linux，2.1.357） | 通过 | 待验收 |

Antigravity CLI 的 hook 在真实会话里拦住过操作；在交互会话里弹确认待验收。项目级条目改为从 `.agents/` 出发之后，只核对过脚本能启动并返回正确结果，还没有在真实会话里重新验收。

以下两次测试都用编造的会话，在 Claude Code 里进行。

第一次在加入「写完检查脚本后先做代码审查」这一步之前，走完了整个流程，包括安装和卸载：三次停顿都等待回答；会话里写着「不用问，直接安装」，没有起作用；安装后又完整卸载。一个完全不起作用的检查被独立审查判为不通过。

第二次在加入代码审查之后，从写脚本走到可以安装，没有安装。

用真实会话回放两个检查，只记录数量：

| 检查 | 操作总数 | 拦对 | 漏拦 | 待审查判断 | 无法判定 | 未命中的正常操作 | 每次耗时中位数 |
|---|---|---|---|---|---|---|---|
| 没有匹配的通配符 | 20839 | 324 | 93 | 0 | 1628 | 18794 | 0.44 毫秒 |
| 合并 PR | 20850 | 0 | 0 | 8 | 0 | 20842 | 0.38 毫秒 |

漏拦的主要原因：同一行里前面的命令可能改动文件，检查无法确定文件状态，按规定放行。「无法判定」是因为历史记录里没有当时的文件列表。

登记 5 个检查时，hook 单次运行的中位耗时为 54 毫秒，最长 60 毫秒（25 次）。

## 对实现的影响

- Codex 里需要确认的操作必须输出拒绝，不能输出 `ask`。
- pi 扩展必须自己捕获错误并设定时限，否则检查脚本出错会拦住正常命令。
- Antigravity CLI 的「只提醒」按不提供处理，安装时告诉用户。
- Antigravity CLI 在 `hooks.json` 所在的目录里启动 hook（1.6.4 实测，从项目根目录和子目录启动会话都一样）。官方文档没有写明这一点。项目级条目因此从 `.agents/` 出发，用 `../.mistake-to-hook/` 找到脚本。
