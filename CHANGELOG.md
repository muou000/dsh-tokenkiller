# Changelog

## 0.2.3

### 新增

- run_code（PTC 脚本输出）纳入默认压缩：超过 thresholdChars 时按行开窗，诊断行必须保留，标记提示“重跑内部调用并只打印需要的部分”，合法 JSON 结果完全不压缩。
- tools/discover 覆盖全部工具：非 shell 工具也会试算可压缩量，并用 (off) 标出当前配置未启用的工具，便于决定下一步开启哪些。

### 度量（本机 28 个会话）

- run_code 1164 次调用共 6.76 MB，可再压缩约 4.39 MB；read 809 次共 5.52 MB，可再压缩约 2.84 MB；两者合计占全部可压缩量的约 77%。
- 关闭状态的高占用工具：plugin_manager 0.79 MB、web_fetch 0.57 MB、codegraph_explore 0.29 MB。

## 0.2.2

### 新增

- 监听端口列表适配：ss / netstat 的 LISTEN 行压缩为“监听地址 对端 进程 pid”，丢弃 fd、队列与通配对端；网络排查用例从 15.5% 提升到 49.7%。
- 评测门禁：benchmarks/blind.mjs 生成问题清单并按答案自动核对，盲测成为可重复步骤。
- 评测用例：新增 8.7 万字节编译失败、20 文件 git 冲突、网络排查、大型 jest 输出四个压力场景；run.mjs 增加单例延迟与堆增量列。

### 改进

- git diff 只折叠 3 行以上的连续上下文，短上下文原样保留，避免标记开销超过节省。

### 度量

- 11 个用例合计 162,661 → 22,137 字节（86.4%），最慢单例约 5 ms。

## 0.2.1

### 新增

- read 文件读取窗口：超过 thresholdChars 的文件读取只保留首尾行，标记写明保留的行区间与“用 offset 复读缺口”的参数，rtk_recall 仍可取回全文。小于阈值不动；toolNames 默认变为 bash,pwsh,read，改回 bash,pwsh 即可关闭。

### 改进

- 行窗口在标记里记录保留区间；read 窗口不套用任何命令过滤器，避免改动文件内容。
- tools/discover --tools 可按工具名统计字节占比，用来决定下一个压缩目标。

## 0.2.0

### 新增

- 声明式命令过滤器表 `filter-specs.js`：39 条 spec 覆盖 git 成功态、npm/pnpm/pip/brew/apt 安装、cargo/rustc/make/cmake/gradle/mvn/dotnet/go/zig 构建、PowerShell 表格、系统/容器/云/网络、CI 日志与通用噪音。
- `command-specs`、`compact-table-gaps`、`truncate-long-lines` 三个新管线方法。
- 自适应阈值：`adaptiveThresholdChars`（默认 2000）与 `adaptiveGainRatio`（默认 0.15），让 2000–8000 字节的常见输出也进入压缩范围。
- 压缩标记带适配器名（`[rtk/git-status: ...]`），统计新增「未压缩（Kept raw）」。
- `tools/discover.mjs`：回放本机会话记录，按命令族给出仍可压缩的字节与原因。
- `benchmarks/`：6 个真实场景用例 + 关键事实校验 + 盲测。

### 改进

- 诊断输出按重复消息分组（如 tsc 的 60 条同类错误压缩到数百字节）。
- 失败输出在「每条诊断行都保留」的前提下允许压缩；无法保全部诊断时整条原样保留。
- 证据比对会归一化 ISO 时间戳与空白，diff/search 适配器按构造保证变更行不丢。
- 搜索命中按文件分组；目录列表阈值从 120 行降到 60 行；进度行识别覆盖安装器与构建器的刷屏形式。
- 新增重复块折叠：CI 与构建日志里按固定 2–4 行循环刷屏的段落整体折叠（ci-log 用例 7753 → 349 字节）。

### 修复

- 管线参数为字符串时按字符迭代导致过滤失效的问题。
- 多次过滤后适配器归属错误（改为记录单次最大节省的阶段）。
