use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryKind {
    Preference,
    Decision,
    Convention,
    Pitfall,
    Todo,
}

impl MemoryKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            MemoryKind::Preference => "preference",
            MemoryKind::Decision => "decision",
            MemoryKind::Convention => "convention",
            MemoryKind::Pitfall => "pitfall",
            MemoryKind::Todo => "todo",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_lowercase().as_str() {
            "preference" | "偏好" => Some(Self::Preference),
            "decision" | "决策" => Some(Self::Decision),
            "convention" | "约定" => Some(Self::Convention),
            "pitfall" | "踩坑" => Some(Self::Pitfall),
            "todo" | "待办" => Some(Self::Todo),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryStatus {
    Active,
    Superseded,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryRevision {
    pub timestamp: i64,
    pub action: String,
    pub previous_title: String,
    pub previous_content: String,
    #[serde(default)]
    pub source_session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Memory {
    pub id: String,
    pub kind: MemoryKind,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub status: MemoryStatus,
    #[serde(default)]
    pub superseded_by: Option<String>,
    #[serde(default)]
    pub supersedes: Option<String>,
    #[serde(default)]
    pub source_session_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub history: Vec<MemoryRevision>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default)]
    pub external_id: Option<String>,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default = "default_active_status")]
    pub status: String,
    pub started_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub ended_at: Option<i64>,
    #[serde(default)]
    pub message_count: usize,
}

fn default_source() -> String {
    "opencode".to_string()
}

fn default_active_status() -> String {
    "active".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub external_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingJob {
    pub session_id: String,
    pub scheduled_at: i64,
    pub attempts: u32,
    pub next_run_at: i64,
    #[serde(default)]
    pub last_error: Option<String>,
    pub created_at: i64,
    #[serde(default)]
    pub revision: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum IngestEvent {
    SessionStart {
        session_id: String,
        #[serde(default)]
        source: Option<String>,
        #[serde(default)]
        project: String,
        #[serde(default)]
        cwd: String,
        #[serde(default)]
        title: String,
    },
    SessionRename {
        session_id: String,
        title: String,
    },
    UserPrompt {
        session_id: String,
        content: String,
        #[serde(default)]
        message_id: Option<String>,
        #[serde(default)]
        project: String,
        #[serde(default)]
        cwd: String,
    },
    AssistantText {
        session_id: String,
        content: String,
        #[serde(default)]
        message_id: Option<String>,
        #[serde(default)]
        project: String,
        #[serde(default)]
        cwd: String,
    },
    TurnCompleted {
        session_id: String,
    },
    SessionEnd {
        session_id: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LiveEvent {
    VectorsUpdated,
    MemoryUpdated { id: String },
    SessionUpdated { id: String },
    StatusUpdated { pending_jobs: usize },
    ImportProgress {
        run_id: String,
        status: String,
        total: usize,
        processed: usize,
        imported: usize,
        skipped: usize,
        failed: usize,
        current_title: String,
    },
    SettingsUpdated,
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn new_id(prefix: &str) -> String {
    format!("{}_{}", prefix, ulid::Ulid::new().to_string().to_lowercase())
}
