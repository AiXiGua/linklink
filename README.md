# 连连看 (linklink)

纯 Rust 实现的本地 Agent 记忆服务（面向 OpenCode v2），编译为单个自包含 Windows 可执行文件（`linklink.exe`）。

## v1 核心特性

- **纯 Rust 单文件**：静态链接 CRT，零外部运行时依赖（无 Node、Python、SQLite、ONNX Runtime）。
- **redb 单文件存储**：所有会话、消息、长期记忆、演变历史与待处理任务均保存在 `~/.linklink/data.redb`。
- **中文与代码标识符感知搜索**：内置 `jieba-rs` 中文分词 + 代码标识符（`camelCase` / `snake_case` / 路径 / `::`）拆分与内存 BM25 检索，服务启动时自动从 `redb` 重建，毫秒级响应。
- **OpenCode v2 自动采集**：内置服务端插件（`linklink install` 自动安装），静默捕获会话、用户输入与每轮最终回复；**不做自动上下文注入**，避免干扰 Agent 与破坏提示词缓存。
- **去抖整理与记忆演变**：每轮对话结束后后台调用 OpenAI 兼容流式 LLM 抽取高价值记忆（偏好 / 决策 / 约定 / 踩坑 / 待办）与会话摘要；支持自动合并（merge）与新结论替代旧结论（supersede，旧结论保留历史但不再参与检索）；调用失败时按指数退避重试，绝不伪造启发式记忆。
- **MCP 按需查询**：通过 `linklink mcp`（stdio）提供 `memory_search`、`memory_get`、`memory_save` 三个工具，调用时若守护进程未启动会自动后台无窗口拉起。
- **中文网页界面**：React + Tailwind 构建后直接内嵌在可执行文件中（零 CDN），默认运行于 `http://127.0.0.1:3320`，支持即时搜索、类型/项目筛选、侧滑详情抽屉（查看来源对话与演变历史）、会话记录、`Ctrl+K` 快捷面板、浅色/深色主题与 SSE 实时同步。

## 快速使用（Windows）

1. 将 `linklink.exe` 放到你习惯的目录（例如 `D:\\linklink.exe`）。
2. 在终端运行一次安装命令：
   ```powershell
   D:\linklink.exe install
   ```
   它会自动：
   - 初始化 `~/.linklink/config.toml`
   - 写入 OpenCode v2 插件到 `~/.config/opencode/plugins/linklink.ts`
   - 备份并在 `~/.config/opencode/opencode.json(c)` 中安全合并 `mcp.servers.linklink`（保留原有配置）
3. 重启 OpenCode 即可自动采集对话并通过 MCP 查询记忆。
4. 如需手动打开网页界面，运行 `D:\linklink.exe`（或 `D:\linklink.exe serve`），浏览器访问 `http://127.0.0.1:3320`。

卸载命令（保留本地 `~/.linklink/` 记忆数据）：
```powershell
D:\linklink.exe uninstall
```

## 配置与环境变量

默认配置文件位于 `~/.linklink/config.toml`，同时支持环境变量覆盖：

- `LINKLINK_DATA_DIR`：自定义数据目录（默认 `~/.linklink`）
- `LINKLINK_PORT`：监听端口（默认 `3320`）
- `LINKLINK_LLM_BASE_URL` / `LINKLINK_LLM_MODEL` / `LINKLINK_LLM_API_KEY` / `LINKLINK_LLM_MAX_TOKENS`：LLM 接口配置
- `LINKLINK_DEBOUNCE_SECS`：轮次结束后的抽取去抖秒数（默认 `6`）

## 从源码构建

```bash
# 1. 构建内嵌前端
cd web && bun install && bun run build && cd ..

# 2. 运行测试
cargo test

# 3. 交叉编译 Windows x64 单文件（静态链接 CRT）
RUSTFLAGS="-C target-feature=+crt-static" \
  cargo xwin build --release --target x86_64-pc-windows-msvc
```
