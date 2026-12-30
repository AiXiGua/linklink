use crate::model::{Memory, MemoryStatus, Message, PendingJob, Session};
use redb::{Database, ReadableTable, TableDefinition};
use std::path::Path;

const SESSIONS: TableDefinition<&str, &[u8]> = TableDefinition::new("sessions");
const MESSAGES: TableDefinition<&str, &[u8]> = TableDefinition::new("messages");
const MEMORIES: TableDefinition<&str, &[u8]> = TableDefinition::new("memories");
const PENDING_JOBS: TableDefinition<&str, &[u8]> = TableDefinition::new("pending_jobs");

pub struct Store {
    db: Database,
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct StoreCounts {
    pub memories_active: usize,
    pub memories_superseded: usize,
    pub sessions: usize,
    pub pending_jobs: usize,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {e}"))?;
        }
        let db = Database::create(path).map_err(|e| format!("打开 redb 失败: {e}"))?;
        let tx = db.begin_write().map_err(|e| e.to_string())?;
        {
            let _ = tx.open_table(SESSIONS).map_err(|e| e.to_string())?;
            let _ = tx.open_table(MESSAGES).map_err(|e| e.to_string())?;
            let _ = tx.open_table(MEMORIES).map_err(|e| e.to_string())?;
            let _ = tx.open_table(PENDING_JOBS).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Self { db })
    }

    pub fn upsert_session(&self, session: &Session) -> Result<(), String> {
        let bytes = serde_json::to_vec(session).map_err(|e| e.to_string())?;
        let tx = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = tx.open_table(SESSIONS).map_err(|e| e.to_string())?;
            table
                .insert(session.id.as_str(), bytes.as_slice())
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn get_session(&self, id: &str) -> Result<Option<Session>, String> {
        let tx = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = tx.open_table(SESSIONS).map_err(|e| e.to_string())?;
        match table.get(id).map_err(|e| e.to_string())? {
            Some(v) => Ok(Some(
                serde_json::from_slice(v.value()).map_err(|e| e.to_string())?,
            )),
            None => Ok(None),
        }
    }

    pub fn list_sessions(&self) -> Result<Vec<Session>, String> {
        let tx = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = tx.open_table(SESSIONS).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (_, val) = item.map_err(|e| e.to_string())?;
            if let Ok(s) = serde_json::from_slice::<Session>(val.value()) {
                out.push(s);
            }
        }
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(out)
    }

    pub fn append_message(&self, msg: &Message) -> Result<bool, String> {
        let existing = self.list_session_messages(&msg.session_id)?;
        if let Some(ext_id) = &msg.external_id {
            if !ext_id.is_empty()
                && existing
                    .iter()
                    .any(|m| m.role == msg.role && m.external_id.as_deref() == Some(ext_id.as_str()))
            {
                return Ok(false);
            }
        }
        if let Some(last) = existing.last() {
            if last.role == msg.role && last.content == msg.content && (msg.created_at - last.created_at).abs() < 3000 {
                return Ok(false);
            }
        }

        let key = format!("{}:{:016}:{}", msg.session_id, msg.created_at.max(0), msg.id);
        let bytes = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
        let tx = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = tx.open_table(MESSAGES).map_err(|e| e.to_string())?;
            table
                .insert(key.as_str(), bytes.as_slice())
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub fn list_session_messages(&self, session_id: &str) -> Result<Vec<Message>, String> {
        let prefix = format!("{}:", session_id);
        let tx = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = tx.open_table(MESSAGES).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.range(prefix.as_str()..).map_err(|e| e.to_string())? {
            let (k, v) = item.map_err(|e| e.to_string())?;
            if !k.value().starts_with(&prefix) {
                break;
            }
            if let Ok(m) = serde_json::from_slice::<Message>(v.value()) {
                out.push(m);
            }
        }
        Ok(out)
    }

    pub fn put_memory(&self, memory: &Memory) -> Result<(), String> {
        let bytes = serde_json::to_vec(memory).map_err(|e| e.to_string())?;
        let tx = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = tx.open_table(MEMORIES).map_err(|e| e.to_string())?;
            table
                .insert(memory.id.as_str(), bytes.as_slice())
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn get_memory(&self, id: &str) -> Result<Option<Memory>, String> {
        let tx = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = tx.open_table(MEMORIES).map_err(|e| e.to_string())?;
        match table.get(id).map_err(|e| e.to_string())? {
            Some(v) => Ok(Some(
                serde_json::from_slice(v.value()).map_err(|e| e.to_string())?,
            )),
            None => Ok(None),
        }
    }

    pub fn list_memories(&self) -> Result<Vec<Memory>, String> {
        let tx = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = tx.open_table(MEMORIES).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (_, val) = item.map_err(|e| e.to_string())?;
            if let Ok(m) = serde_json::from_slice::<Memory>(val.value()) {
                out.push(m);
            }
        }
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(out)
    }

    pub fn list_memories_by_session(&self, session_id: &str) -> Result<Vec<Memory>, String> {
        let all = self.list_memories()?;
        Ok(all
            .into_iter()
            .filter(|m| m.source_session_id.as_deref() == Some(session_id))
            .collect())
    }

    pub fn upsert_pending_job(&self, job: &PendingJob) -> Result<(), String> {
        let bytes = serde_json::to_vec(job).map_err(|e| e.to_string())?;
        let tx = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = tx.open_table(PENDING_JOBS).map_err(|e| e.to_string())?;
            table
                .insert(job.session_id.as_str(), bytes.as_slice())
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn list_all_pending_jobs(&self) -> Result<Vec<PendingJob>, String> {
        let tx = self.db.begin_read().map_err(|e| e.to_string())?;
        let table = tx.open_table(PENDING_JOBS).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in table.iter().map_err(|e| e.to_string())? {
            let (_, val) = item.map_err(|e| e.to_string())?;
            if let Ok(j) = serde_json::from_slice::<PendingJob>(val.value()) {
                out.push(j);
            }
        }
        out.sort_by(|a, b| a.next_run_at.cmp(&b.next_run_at));
        Ok(out)
    }

    pub fn list_due_jobs(&self, now_ms: i64) -> Result<Vec<PendingJob>, String> {
        Ok(self
            .list_all_pending_jobs()?
            .into_iter()
            .filter(|j| j.next_run_at <= now_ms)
            .collect())
    }

    pub fn delete_pending_job(&self, session_id: &str) -> Result<(), String> {
        let tx = self.db.begin_write().map_err(|e| e.to_string())?;
        {
            let mut table = tx.open_table(PENDING_JOBS).map_err(|e| e.to_string())?;
            let _ = table.remove(session_id).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn counts(&self) -> Result<StoreCounts, String> {
        let memories = self.list_memories()?;
        let memories_active = memories
            .iter()
            .filter(|m| m.status == MemoryStatus::Active)
            .count();
        let memories_superseded = memories.len() - memories_active;
        let sessions = self.list_sessions()?.len();
        let pending_jobs = self.list_all_pending_jobs()?.len();
        Ok(StoreCounts {
            memories_active,
            memories_superseded,
            sessions,
            pending_jobs,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{new_id, now_ms, MemoryKind};

    #[test]
    fn crud_and_persistence_work() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("data.redb");

        let sid = "sess_1".to_string();
        let mid = new_id("mem");
        {
            let store = Store::open(&db_path).unwrap();
            let now = now_ms();
            store
                .upsert_session(&Session {
                    id: sid.clone(),
                    project: "linklink".into(),
                    cwd: "/tmp/linklink".into(),
                    title: "初始化测试".into(),
                    summary: String::new(),
                    status: "active".into(),
                    started_at: now,
                    updated_at: now,
                    ended_at: None,
                    message_count: 1,
                })
                .unwrap();

            let msg = Message {
                id: new_id("msg"),
                session_id: sid.clone(),
                role: "user".into(),
                content: "请用纯 Rust 实现".into(),
                external_id: Some("ext_1".into()),
                created_at: now,
            };
            assert!(store.append_message(&msg).unwrap());
            // Dedup same external_id
            assert!(!store.append_message(&msg).unwrap());

            store
                .put_memory(&Memory {
                    id: mid.clone(),
                    kind: MemoryKind::Decision,
                    title: "采用纯 Rust".into(),
                    content: "不引入 SQLite 和 ONNX".into(),
                    project: "linklink".into(),
                    tags: vec!["rust".into()],
                    status: MemoryStatus::Active,
                    superseded_by: None,
                    supersedes: None,
                    source_session_id: Some(sid.clone()),
                    created_at: now,
                    updated_at: now,
                    history: vec![],
                })
                .unwrap();

            store
                .upsert_pending_job(&PendingJob {
                    session_id: sid.clone(),
                    scheduled_at: now,
                    attempts: 0,
                    next_run_at: now,
                    last_error: None,
                    created_at: now,
                })
                .unwrap();
        }

        // Reopen to verify persistence
        let store = Store::open(&db_path).unwrap();
        assert!(store.get_session(&sid).unwrap().is_some());
        assert_eq!(store.list_session_messages(&sid).unwrap().len(), 1);
        assert_eq!(store.get_memory(&mid).unwrap().unwrap().title, "采用纯 Rust");
        assert_eq!(store.list_all_pending_jobs().unwrap().len(), 1);
    }
}
