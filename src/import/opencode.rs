use super::{DiscoveredSession, NormalizedMessage, NormalizedSession, ScanFilter, SessionAdapter};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Turn a user-picked path (a db file, the `opencode` data dir, or a home /
/// parent dir) into candidate database files.
fn resolve_opencode_selection(p: &Path) -> Vec<PathBuf> {
    let p = super::paths::clean_user_path(&p.to_string_lossy());
    if p.is_file() {
        return vec![p];
    }
    let mut out = vec![
        p.join("opencode.db"),
        p.join("opencode").join("opencode.db"),
        p.join(".local").join("share").join("opencode").join("opencode.db"),
        p.join("share").join("opencode").join("opencode.db"),
    ];
    // Channel builds name the db `opencode-<channel>.db`.
    if let Ok(rd) = std::fs::read_dir(&p) {
        let mut extra: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|f| {
                f.is_file()
                    && f.file_name()
                        .and_then(|n| n.to_str())
                        .map(|n| n.starts_with("opencode") && n.ends_with(".db"))
                        .unwrap_or(false)
            })
            .collect();
        extra.sort();
        out.extend(extra);
    }
    if p.extension().map(|e| e == "db").unwrap_or(false) {
        out.insert(0, p.clone());
    }
    out
}

pub struct OpenCodeAdapter {
    pub custom_db_path: Option<PathBuf>,
    #[allow(dead_code)]
    pub server_url: Option<String>,
}

impl OpenCodeAdapter {
    pub fn new(custom_db_path: Option<PathBuf>, server_url: Option<String>) -> Self {
        Self {
            custom_db_path,
            server_url: server_url.filter(|s| !s.trim().is_empty()),
        }
    }

