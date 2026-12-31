use serde::{Deserialize, Serialize};
use crate::proxy::ProxyConfig;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Config {
    #[serde(default = "default_host")]
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default = "default_debounce_secs")]
    pub extract_debounce_secs: u64,
    #[serde(default = "default_auto_check_updates")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub llm: LlmConfig,
    #[serde(default)]
    pub proxy: ProxyConfig,
    #[serde(default)]
    pub embedding: EmbeddingConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmbeddingConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub queries: bool,
    #[serde(default)]
    pub relations: bool,
    #[serde(default)]
    pub relation_model: String,
    /// Detected from the embedding response. Defaults to 4096 until the first success.
    #[serde(default = "default_embedding_dimensions")]
    pub detected_dimensions: usize,
}

fn default_embedding_dimensions() -> usize {
    4096
}

impl Default for EmbeddingConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: String::new(),
            model: String::new(),
            api_key: String::new(),
            queries: false,
            relations: false,
            relation_model: String::new(),
            detected_dimensions: 4096,
        }
    }
}

impl EmbeddingConfig {
    pub fn masked_api_key(&self) -> String {
        if self.api_key.trim().is_empty() {
            String::new()
        } else {
            "****".into()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmConfig {
    #[serde(default = "default_llm_base_url")]
    pub base_url: String,
    #[serde(default = "default_llm_model")]
    pub model: String,
    #[serde(default = "default_llm_api_key")]
    pub api_key: String,
    #[serde(default = "default_llm_max_tokens")]
    pub max_tokens: u32,
}

fn default_host() -> String {
    "127.0.0.1".to_string()
}

fn default_port() -> u16 {
    3320
}

fn default_debounce_secs() -> u64 {
    6
}

fn default_auto_check_updates() -> bool {
    true
}

fn default_llm_base_url() -> String {
    option_env!("LINKLINK_DEFAULT_LLM_BASE_URL")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("https://api.openai.com/v1")
        .to_string()
}

fn default_llm_model() -> String {
    option_env!("LINKLINK_DEFAULT_LLM_MODEL")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("gpt-4o-mini")
        .to_string()
}

fn default_llm_api_key() -> String {
    option_env!("LINKLINK_DEFAULT_LLM_API_KEY")
        .unwrap_or("")
        .to_string()
}

fn default_llm_max_tokens() -> u32 {
    option_env!("LINKLINK_DEFAULT_LLM_MAX_TOKENS")
        .and_then(|s| s.parse().ok())
        .unwrap_or(8192)
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            base_url: default_llm_base_url(),
            model: default_llm_model(),
            api_key: default_llm_api_key(),
            max_tokens: default_llm_max_tokens(),
        }
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            host: default_host(),
            port: default_port(),
            extract_debounce_secs: default_debounce_secs(),
            auto_check_updates: default_auto_check_updates(),
            llm: LlmConfig::default(),
            proxy: ProxyConfig::default(),
            embedding: EmbeddingConfig::default(),
        }
    }
}

impl Config {
    pub fn data_dir() -> PathBuf {
        if let Ok(dir) = std::env::var("LINKLINK_DATA_DIR") {
            if !dir.trim().is_empty() {
                return PathBuf::from(dir);
            }
        }
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".linklink")
    }

    pub fn load(data_dir: &Path) -> Self {
        let config_path = data_dir.join("config.toml");
        let mut cfg = if let Ok(text) = std::fs::read_to_string(&config_path) {
            toml::from_str::<Config>(&text).unwrap_or_else(|e| {
                // Do not print the TOML error itself: it can contain a line with credentials.
                let _ = e;
                tracing::warn!("config.toml 解析失败，使用默认配置");
                Config::default()
            })
        } else {
            Config::default()
        };

        if let Ok(v) = std::env::var("LINKLINK_PORT") {
            if let Ok(p) = v.parse::<u16>() {
                cfg.port = p;
            }
        }
        if let Ok(v) = std::env::var("LINKLINK_DEBOUNCE_SECS") {
            if let Ok(s) = v.parse::<u64>() {
                cfg.extract_debounce_secs = s;
            }
        }
        if let Ok(v) = std::env::var("LINKLINK_LLM_BASE_URL") {
            if !v.trim().is_empty() {
                cfg.llm.base_url = v;
            }
        }
        if let Ok(v) = std::env::var("LINKLINK_LLM_MODEL") {
            if !v.trim().is_empty() {
                cfg.llm.model = v;
            }
        }
        if let Ok(v) = std::env::var("LINKLINK_LLM_API_KEY") {
            cfg.llm.api_key = v;
        }
        if let Ok(v) = std::env::var("LINKLINK_LLM_MAX_TOKENS") {
            if let Ok(m) = v.parse::<u32>() {
                cfg.llm.max_tokens = m;
            }
        }

        cfg
    }

    pub fn ensure_default_config_file(data_dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(data_dir)?;
        let config_path = data_dir.join("config.toml");
        if !config_path.exists() {
            let cfg = Config::default();
            cfg.write_to_file(&config_path)?;
        }
        Ok(())
    }

    pub fn save(&self, data_dir: &Path) -> Result<(), String> {
        std::fs::create_dir_all(data_dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
        let config_path = data_dir.join("config.toml");
        self.write_to_file(&config_path)
            .map_err(|e| format!("写入 config.toml 失败: {e}"))
    }

    fn write_to_file(&self, config_path: &Path) -> std::io::Result<()> {
        let content = format!(
            "# 连连看 (linklink) 配置文件
# 在界面设置中修改 LLM 参数会实时生效并自动写回此文件。
# 环境变量（LINKLINK_*）在启动时优先级更高。

host = {:?}
port = {}
extract_debounce_secs = {}
auto_check_updates = {}

[llm]
base_url = {:?}
model = {:?}
api_key = {:?}
max_tokens = {}
",
            self.host,
            self.port,
            self.extract_debounce_secs,
            self.auto_check_updates,
            self.llm.base_url,
            self.llm.model,
            self.llm.api_key,
            self.llm.max_tokens,
        );
        let proxy = toml::to_string(&self.proxy).map_err(std::io::Error::other)?;
        let content = format!("{}\n[proxy]\n{}", content, proxy);
        let embedding = toml::to_string(&self.embedding).map_err(std::io::Error::other)?;
        let content = format!("{}\n[embedding]\n{}", content, embedding);
        std::fs::write(config_path, content)
    }

    pub fn base_url(&self) -> String {
        format!("http://{}:{}", self.host, self.port)
    }

    pub fn is_llm_configured(&self) -> bool {
        let url = self.llm.base_url.trim();
        let model = self.llm.model.trim();
        if url.is_empty() || model.is_empty() {
            return false;
        }
        // Public OpenAI endpoint requires an API key; local/private endpoints may use empty or "not-needed".
        if url.contains("api.openai.com") && self.llm.api_key.trim().is_empty() {
            return false;
        }
        true
    }

    pub fn masked_api_key(&self) -> String {
        let key = self.llm.api_key.trim();
        if key.is_empty() {
            return "(未配置)".to_string();
        }
        if key == "not-needed" {
            return "not-needed".to_string();
        }
        if key.len() <= 8 {
            return "****".to_string();
        }
        format!("{}****{}", &key[..4], &key[key.len() - 4..])
    }
}
