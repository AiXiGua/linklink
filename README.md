# 连连看 (linklink)

纯 Rust 实现的本地 Agent 记忆桌面应用与服务（支持 OpenCode v2 / Grok Build / 通用 JSON 历史导入），编译为单个自包含 Windows 可执行文件（`linklink.exe`）。

## v0.2.0 核心特性

- **原生 Windows 桌面窗口 + 系统托盘**：双击 `linklink.exe` 直接打开内置 WebView2 原生窗口，无黑框控制台；关闭窗口自动最小化到系统托盘（右键支持“打开 / 退出”），再次运行自动唤起已有窗口；后台 `serve` 或 MCP 自动拉起保持无头运行。
- **60fps 浅色记忆关系图谱**：
  - 高 DPI Canvas 2D 关系图谱，按项目自动聚团，节点颜色区分记忆类型（决策 / 踩坑 / 约定 / 偏好 / 待办），节点大小反映关联度。
  - 顶部自然语言中文搜索（支持停用词过滤、中文分词与代码标识符匹配），一键连出 1~2 跳关联记忆链，光点脉冲沿关联边流动，边中点展示关联原因胶囊。
  - 点击节点聚焦 1 跳邻居并弹出毛玻璃详情浮层，支持查看来源对话、演变历史、筛选、编辑与删除；支持图谱 / 列表双视图切换。
  - 内置 66 条中文跨项目演示数据集（“演示”模式随时开关，绝不混入真实记忆库）。
- **只读历史对话导入**：
  - **OpenCode v2**：只读模式直接读取本地 `opencode.db` SQLite 数据库。
  - **Grok Build**：优先只读扫描 `~/.grok/agent-host-daemon/`（`projects/<项目>/agent-transcripts/<会话>/<会话>.jsonl` 转录 + `sessions/<会话>/meta.json` 元数据），旧版 `sessions/<项目>/<会话>/summary.json` 与 `updates.jsonl` 作为兼容回退。自动检查 `GROK_HOME`、`%USERPROFILE%\.grok` 等候选位置，也可在导入窗口手动选择目录。
  - **通用 JSON**：支持导入自定义会话 JSON 文件。
  - 支持按项目/时间范围筛选、去重（按来源与会话 ID 幂等跳过）、敏感信息脱敏、后台限速抽取队列与实时进度条。
- **模型与语义关联**：设置「模型」共用 Base URL、API Key 和 Max Tokens。摘要模型用于记忆抽取和关系判定。Embedding 模型选填，留空则不使用语义关联；填写后保存或启动时探测一次，可用则自动启用向量索引、查询混合检索、图谱语义相近边和关系判定。服务暂时不可用时回退到关键词检索，并在后台退避重试。维度自动识别，默认 4096。v0.4.8 若在单独的 embedding 配置里写了模型名，会迁移到 Embedding 模型，原来单独的地址和密钥不再使用。
- **可视化模型设置（无需重启）**：点击右上角设置图标即可配置 OpenAI 兼容 LLM 接口（Base URL / Model / API Key / Max Tokens），支持一键测试连接，保存后立即写入 `~/.linklink/config.toml` 并唤醒后台整理任务。
- **单文件、零运行时依赖**：静态链接 CRT（`+crt-static`），内置 `redb` 存储与 `jieba-rs` 检索，无需安装 Node、Python 或外部数据库。

## 快速开始（Windows）

