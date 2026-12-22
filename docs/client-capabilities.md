# 各客户端的 hook 能力

日期：2026-12-22。系统：macOS 27.3，Node.js 26.7.0。

测试用的 hook 只拦带有特定标记的 `echo` 命令。Claude Code、Codex 和 pi 的结果来自真实运行；Antigravity CLI 只依据官方文档，没有实测。

## 结果

| 行为 | Claude Code 2.1.356 | Codex 0.179.0 | pi 1.11.0 | Antigravity CLI（仅依据文档） |
|---|---|---|---|---|
| 直接拒绝 | 命令没有执行，AI 看到原因 | 同左 | 同左 | `deny` |
| 弹确认 | 弹出，并显示原因；跳过权限的模式下只测了没有界面的情况，结果是拒绝 | **不支持，命令照样执行** | `ctx.ui.confirm` 有效；允许和拒绝都符合预期 | `force_ask` |
| 没有界面时弹确认 | 按拒绝处理 | 不适用 | `ctx.hasUI` 为假，扩展要自己拒绝 | 未知 |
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
| Codex | `Bash`：`tool_input.command`；`cwd` 是命令实际的工作目录，包括另外指定的 `workdir` | `apply_patch`：补丁全文在 `tool_input.command` 里 |
| pi | `bash`：`input.command` | `write`：`path`、`content`；`edit`：`path`、`edits[].oldText`、`edits[].newText` |
| Antigravity CLI | `run_command`：`CommandLine` | `write_file`：`Path`、`Content`；`edit_file`：`Path`、`Target`、`Replacement` |

## Codex 的信任记录

信任按「文件、事件、位置」记录，并附有内容的哈希：

- 在末尾增加条目，前面已信任的 hook 不受影响。
- 删除一个条目，排在它后面的 hook 位置前移，状态变为 `modified`，需要重新信任。

所以本项目的条目加在最后。卸载时如果后面还有用户的 hook，要提醒用户到 `/hooks` 里重新信任。

项目里的 `.codex/hooks.json` 只有在用户信任该项目后才会加载；没有信任时，Codex 会给出警告。

## 对实现的影响

- Codex 里需要确认的操作必须输出拒绝，不能输出 `ask`。
- pi 扩展必须自己捕获错误并设定时限，否则检查脚本出错会拦住正常命令。
- Antigravity CLI 的「只提醒」按不提供处理，安装时告诉用户。
