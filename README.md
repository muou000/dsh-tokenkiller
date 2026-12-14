# DSH TokenKiller

仓库：[muou000/dsh-tokenkiller](https://github.com/muou000/dsh-tokenkiller)。这是一个面向 DeepSeek Harness 的本地 bundle，参考 [rtk-ai/rtk](https://github.com/rtk-ai/rtk) 的命令输出压缩思路。插件在命令执行完成后处理 Agent 发起的 Bash / PowerShell 结果，不改写命令，也不改变执行权限。

## 安装

在 DSH 侧栏打开 **Plugins**，点 **Add plugin** 旁的 **Choose how to add a plugin**，选择 **Install a third-party plugin**，输入 `github:muou000/dsh-tokenkiller#<40 位 commit SHA>`。使用完整 commit SHA 可固定安装版本。bundle 会添加 `dsh-tokenkiller` 插件行。

## 功能

- 成功的 `bash` 和 `pwsh` 结果超过 `thresholdChars` 后，先尝试 ANSI 清理、JSON 紧凑化、进度行过滤、重复行折叠及常见测试通过行折叠，再在仍超限时保留头尾并标记省略部分。所有非文本内容和顺序会保留。
- 失败、超时、取消、沙箱拒绝和常见错误输出保持原样；Agentless 调用也不压缩。
- 标记中的 ID 可传给 `rtk_recall` 分页恢复原文。恢复数据只在当前 DSH 进程的内存中保存，并按 Agent 隔离；重启或插件重载后旧 ID 不再可用。
- `rtk_stats` / `rtk_gain` 显示当前 Agent 的节省估算和命令级统计；`rtk_discover` 列出观察到的大型但未压缩的命令。数据只在进程内保留，token 数按字节数除以 4 估算，不代表账单节省。最多跟踪 256 个 Agent、每个 Agent 100 种命令。
- 恢复存储有上限。达到 `maxStoredResults` 或 `maxStoredChars` 后，新长结果会原样透传，不会压缩成无法恢复的摘要。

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
filterPipeline: 'strip-ansi,compact-json,drop-progress,collapse-passing-tests,collapse-repeated-lines,collapse-blank-lines'
```

`maxOutputChars` 必须小于 `thresholdChars`。默认只处理 `bash` 和 `pwsh`；将 `toolNames` 设为 `*` 可纳入其他文本工具。`filterPipeline` 可按顺序选用 `strip-ansi`、`compact-json`、`drop-progress`、`collapse-passing-tests`、`collapse-repeated-lines` 和 `collapse-blank-lines`。

## 移植范围

当前 DSH 插件版本实现命令结果过滤、失败透传、原文分页恢复和内存统计。过滤器仅在长文本结果上运行，且使用独立实现；当前不等同于 RTK 的 100+ 命令专用过滤器集合。RTK 的独立 Rust CLI 安装器/命令重写、跨 Agent hook、完整 pipeline engine、provider API proxy 和 RTK Pro 企业服务不属于 DSH 插件可提供的能力。

---

# DSH TokenKiller

A local DeepSeek Harness bundle in [muou000/dsh-tokenkiller](https://github.com/muou000/dsh-tokenkiller), inspired by [rtk-ai/rtk](https://github.com/rtk-ai/rtk). It filters long successful Agent `bash` and `pwsh` output, keeps recoverable originals in process memory, and exposes `rtk_recall`, `rtk_stats`, `rtk_gain`, and `rtk_discover`. See the Chinese sections above for capabilities and limits.