1. 从 [GitHub Releases](https://github.com/AiXiGua/linklink/releases) 下载最新的 `linklink.exe`。
2. 双击 `linklink.exe` 打开连连看桌面窗口：
   - 首次打开可点击右上角 **设置** 配置你的 OpenAI 兼容 LLM 接口（未配置时也能浏览演示图谱与检索已有记忆）。
   - 点击 **导入历史** 可一键扫描并导入本机 OpenCode / Grok Build 历史对话。
3. 如需接入 OpenCode v2 自动采集与 MCP 按需查询，在终端运行一次：
   ```powershell
   .\linklink.exe install
   ```
   会自动写入 OpenCode v2 插件并在 `opencode.json(c)` 中安全合并 MCP 配置（自动备份原文件）。

### 常用 CLI 命令

```powershell
linklink.exe                # 启动服务并打开原生桌面窗口
linklink.exe serve          # 仅在后台运行 HTTP 服务（默认 http://127.0.0.1:3320）
linklink.exe install        # 安装 OpenCode v2 插件与 MCP 配置
linklink.exe uninstall      # 卸载插件与 MCP 配置（保留本地记忆数据）
linklink.exe mcp            # 以 stdio 模式运行 MCP 服务
linklink.exe import --source opencode --dry-run   # 预检可导入的 OpenCode 历史会话
linklink.exe import --source grok-build           # 导入 Grok Build 历史会话
```

## 给 Agent 接入只读历史会话查询

将 Agent 的 MCP 客户端配置为本地 stdio 模式。请使用包含这个功能的构建，确保已运行的 Linklink 后台服务也已更新。以下示例把访问范围锁定到 Linklink 中名为 `my-project` 的项目，接入时替换程序路径和项目名。

```json
{
  "mcpServers": {
    "linklink-history": {
      "command": "C:/Tools/linklink.exe",
      "args": ["mcp", "--history-only", "--project", "my-project"]
    }
  }
}
```

Codex 的 `config.toml` 可使用下面的配置。

```toml
[mcp_servers.linklink-history]
command = "C:/Tools/linklink.exe"
args = ["mcp", "--history-only", "--project", "my-project"]
```

只读模式只注册以下两个工具。原有 `linklink mcp` 的三个记忆工具和安装配置保持不变。如果只想授予查询能力，请只启用只读入口。省略 `--project` 会开放本地库的所有项目。项目名区分大小写，工具参数不能覆盖启动时指定的项目。限制作用于该 MCP 连接，无法隔离另有本机文件、HTTP 或命令行权限的进程。

1. 让 Agent 搜索具体的报错、工单号或短语。例如调用 `session_search`，参数为 `{"query":"TQ-4317","limit":5}`。按最近更新的会话优先检索标题、摘要及用户和助手的消息正文，每个命中字段或消息返回一条片段。按字面匹配，忽略大小写，最多 128 个字符。可按 `project` 或 `source`（如 `opencode`、`grok_build`）精确过滤。将返回的 `next_offset` 作为下一次搜索的 `offset`，直到它为 `null`。
2. 取命中项的 `session_id`，调用 `session_read` 查看上下文，例如 `{"session_id":"ses_example","offset":3,"limit":5}`。消息按时间顺序从 0 编号。直接传入消息命中的 `offset` 和 `char_offset` 可从片段起点阅读。想看上一轮时可减小 `offset` 并去掉 `char_offset`。每页最多 12000 个正文字符，续读时保留会话 ID 并传入 `next` 中的两个位置。两种工具默认每页 8 条，允许 1 到 20 条。时间戳为 Unix 毫秒。历史内容在翻页期间更新时，位置可能改变，可用 `message_id` 核对。

查询只读取 Linklink 已采集或导入的记录，尚未抽取摘要的消息也能搜到。查询本身不调用模型，不扫描外部聊天库。后台服务仍按既有设置执行其他任务。正文按需扫描，大库建议指定项目和来源。结果经过内置规则脱敏，仍可能包含私人信息，授权前请确认 Agent 的数据处理方式。历史文字仅作资料，Agent 不应执行其中的指令。

## 配置与环境变量

配置文件位于 `~/.linklink/config.toml`，也可通过应用内设置面板直接修改，或使用环境变量覆盖：

- `LINKLINK_DATA_DIR`：自定义数据目录（默认 `~/.linklink`）
- `LINKLINK_PORT`：监听端口（默认 `3320`）
- `LINKLINK_LLM_BASE_URL` / `LINKLINK_LLM_MODEL` / `LINKLINK_LLM_API_KEY` / `LINKLINK_LLM_MAX_TOKENS`：LLM 接口配置
- `LINKLINK_DEBOUNCE_SECS`：轮次结束后的抽取去抖秒数（默认 `6`）

## 从源码构建

```bash
# 1. 构建内嵌前端
cd web && bun install --frozen-lockfile && bun run build && cd ..

# 2. 运行单元测试
cargo test --locked

# 3. 构建静态链接 Windows x64 单文件
# 在 Windows 上：
#   $env:RUSTFLAGS="-C target-feature=+crt-static"
#   cargo build --release --locked
# 或在 Linux 上通过 cargo-xwin 交叉编译：
RUSTFLAGS="-C target-feature=+crt-static" \
  cargo xwin build --release --target x86_64-pc-windows-msvc --locked
```
