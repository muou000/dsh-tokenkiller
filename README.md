# DSH TokenKiller

仓库：[muou000/dsh-tokenkiller](https://github.com/muou000/dsh-tokenkiller)。这是一个面向 DeepSeek Harness 的本地 bundle，参考 [rtk-ai/rtk](https://github.com/rtk-ai/rtk) 的命令输出压缩思路。插件在命令执行完成后处理 Agent 发起的 Bash / PowerShell 结果，不改写命令，也不改变执行权限。

## 安装

在 DSH 侧栏打开 **Plugins**，点 **Add plugin** 旁的 **Choose how to add a plugin**，选择 **Install a third-party plugin**，输入 `dsh-tokenkiller@latest` 从 npmjs 安装，或输入 `github:muou000/dsh-tokenkiller#<40 位 commit SHA>` 固定到指定提交。bundle 会添加 `dsh-tokenkiller` 插件行。

## 功能

- 成功的 `bash` 和 `pwsh` 结果超过 `thresholdChars` 后，按顺序执行配置的过滤方法；内置 Git diff/log、搜索结果、长目录列表和测试通过明细过滤，再在仍超限时保留头尾并标记省略部分。所有非文本内容和顺序会保留。
- 失败、超时、取消、沙箱拒绝和常见错误输出保持原样；Agentless 调用也不压缩。
- 标记中的 ID 可传给 `rtk_recall` 分页恢复原文。恢复数据只在当前 DSH 进程的内存中保存，并按 Agent 隔离；重启或插件重载后旧 ID 不再可用。
- 会话统计在对话视图标签中与 Chat、Trajectory 并列；全局累计统计在左侧栏的 **TokenKiller** 页面，按命令显示调用与节省估算。统计由 DSH Session Projection 从已记录事件重建并通过投影缓存跨重启保留；fork 只计入分支后的事件，避免重复统计继承历史。
- 恢复存储有上限。达到 `maxStoredResults` 或 `maxStoredChars` 后，新长结果会原样透传，不会压缩成无法恢复的摘要。

### PTC 模式

PTC 脚本能读取完整的结构化结果，例如 `result.stdout.text`。直接 `inspect(result)` 展示的是插件可压缩的文本，单独 `inspect(result.stdout.text)` 则会输出该字符串本身。只需少量数据时，优先在脚本内筛选后再展示。

统计按已完成的 `bash` / `pwsh` 子调用计数，不重复计算外层 `run_code`。节省量按命令展示文本减少的 UTF-8 字节数估算（每 4 字节约 1 Token）。即使脚本未展示整个结果，子调用也可能计入压缩统计，因此该指标不能直接用于推算模型账单。

### 恢复原文

分页调用示例：从压缩标记中取到 ID 后，调用 `rtk_recall`，参数类似：

```json
{ "id": "rtk-<instance-id>-000001", "offset": 0 }
```

将返回的 `nextOffset` 作为下一页的 `offset`；`nextOffset: -1` 表示已读完。

## 配置

在当前 profile 的 bundle patch 中调整插件行配置：

```yaml
thresholdChars: 8000
maxOutputChars: 5000
maxStoredChars: 1000000
maxStoredResults: 100
recallPageChars: 20000
toolNames: 'bash,pwsh'
filterPipeline: 'strip-ansi,compact-json,command-smart,drop-progress,collapse-passing-tests,collapse-repeated-lines,collapse-blank-lines'
```

`maxOutputChars` 必须小于 `thresholdChars`。默认只处理 `bash` 和 `pwsh`；将 `toolNames` 设为 `*` 可纳入其他文本工具。`filterPipeline` 可按顺序选用 `strip-ansi`、`compact-json`、`command-smart`、`drop-progress`、`collapse-passing-tests`、`collapse-repeated-lines` 和 `collapse-blank-lines`。`command-smart` 会依据可识别的命令类别处理输出，未知格式保持原样。

## 移植范围

当前 DSH 插件在 Chat/Trajectory 旁展示会话统计，并在左侧栏展示跨会话累计统计。过滤器使用独立实现，目前只覆盖部分 Git、测试、搜索和目录命令，尚不等同于 RTK 的 100+ 命令专用过滤器集合。统计依赖 DSH Session Projection 与其持久化缓存；原文召回数据仍只保存在当前 DSH 进程内。RTK 独立 Rust CLI 安装器/命令改写、跨 Agent hook、完整 TOML pipeline engine、provider API proxy 和 RTK Pro 企业服务不属于本插件范围。

---

# DSH TokenKiller

A local DeepSeek Harness bundle in [muou000/dsh-tokenkiller](https://github.com/muou000/dsh-tokenkiller), inspired by [rtk-ai/rtk](https://github.com/rtk-ai/rtk). It filters long successful Agent `bash` and `pwsh` output, keeps recoverable originals in process memory, and displays session and global statistics in DSH views. `rtk_recall` restores compressed output pages. See the Chinese sections above for capabilities and limits.
