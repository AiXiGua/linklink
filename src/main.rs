mod config;
mod extractor;
mod http;
mod install;
mod llm;
mod mcp;
mod model;
mod redact;
mod search;
mod store;

use clap::{Parser, Subcommand};
use config::Config;
use extractor::AppState;
use search::SearchIndex;
use std::sync::{Arc, RwLock};
use store::Store;
use tokio::sync::{broadcast, Notify};
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(
    name = "linklink",
    version,
    about = "连连看 (linklink) — 纯 Rust 本地 Agent 记忆服务（面向 OpenCode v2）"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// 启动本地记忆守护进程与中文网页界面（默认）
    Serve {
        /// 覆盖监听端口（默认读取 config.toml 或 3320）
        #[arg(short, long)]
        port: Option<u16>,
    },
    /// 启动 stdio MCP 服务（供 OpenCode 调用，自动拉起守护进程）
    Mcp,
    /// 安装 OpenCode v2 插件并在 opencode.json 中注册 MCP 服务
    Install,
    /// 从 OpenCode 卸载插件与 MCP 注册（保留本地记忆数据）
    Uninstall,
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();

    match cli.command {
        Some(Commands::Install) => {
            if let Err(e) = install::run_install() {
                eprintln!("安装失败: {}", e);
                std::process::exit(1);
            }
        }
        Some(Commands::Uninstall) => {
            if let Err(e) = install::run_uninstall() {
                eprintln!("卸载失败: {}", e);
                std::process::exit(1);
            }
        }
        Some(Commands::Mcp) => {
            let data_dir = Config::data_dir();
            let config = Config::load(&data_dir);
            if let Err(e) = mcp::run_stdio_mcp(&config).await {
                eprintln!("MCP 服务错误: {}", e);
                std::process::exit(1);
            }
        }
        Some(Commands::Serve { port }) => {
            run_serve(port).await;
        }
        None => {
            run_serve(None).await;
        }
    }
}

async fn run_serve(port_override: Option<u16>) {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_target(false)
        .init();

    let data_dir = Config::data_dir();
    let _ = Config::ensure_default_config_file(&data_dir);
    let mut config = Config::load(&data_dir);
    if let Some(p) = port_override {
        config.port = p;
    }

    let db_path = data_dir.join("data.redb");
    let store = Arc::new(Store::open(&db_path).unwrap_or_else(|e| {
        tracing::error!("打开数据库失败: {}", e);
        std::process::exit(1);
    }));

    let memories = store.list_memories().unwrap_or_default();
    let sessions = store.list_sessions().unwrap_or_default();
    let search = Arc::new(RwLock::new(SearchIndex::rebuild(memories, sessions)));
    let (events, _) = broadcast::channel(128);
    let worker_notify = Arc::new(Notify::new());

    let state = AppState {
        config: config.clone(),
        store,
        search,
        events,
        worker_notify,
    };

    extractor::spawn_worker(state.clone());

    let addr = format!("{}:{}", config.host, config.port);
    let listener = tokio::net::TcpListener::bind(&addr).await.unwrap_or_else(|e| {
        tracing::error!("监听 {} 失败: {}", addr, e);
        std::process::exit(1);
    });

    tracing::info!(
        "✨ 连连看 (linklink) v{} 已启动: http://{} (数据目录: {})",
        env!("CARGO_PKG_VERSION"),
        addr,
        data_dir.display()
    );

    let app = http::build_router(state);
    if let Err(e) = axum::serve(listener, app).await {
        tracing::error!("HTTP 服务异常退出: {}", e);
        std::process::exit(1);
    }
}
