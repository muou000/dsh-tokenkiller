# DSH TokenKiller

仓库：[muou000/dsh-tokenkiller](https://github.com/muou000/dsh-tokenkiller)。这是一个面向 DeepSeek Harness 的工具输出压缩插件，受 [rtk-ai/rtk](https://github.com/rtk-ai/rtk) 的命令输出压缩思路启发。插件在工具执行完成后自动压缩冗长的输出，显著减少进入上下文的 Token，同时保留完整原文，随时可按需恢复。

## 特性

- **自动压缩**：覆盖 Bash / PowerShell 命令、文件读取与脚本输出，无需改变命令或执行方式。
- **智能识别**：针对 git、编译器与测试诊断、搜索结果、目录列表、容器表格、CI 日志、监听端口等常见输出做结构化精简。
- **噪音清理**：去除 ANSI 转义、进度条、安装刷屏、重复行与冗余空行。
- **可恢复**：被压缩的原文保存在内存中，模型可通过 `rtk_recall` 按需取回。
- **失败保护**：失败、超时、取消、沙箱拒绝及常见错误输出原样保留；测试与诊断只在全部失败记录都能保留时才压缩。
- **统计面板**：在 DSH 对话视图与侧栏中查看会话及全局的压缩统计。

## 安装

在 DSH 侧栏打开 **Plugins**，点 **Add plugin** 旁的 **Choose how to add a plugin**，选择 **Install a third-party plugin**，输入 `dsh-tokenkiller@latest` 从 npmjs 安装，或输入 `github:muou000/dsh-tokenkiller#<40 位 commit SHA>` 固定到指定提交。安装后会自动添加 `dsh-tokenkiller` 插件。

## 压缩效果

以下为典型输出的实测结果（输入 → 输出）：

| 场景 | 输入 | 输出 | 节省 |
| --- | ---: | ---: | ---: |
| npm 安装进度刷屏 | 7,176 字节 | 164 字节 | 97.7% |
| `git status` 长列表 | 6,591 字节 | 914 字节 | 86.1% |
| tsc 编译错误 | 5,427 字节 | 418 字节 | 92.3% |
| 大文件读取 | 31,279 字节 | 4,962 字节 | 84.1% |
| 大型编译失败日志 | 86,751 字节 | 4,927 字节 | 94.3% |

23 个基准样例合计 **146,437 → 39,602 字节，总体压缩 73.0%**，其中 2000–8000 字节区间压缩 68.5%，关键事实全部保留。

## 使用方法

安装后无需任何额外操作，插件会自动处理符合条件的工具输出。压缩后的结果会附带一行标记，说明来源与恢复方式：

```text
[rtk/git-status: 6591 chars, 6591 bytes; restore with rtk_recall id=rtk-<instance>-000001]
```

将 `id` 传给 `rtk_recall` 即可分页恢复原文，读完时 `nextOffset` 为 `-1`。恢复数据仅保存在当前 DSH 进程内存中，重启或插件重载后旧 ID 失效。

## 配置

在当前 profile 的插件配置中调整：

```yaml
thresholdChars: 8000
maxOutputChars: 5000
maxStoredChars: 1000000
maxStoredResults: 100
recallPageChars: 20000
adaptiveThresholdChars: 2000
adaptiveGainRatio: 0.15
toolNames: 'bash,pwsh,read,run_code'
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `thresholdChars` | `8000` | 超过该字节数（UTF-8）的输出必定进入压缩。 |
| `adaptiveThresholdChars` | `2000` | 自适应压缩的下限；小于该值的输出原样保留。 |
| `adaptiveGainRatio` | `0.15` | 处于自适应区间时，需至少节省 `max(200 字节, 原文 × 该比例)` 才压缩。 |
| `maxOutputChars` | `5000` | 压缩后结果的字节上限，必须小于 `thresholdChars`。 |
| `maxStoredChars` | `1000000` | 恢复存储可保存的原文总字节数上限，超出后新长结果原样透传。 |
| `maxStoredResults` | `100` | 恢复存储可保存的结果条数上限，超出后新长结果原样透传。 |
| `recallPageChars` | `20000` | `rtk_recall` 单页返回的最大字节数。 |
| `toolNames` | `'bash,pwsh,read,run_code'` | 需要处理的工具名，逗号分隔；设为 `*` 可覆盖其他文本工具。 |

## 统计

- **会话统计**：在对话视图标签中与 Chat、Trajectory 并列，展示当前会话的压缩情况。
- **全局统计**：左侧栏的 **TokenKiller** 页面展示累计数据，包括未压缩的调用及其命令分组，便于发现新的优化点。

---

# DSH TokenKiller (English)

A DeepSeek Harness plugin in [muou000/dsh-tokenkiller](https://github.com/muou000/dsh-tokenkiller), inspired by [rtk-ai/rtk](https://github.com/rtk-ai/rtk). It automatically compresses long tool output — Bash and PowerShell commands, file reads, and script output — to cut token usage while keeping the full original recoverable on demand.

## Highlights

- **Automatic compression** for shell, file-read and script output, with no change to how commands run.
- **Smart handling** for git, compiler and test diagnostics, search results, directory listings, container tables, CI logs and listening ports.
- **Noise removal**: ANSI escapes, progress bars, install spam, repeated lines and redundant blank lines.
- **Recoverable**: originals stay in memory and can be paged back with `rtk_recall`.
- **Failure-safe**: failing, timed-out, cancelled and denied outputs are kept intact; tests and diagnostics are compressed only when every failure record survives.
- **Statistics views** for session and global compression stats in DSH.

## Install

Open **Plugins** in the DSH sidebar, click **Choose how to add a plugin** next to **Add plugin**, choose **Install a third-party plugin**, and enter `dsh-tokenkiller@latest` (or `github:muou000/dsh-tokenkiller#<40-char commit SHA>` to pin a commit).

## Compression results

| Scenario | Input | Output | Saved |
| --- | ---: | ---: | ---: |
| npm install progress | 7,176 bytes | 164 bytes | 97.7% |
| Long `git status` | 6,591 bytes | 914 bytes | 86.1% |
| tsc errors | 5,427 bytes | 418 bytes | 92.3% |
| Large file read | 31,279 bytes | 4,962 bytes | 84.1% |
| Large build failure log | 86,751 bytes | 4,927 bytes | 94.3% |

Across 23 benchmark samples: **146,437 → 39,602 bytes, 73.0% overall savings**, 68.5% in the 2000–8000-byte band, with every key fact preserved.

## Usage

Everything works out of the box. Compressed results carry a marker showing the source and how to restore:

```text
[rtk/git-status: 6591 chars, 6591 bytes; restore with rtk_recall id=rtk-<instance>-000001]
```

Pass the `id` to `rtk_recall` to page the original back; `nextOffset: -1` means you have reached the end. Stored originals live only in the current DSH process and expire on restart or plugin reload.

## Configuration

Adjust the plugin entry in your profile:

```yaml
thresholdChars: 8000
maxOutputChars: 5000
maxStoredChars: 1000000
maxStoredResults: 100
recallPageChars: 20000
adaptiveThresholdChars: 2000
adaptiveGainRatio: 0.15
toolNames: 'bash,pwsh,read,run_code'
```

| Option | Default | Description |
| --- | --- | --- |
| `thresholdChars` | `8000` | Output larger than this many UTF-8 bytes is always compressed. |
| `adaptiveThresholdChars` | `2000` | Lower bound of adaptive compression; smaller output is left untouched. |
| `adaptiveGainRatio` | `0.15` | Within the adaptive band, compression runs only when it saves at least `max(200 bytes, input × ratio)`. |
| `maxOutputChars` | `5000` | Upper bound of a compressed result; must be below `thresholdChars`. |
| `maxStoredChars` | `1000000` | Total bytes of originals kept for recall; beyond it new long results pass through. |
| `maxStoredResults` | `100` | Number of originals kept for recall; beyond it new long results pass through. |
| `recallPageChars` | `20000` | Maximum bytes returned per `rtk_recall` page. |
| `toolNames` | `'bash,pwsh,read,run_code'` | Comma-separated tools to process; `*` covers other text tools. |

## Statistics

Session stats appear alongside Chat and Trajectory in the conversation view; global stats live on the **TokenKiller** page in the sidebar, including which calls were kept raw.
