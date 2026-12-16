# 项目协作约定

## 优先使用 Codegraph 检索代码

本工作区已建立 Codegraph 索引（`.codegraph/`）。在查找、理解或修改本仓库代码时，优先调用 `mcp__codegraph__codegraph_explore`，用符号名、文件名或自然语言问题发起查询，一次拿到相关源码、调用路径与影响范围（blast radius），再决定是否编辑。

- 需要看某个函数、类或文件的当前实现时，直接以它作为查询条件，不要把结果再交给 `read`、`grep` 重复验证。
- 涉及流程或调用链（例如从 `pwsh` 结果进入过滤管线再到恢复存储）时，把链路两端的符号名一起传入，让 Codegraph 给出调用路径与动态调度跳转。
- 只有以下情况改用本地 `glob`、`grep`、`read`：配置文件、文档等未被索引的内容；Codegraph 提示文件已变更需要重新读取；索引缺失或过期；或需要进行最终校验（如 `git diff`、测试输出）。
- Codegraph 提供结构与上下文，不替代编译、lint 和测试。`npm test`（即 `node test/integration.mjs`）仍是正确性判断依据。
