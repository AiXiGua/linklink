use super::{DiscoveredSession, NormalizedMessage, NormalizedSession, ScanFilter, SessionAdapter};
use chrono::DateTime;
use serde_json::Value;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

/// Read-only adapter for Grok Build local sessions.
/// Sessions live under <grok_home>/sessions/<url-encoded-cwd>/<session_id>/
/// containing summary.json (metadata) and updates.jsonl (ACP session/update notifications).
pub struct GrokBuildAdapter {
    pub custom_grok_home: Option<PathBuf>,
}

impl GrokBuildAdapter {
    pub fn new(custom_grok_home: Option<PathBuf>) -> Self {
        Self { custom_grok_home }
    }

    pub fn resolve_grok_home(&self) -> Option<PathBuf> {
        if let Some(p) = &self.custom_grok_home {
            return Some(p.clone());
        }
        if let Ok(env) = std::env::var("GROK_HOME") {
            if !env.trim().is_empty() {
                return Some(PathBuf::from(env));
            }
        }
        dirs::home_dir().map(|h| h.join(".grok"))
    }

    fn sessions_root(&self) -> Option<PathBuf> {
        self.resolve_grok_home().map(|h| h.join("sessions"))
    }
}

fn parse_rfc3339_ms(s: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

fn file_mtime_ms(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn infer_project(cwd: &str) -> String {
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

impl SessionAdapter for GrokBuildAdapter {
    fn source_id(&self) -> &'static str {
        "grok_build"
    }

    fn display_name(&self) -> &'static str {
        "Grok Build"
    }

    fn discover(&self, filter: &ScanFilter) -> Result<Vec<DiscoveredSession>, String> {
        let Some(root) = self.sessions_root() else {
            return Ok(vec![]);
        };
        if !root.is_dir() {
            return Ok(vec![]);
        }

        let mut out = Vec::new();
        let cwd_buckets = match fs::read_dir(&root) {
            Ok(rd) => rd,
            Err(_) => return Ok(vec![]),
        };

        for bucket_entry in cwd_buckets.flatten() {
            let bucket_path = bucket_entry.path();
            if !bucket_path.is_dir() {
                continue;
            }
            let decoded_bucket_cwd = bucket_entry
                .file_name()
                .to_str()
                .and_then(|s| urlencoding::decode(s).ok().map(|c| c.into_owned()))
                .unwrap_or_default();

            let Ok(sessions) = fs::read_dir(&bucket_path) else {
                continue;
            };
            for sess_entry in sessions.flatten() {
                let sess_dir = sess_entry.path();
                if !sess_dir.is_dir() {
                    continue;
                }
                let updates_path = sess_dir.join("updates.jsonl");
                if !updates_path.is_file() {
                    continue;
                }

                let sid = sess_entry.file_name().to_string_lossy().to_string();
                let summary_path = sess_dir.join("summary.json");
                let summary_val: Option<Value> = fs::read_to_string(&summary_path)
                    .ok()
                    .and_then(|txt| serde_json::from_str(&txt).ok());

                let cwd = summary_val
                    .as_ref()
                    .and_then(|v| v.pointer("/info/cwd").and_then(|x| x.as_str()))
                    .map(|s| s.to_string())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| decoded_bucket_cwd.clone());

                let title = summary_val
                    .as_ref()
                    .and_then(|v| v.get("session_summary").and_then(|x| x.as_str()))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("Grok Build 会话 {}", &sid[..sid.len().min(8)]));

                let mtime = file_mtime_ms(&updates_path);
                let started_at = summary_val
                    .as_ref()
                    .and_then(|v| v.get("created_at").and_then(|x| x.as_str()))
                    .and_then(parse_rfc3339_ms)
                    .unwrap_or(mtime);
                let updated_at = summary_val
                    .as_ref()
                    .and_then(|v| v.get("updated_at").and_then(|x| x.as_str()))
                    .and_then(parse_rfc3339_ms)
                    .unwrap_or(mtime);
                let num_messages = summary_val
                    .as_ref()
                    .and_then(|v| v.get("num_messages").and_then(|x| x.as_u64()))
                    .unwrap_or(1) as usize;

                if let Some(since) = filter.since_ms {
                    if updated_at < since {
                        continue;
                    }
                }

                out.push(DiscoveredSession {
                    source: self.source_id().to_string(),
                    external_id: sid,
                    title,
                    project: infer_project(&cwd),
                    cwd,
                    started_at,
                    updated_at,
                    message_count_hint: num_messages.max(1),
                    locator: updates_path.to_string_lossy().to_string(),
                    already_imported: false,
                });
            }
        }

        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(out)
    }

    fn read_session(&self, item: &DiscoveredSession) -> Result<NormalizedSession, String> {
        let path = Path::new(&item.locator);
        let file =
            File::open(path).map_err(|e| format!("读取 {} 失败: {}", path.display(), e))?;
        let reader = BufReader::new(file);

        let mut messages: Vec<NormalizedMessage> = Vec::new();
        let mut current_role: Option<&'static str> = None;
        let mut current_buf = String::new();
        let mut current_ts = item.started_at;
        let mut seq = 0usize;

        let flush = |role_opt: &mut Option<&'static str>,
                     buf: &mut String,
                     ts: i64,
                     seq: &mut usize,
                     out: &mut Vec<NormalizedMessage>| {
            if let Some(role) = role_opt.take() {
                let trimmed = buf.trim().to_string();
                buf.clear();
                if !trimmed.is_empty() {
                    *seq += 1;
                    out.push(NormalizedMessage {
                        role: role.to_string(),
                        content: trimmed,
                        external_id: Some(format!("gb_{}", *seq)),
                        created_at: ts,
                    });
                }
            }
        };

        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
            if method != "session/update" {
                continue;
            }
            let Some(params) = v.get("params") else {
                continue;
            };
            let ts = params
                .pointer("/_meta/timestamp")
                .or_else(|| params.pointer("/meta/timestamp"))
                .and_then(|t| t.as_str())
                .and_then(parse_rfc3339_ms)
                .unwrap_or(current_ts + 10);

            let Some(update) = params.get("update") else {
                continue;
            };
            let kind = update
                .get("sessionUpdate")
                .and_then(|k| k.as_str())
                .unwrap_or("");

            let chunk_role = match kind {
                "user_message_chunk" => Some("user"),
                "agent_message_chunk" => Some("assistant"),
                _ => None,
            };

            let Some(role) = chunk_role else {
                continue;
            };

            let text = update
                .get("content")
                .and_then(|c| {
                    let is_text = c
                        .get("type")
                        .and_then(|t| t.as_str())
                        .map(|t| t == "text")
                        .unwrap_or(true);
                    if is_text {
                        c.get("text").and_then(|t| t.as_str())
                    } else {
                        None
                    }
                })
                .unwrap_or("");

            if text.is_empty() {
                continue;
            }

            if current_role != Some(role) {
                flush(&mut current_role, &mut current_buf, current_ts, &mut seq, &mut messages);
                current_role = Some(role);
                current_ts = ts;
            }
            current_buf.push_str(text);
        }

        flush(&mut current_role, &mut current_buf, current_ts, &mut seq, &mut messages);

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grok_build_adapter_reads_summary_and_updates_jsonl() {
        let dir = tempfile::tempdir().unwrap();
        let encoded_cwd = urlencoding::encode("/workspace/repos/linklink");
        let sess_dir = dir
            .path()
            .join("sessions")
            .join(encoded_cwd.as_ref())
            .join("019fa651");
        fs::create_dir_all(&sess_dir).unwrap();

        fs::write(
            sess_dir.join("summary.json"),
            r#"{
                "info": { "cwd": "/workspace/repos/linklink" },
                "session_summary": "设计浅色关系图谱",
                "created_at": "2026-12-29T10:00:00Z",
                "updated_at": "2026-12-29T10:15:00Z",
                "num_messages": 2
            }"#,
        )
        .unwrap();

        let updates = [
            r#"{"method":"session/update","params":{"sessionId":"019fa651","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"把界面改成浅色"}}}}"#,
            r#"{"method":"session/update","params":{"sessionId":"019fa651","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"并且支持关系图谱"}}}}"#,
            r#"{"method":"session/update","params":{"sessionId":"019fa651","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"好的，采用瓷白背景与高亮连线。"}}}}"#,
        ]
        .join("\n");
        fs::write(sess_dir.join("updates.jsonl"), updates).unwrap();

        let adapter = GrokBuildAdapter::new(Some(dir.path().to_path_buf()));
        let found = adapter.discover(&ScanFilter::default()).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].title, "设计浅色关系图谱");
        assert_eq!(found[0].project, "linklink");

        let norm = adapter.read_session(&found[0]).unwrap();
        assert_eq!(norm.messages.len(), 2);
        assert_eq!(norm.messages[0].role, "user");
        assert_eq!(norm.messages[0].content, "把界面改成浅色并且支持关系图谱");
        assert_eq!(norm.messages[1].role, "assistant");
        assert!(norm.messages[1].content.contains("瓷白背景"));
    }
}