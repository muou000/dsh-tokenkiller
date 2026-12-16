# DSH TokenKiller

仓库：[muou000/dsh-tokenkiller](https://github.com/muou000/dsh-tokenkiller)。这是一个面向 DeepSeek Harness 的本地 bundle，参考 [rtk-ai/rtk](https://github.com/rtk-ai/rtk) 的命令输出压缩思路。插件在命令执行完成后处理 Agent 发起的 Bash / PowerShell 结果，不改写命令，也不改变执行权限。

## 安装

在 DSH 侧栏打开 **Plugins**，点 **Add plugin** 旁的 **Choose how to add a plugin**，选择 **Install a third-party plugin**，输入 `dsh-tokenkiller@latest` 从 npmjs 安装，或输入 `github:muou000/dsh-tokenkiller#<40 位 commit SHA>` 固定到指定提交。bundle 会添加 `dsh-tokenkiller` 插件行。

## 压缩管线

每一级过滤器都只在能真正减少字节时生效，且原文始终可按需恢复。失败、超时、取消、沙箱拒绝和常见错误输出原样保留；测试与诊断只有在能保留全部失败记录时才压缩。

| 方法 | 作用 |
| --- | --- |
| `strip-ansi` | 去掉 ANSI 转义序列 |
| `compact-json` | 压缩 JSON 文本 |
| `command-specs` | 声明式过滤器表（`filter-specs.js`，39 条命令族） |
| `command-smart` | 结构化重写：git diff/status/log、诊断、搜索结果、目录列表、容器表格、CI 日志、监听端口列表 |
| `compact-table-gaps` | 折叠表格列间多余空格，保留行首缩进 |
| `truncate-long-lines` | 截断超过 500 字符的单行并标注省略字数 |
| `drop-progress` | 删除进度条、百分比与安装刷屏行 |
| `collapse-passing-tests` | 折叠通过的测试明细，保留汇总与失败项 |
| `collapse-repeated-lines` | 折叠连续相同行 |
| `collapse-repeated-blocks` | 折叠重复的 2–4 行循环（CI 与构建日志常见） |
| `collapse-blank-lines` | 合并多余空行 |

### 两道阈值

- 阈值以 **UTF-8 字节** 计（ASCII 与字符数一致，中文与 emoji 不会因为字符少而被漏掉）。原文超过 `thresholdChars`（默认 8000）时必定压缩：先走过滤器，再保留头尾并标注省略。
- 原文介于 `adaptiveThresholdChars`（默认 2000）与 `thresholdChars` 之间时，只有适配器能省下至少 `max(200 字节, 原文 × adaptiveGainRatio)` 才压缩，避免为了小收益引入标记开销。
- 小于自适应阈值的输出原样保留。

这条规则让 2000–8000 字节的常见输出（`git status`、`tsc`、`pytest`、目录列表、表格）也进入压缩范围，而无需调低全局阈值。

## 适配器标记

压缩后的结果带有适配器名，可直接看出是哪条过滤器生效：

```text
[rtk/git-status: 6591 chars, 6591 bytes; restore with rtk_recall id=rtk-<instance>-000001]
```

用 `rtk_recall` 传入该 ID 分页恢复原文；`nextOffset: -1` 表示读完。这个工具的 schema 随每个请求一起发送，因此被刻意压到约 600 字节（约 150 tokens），集成测试会守住这个上限。恢复数据只保存在当前 DSH 进程内存中并按 Agent 隔离，重启或插件重载后旧 ID 失效。

### 文件读取窗口

`read` 这类文件工具不套用命令过滤器（避免改动文件内容），只在结果超过 `thresholdChars` 时保留首尾行，并在标记里写清保留的行区间与重新读取的方式：

```text
[rtk: 31279 chars, 31279 bytes; lines 1-99,857-900 of 900 kept; read the gap with offset=100; restore with rtk_recall id=rtk-...]
```

也就是说，模型既能用 `read` 的 `offset`/`limit` 直接再读缺口，也能用 `rtk_recall` 翻页取回原文。小于阈值的读取完全不动。

`run_code`（PTC 脚本输出）同样按行开窗，但三点不同：诊断行（如 `error:`、断言失败）一定保留；提示改为「重跑内部调用并只打印需要的部分」；以 `{` 或 `[` 开头的结构化结果不走开窗。

### 结构化结果

以 `{` 开头的 JSON 对象不走开窗，而是在保持结构的前提下重排为紧凑 JSON：去掉缩进空白、把超过 400 字符的字符串截到 200 字符并标注省略量，标记作为 `_rtk` 字段放在文档里，因此**结果仍然是可解析的 JSON**（数组或无法解析的 JSON 片段原样保留）。`rtk_recall` 可取回原文档。

### 命令覆盖

- 声明式表（`command-specs`）：git add/commit/push/fetch/clone 成功态、playwright install、npm/pnpm/yarn/bun 安装与脚本、pip/uv/poetry、brew、apt、composer/gem、cargo/rustc、make/ninja、cmake、gradle、mvn、dotnet、go、zig、PowerShell 列表与表格、磁盘/进程/端口/日志、docker/kubectl/helm/terraform/aws/curl/wget/rsync/ffmpeg、gh run 日志、通用噪音行。
- 结构化重写（`command-smart`）：`git status` / `git diff` / `git log`、多文件诊断按重复消息分组、搜索命中按文件分组、目录列表摘要、docker/kubectl 表格、CI 日志去时间戳与分组标记、测试通过明细、`ss`/`netstat` 监听端口压缩为 `地址 对端 进程 pid`（丢弃 fd 与队列列）。
- `git diff` 只折叠 3 行以上的连续上下文；更短的上下文原样保留，避免为一行未改动的代码生成标记反而变长。

## 统计

会话统计在对话视图标签中与 Chat、Trajectory 并列；全局累计统计在左侧栏的 **TokenKiller** 页面。除工具压缩、上下文减少和 PTC 筛选外，新增 **未压缩（Kept raw）**：达到自适应阈值却没被压缩的调用数，按命令分组，用来发现下一个值得补适配器的命令。统计由 DSH Session Projection 从已记录事件重建，并通过投影缓存跨重启保留；fork 只计入分支后的事件。

| 指标 | 计算方法 |
| --- | --- |
| 工具压缩 | 命令原文减去 RTK 展示文本 |
| 上下文减少 | 命令原文减去最终工具回复，包含脚本筛选的效果 |
| PTC 筛选 | RTK 展示文本减去 PTC 外层回复，普通命令此项为 0 |

三项存在重叠，不能相加。估算节省 Token 按上下文减少字节数除以 4 向下取整。

PTC 按外层调用分组：外层回复到达前或外层执行报错时，仅记录工具压缩；差值小于零按零处理；多条命令共享回复时按字节占比分摊。统计缓存只保留待结算的调用编号、类别和字节数，不复制命令输出。

恢复存储有上限：达到 `maxStoredResults` 或 `maxStoredChars` 后，新长结果原样透传，不会压缩成无法恢复的摘要。

## 配置

在当前 profile 的 bundle patch 中调整插件行配置：

```yaml
thresholdChars: 8000
maxOutputChars: 5000
maxStoredChars: 1000000
maxStoredResults: 100
recallPageChars: 20000
adaptiveThresholdChars: 2000
adaptiveGainRatio: 0.15
toolNames: 'bash,pwsh'
filterPipeline: 'strip-ansi,compact-json,command-specs,command-smart,compact-table-gaps,truncate-long-lines,drop-progress,collapse-passing-tests,collapse-repeated-lines,collapse-repeated-blocks,collapse-blank-lines'
```

`maxOutputChars` 必须小于 `thresholdChars`；`adaptiveThresholdChars` 超过 `thresholdChars` 时按后者生效。默认处理 `bash`、`pwsh`、`read` 和 `run_code`；将 `toolNames` 设为 `*` 可纳入其他文本工具（不建议把 `codegraph_explore` 这类源码输出纳入，会切碎待编辑的代码）。`filterPipeline` 可按顺序选用上表列出的方法。

## 度量

`npm run measure` 用 `test/samples.mjs` 中的真实输出跑完整管线，逐样例打印入/出字节、压缩率与命中的适配器，并单独统计 2000–8000 字节区间；加 `--json` 输出机器可读汇总，便于迭代对比。

当前基线（23 个关卡样例，含阈值与失败证据校验）：总体压缩 76.0%，2000–8000 字节区间 68.5%，17 个超过阈值的样例中 16 个被压缩。决策耗时随输入增长近似线性：145 KB ≈ 0.9 ms、583 KB ≈ 3.0 ms、1.47 MB ≈ 8.2 ms、2.95 MB ≈ 15.6 ms。

`benchmarks/` 现有 23 个用例（含 8.7 万字节编译失败、真实 git 合并冲突、真实 node --test 失败、7.3 万字节 PowerShell 目录列表）合计 396,852 → 102,405 字节（74.2%），可压缩子集 75.9%，关键事实全部保留；最慢单例约 4.3 ms。`benchmarks/real/` 里的素材来自真实命令，不是手写样例。

`npm run test:fuzz` 用随机输入检查三条不变量：不抛错、绝不比原文更长、失败结果的诊断行不得消失。

`node benchmarks/blind.mjs --emit` 会写出问题清单，把压缩结果交给独立上下文作答后，用 `--check` 自动核对：任何关键事实上缺失都会让门禁失败。

### 发现遗漏的节约点

`node benchmarks/field.mjs --match <路径关键字>` 事后复盘某个真实会话：它支持 PTC 嵌套 dispatch 与线上压缩标记，直接给出该会话的原始字节、展示字节和实际节省，不重跑命令。

`node tools/discover.mjs` 读取本机 DSH 会话记录（`$DSH_HOME/sessions`），把历史上真实的 bash/pwsh 结果重新跑一遍当前管线，按命令族列出：已压缩节省、**仍可压缩的字节**、以及原样保留的字节与原因（低于自适应阈值 / 无适配器 / 失败证据保护）。`--explain` 打印最大的原样输出与对应命令，`--json` 输出机器可读结果。它只打印聚合字节数与命令类别，不输出正文。

## 已达饱和的部分（实测）

以下方向已用真实数据证否，除非场景变化，否则不必重复投入：

- `web_fetch` 正文噪音剥离：70 个真实页面上无损变换上限 5.3%，开窗会切正文。
- `plugin_manager` 字段投影：真实样本上仅省 0.5%，且破坏下游解析。
- 跨调用重复结果复用：真实会话中 `run_code` 重复率 0.1%，`read` 无重复。

## 移植范围

本插件只做 DSH 内的工具结果压缩：不包含 RTK 的 Rust CLI 安装器与命令改写、跨 Agent hook、完整 TOML pipeline 引擎、provider API proxy 和 RTK Pro 企业服务。声明式表复刻了 RTK TOML 过滤器的主要字段（strip_ansi、strip/keep_lines、replace、match_output、truncate_lines_at、max_lines、tail_lines、on_empty），其余更复杂的命令仍由手写适配器处理。

---

# DSH TokenKiller (English)

A local DeepSeek Harness bundle in [muou000/dsh-tokenkiller](https://github.com/muou000/dsh-tokenkiller), inspired by [rtk-ai/rtk](https://github.com/rtk-ai/rtk). It filters long successful Agent `bash` and `pwsh` output through a table-driven adapter set plus structural rewrites, keeps recoverable originals in process memory, and displays session and global statistics in DSH views.

Two thresholds decide when compression runs: anything above `thresholdChars` is always shortened, and output between `adaptiveThresholdChars` and `thresholdChars` is shortened only when an adapter saves at least `max(200 bytes, adaptiveGainRatio × input)`. Compressed results carry the adapter name in the marker (`[rtk/git-status: ...]`) and `rtk_recall` restores pages of the original. The statistics views also report how many long outputs were kept raw, which points at the next command worth an adapter.