    /// Candidate database locations, most authoritative first.
    /// OpenCode (Node/Bun) stores data in `$XDG_DATA_HOME/opencode` or
    /// `~/.local/share/opencode` on every platform, including native Windows
    /// (`%USERPROFILE%\.local\share\opencode`). `%OPENCODE_DB%` overrides the
    /// database path. AppData locations are probed as a fallback only.
    pub fn candidate_db_paths(&self) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = Vec::new();
        let push = |out: &mut Vec<PathBuf>, p: PathBuf| {
            if !out.contains(&p) {
                out.push(p);
            }
        };
        if let Some(p) = &self.custom_db_path {
            for c in resolve_opencode_selection(p) {
                push(&mut out, c);
            }
            return out;
        }
        if let Some(db) = super::paths::env_dir("OPENCODE_DB") {
            let db = super::paths::clean_user_path(&db.to_string_lossy());
            if db.is_absolute() {
                push(&mut out, db);
            } else {
                for home in super::paths::home_candidates() {
                    push(&mut out, home.join(".local").join("share").join("opencode").join(&db));
                }
                if let Some(xdg) = super::paths::env_dir("XDG_DATA_HOME") {
                    push(&mut out, xdg.join("opencode").join(&db));
                }
            }
        }
        if let Some(xdg) = super::paths::env_dir("XDG_DATA_HOME") {
            push(&mut out, xdg.join("opencode").join("opencode.db"));
        }
        for home in super::paths::home_candidates() {
            push(&mut out, home.join(".local").join("share").join("opencode").join("opencode.db"));
        }
        if let Some(local_data) = dirs::data_local_dir() {
            push(&mut out, local_data.join("opencode").join("opencode.db"));
        }
        if let Some(roaming) = dirs::data_dir() {
            push(&mut out, roaming.join("opencode").join("opencode.db"));
        }
        if cfg!(windows) {
            for var in ["LOCALAPPDATA", "APPDATA"] {
                if let Some(d) = super::paths::env_dir(var) {
                    push(&mut out, d.join("opencode").join("opencode.db"));
                }
            }
            for home in super::paths::wsl_home_candidates() {
                push(&mut out, home.join(".local").join("share").join("opencode").join("opencode.db"));
            }
        }
        out
    }

    pub fn find_existing_db(&self) -> Option<PathBuf> {
        self.candidate_db_paths().into_iter().find(|p| p.is_file())
    }

    fn open_ro(path: &Path) -> Result<Connection, String> {
        Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| format!("只读打开 OpenCode 数据库 {} 失败: {}", path.display(), e))
    }

    fn discover_from_sqlite(
        &self,
        db_path: &Path,
        filter: &ScanFilter,
    ) -> Result<Vec<DiscoveredSession>, String> {
        let conn = Self::open_ro(db_path)?;
        let has_table: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='session_v2'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if !has_table {
            return Err("数据库中未找到 OpenCode v2 的 session_v2 表".to_string());
        }

        let mut stmt = conn
            .prepare(
                "SELECT s.id, COALESCE(s.title, ''), COALESCE(s.directory, ''), \
                 COALESCE(s.time_created, 0), COALESCE(s.time_updated, 0), \
                 (SELECT COUNT(*) FROM session_message m WHERE m.session_id = s.id) as msg_cnt \
                 FROM session_v2 s \
                 WHERE s.parent_id IS NULL \
                 ORDER BY s.time_updated DESC",
            )
            .map_err(|e| format!("查询 OpenCode 会话列表失败: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let title: String = row.get(1)?;
                let directory: String = row.get(2)?;
                let created_at: i64 = row.get(3)?;
                let updated_at: i64 = row.get(4)?;
                let msg_cnt: i64 = row.get(5)?;
                Ok((id, title, directory, created_at, updated_at, msg_cnt))
            })
            .map_err(|e| format!("读取 OpenCode 会话行失败: {e}"))?;

        let mut out = Vec::new();
        for row in rows.flatten() {
            let (id, title, cwd, started_at, updated_at, msg_cnt) = row;
            if msg_cnt <= 0 {
                continue;
            }
            if let Some(since) = filter.since_ms {
                if updated_at < since {
                    continue;
                }
            }
            let project = infer_project_from_cwd(&cwd);
            out.push(DiscoveredSession {
                source: self.source_id().to_string(),
                external_id: id,
                title: if title.trim().is_empty() {
                    "未命名 OpenCode 会话".to_string()
                } else {
                    title
                },
                project,
                cwd,
                started_at,
                updated_at,
                message_count_hint: msg_cnt.max(0) as usize,
                locator: db_path.to_string_lossy().to_string(),
                already_imported: false,
            });
        }
        Ok(out)
    }

    fn read_from_sqlite(&self, item: &DiscoveredSession) -> Result<NormalizedSession, String> {
        let db_path = Path::new(&item.locator);
        let conn = Self::open_ro(db_path)?;

        let mut msg_stmt = conn
            .prepare(
                "SELECT id, type, time_created, data FROM session_message \
                 WHERE session_id = ?1 ORDER BY seq ASC, time_created ASC",
            )
            .map_err(|e| format!("查询 OpenCode 消息失败: {e}"))?;

        let raw_messages: Vec<(String, String, i64, String)> = msg_stmt
            .query_map([item.external_id.as_str()], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .map_err(|e| format!("读取 OpenCode 消息失败: {e}"))?
            .flatten()
            .collect();

        let mut parts_by_msg: std::collections::HashMap<String, Vec<String>> =
            std::collections::HashMap::new();
        if let Ok(mut part_stmt) = conn.prepare(
            "SELECT message_id, type, data FROM session_part \
             WHERE session_id = ?1 ORDER BY ordinal ASC",
        ) {
            if let Ok(rows) = part_stmt.query_map([item.external_id.as_str()], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            }) {
                for row in rows.flatten() {
                    let (msg_id, part_type, data_json) = row;
                    if part_type == "text" {
                        if let Some(txt) = extract_text_from_json(&data_json) {
                            parts_by_msg.entry(msg_id).or_default().push(txt);
                        }
                    }
                }
            }
        }

        let mut messages = Vec::new();
        for (msg_id, msg_type, created_at, data_json) in raw_messages {
            let role = match msg_type.as_str() {
                "user" => "user",
                "assistant" => "assistant",
                _ => continue,
            };

            let content = if role == "user" {
                extract_user_text(&data_json)
                    .or_else(|| parts_by_msg.get(&msg_id).map(|v| v.join("\n\n")))
            } else {
                parts_by_msg
                    .get(&msg_id)
                    .map(|v| v.join("\n\n"))
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| extract_text_from_json(&data_json))
            };

            if let Some(text) = content {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    messages.push(NormalizedMessage {
                        role: role.to_string(),
                        content: trimmed.to_string(),
                        external_id: Some(msg_id),
                        created_at,
                    });
                }
            }
        }

        Ok(NormalizedSession {
            source: self.source_id().to_string(),
            external_id: item.external_id.clone(),
            project: item.project.clone(),
            cwd: item.cwd.clone(),
            title: item.title.clone(),
            started_at: item.started_at,
            updated_at: item.updated_at,
            messages,
        })
    }
}

fn infer_project_from_cwd(cwd: &str) -> String {
    let trimmed = cwd.trim().trim_end_matches(&['/', '\\'][..]);
    if trimmed.is_empty() {
        return String::new();
    }
    trimmed
        .rsplit(|c| c == '/' || c == '\\')
        .next()
        .unwrap_or("")
        .to_string()
}

fn extract_text_from_json(raw: &str) -> Option<String> {
    let v: Value = serde_json::from_str(raw).ok()?;
    if let Some(s) = v.get("text").and_then(|x| x.as_str()) {
        if !s.trim().is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(s) = v.get("content").and_then(|x| x.as_str()) {
        if !s.trim().is_empty() {
            return Some(s.to_string());
        }
    }
    None
}

fn extract_user_text(raw: &str) -> Option<String> {
    let v: Value = serde_json::from_str(raw).ok()?;
    if let Some(s) = v.get("text").and_then(|x| x.as_str()) {
        if !s.trim().is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(s) = v.get("prompt").and_then(|x| x.as_str()) {
        if !s.trim().is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(arr) = v.get("content").and_then(|x| x.as_array()) {
        let mut pieces = Vec::new();
        for item in arr {
            let is_text = item
                .get("type")
                .and_then(|t| t.as_str())
                .map(|t| t == "text")
                .unwrap_or(true);
            if is_text {
                if let Some(t) = item.get("text").and_then(|x| x.as_str()) {
                    if !t.trim().is_empty() {
                        pieces.push(t.to_string());
                    }
                }
            }
        }
        if !pieces.is_empty() {
            return Some(pieces.join("\n"));
        }
    }
    if let Some(s) = v.get("content").and_then(|x| x.as_str()) {
        if !s.trim().is_empty() {
            return Some(s.to_string());
        }
    }
    None
}

impl SessionAdapter for OpenCodeAdapter {
    fn source_id(&self) -> &'static str {
        "opencode"
    }

    fn display_name(&self) -> &'static str {
        "OpenCode v2"
    }

    fn discover(&self, filter: &ScanFilter) -> Result<Vec<DiscoveredSession>, String> {
        if let Some(db_path) = self.find_existing_db() {
            return self.discover_from_sqlite(&db_path, filter);
        }
        Ok(vec![])
    }

    fn read_session(&self, item: &DiscoveredSession) -> Result<NormalizedSession, String> {
        self.read_from_sqlite(item)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_sqlite_readonly_import() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("opencode.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            r#"CREATE TABLE session_v2 (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                parent_id TEXT,
                directory TEXT NOT NULL,
                title TEXT NOT NULL,
                time_created INTEGER NOT NULL,
                time_updated INTEGER NOT NULL
            );
            CREATE TABLE session_message (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                type TEXT NOT NULL,
                time_created INTEGER NOT NULL,
                data TEXT NOT NULL
            );
            CREATE TABLE session_part (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                message_id TEXT NOT NULL,
                ordinal INTEGER NOT NULL,
                type TEXT NOT NULL,
                data TEXT NOT NULL
            );
            INSERT INTO session_v2 VALUES ('sess-1', 'proj-1', NULL, '/workspace/demo-app', '修复构建', 1700000000000, 1700000010000);
            INSERT INTO session_message VALUES ('m1', 'sess-1', 1, 'user', 1700000001000, '{"text":"为什么 cargo build 卡住？"}');
            INSERT INTO session_message VALUES ('m2', 'sess-1', 2, 'assistant', 1700000005000, '{}');
            INSERT INTO session_part VALUES ('p1', 'sess-1', 'm2', 1, 'text', '{"text":"因为链接器缺少 crt-static 标志。"}');
            INSERT INTO session_part VALUES ('p2', 'sess-1', 'm2', 2, 'tool', '{"name":"bash"}');"#,
        )
        .unwrap();
        drop(conn);

        let adapter = OpenCodeAdapter::new(Some(db_path), None);
        let found = adapter.discover(&ScanFilter::default()).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].project, "demo-app");
        assert_eq!(found[0].message_count_hint, 2);

        let sess = adapter.read_session(&found[0]).unwrap();
        assert_eq!(sess.messages.len(), 2);
        assert_eq!(sess.messages[0].role, "user");
        assert!(sess.messages[0].content.contains("cargo build"));
        assert_eq!(sess.messages[1].role, "assistant");
        assert!(sess.messages[1].content.contains("crt-static"));
    }
}
