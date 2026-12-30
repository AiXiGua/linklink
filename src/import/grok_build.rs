use super::paths;
use super::{DiscoveredSession, NormalizedMessage, NormalizedSession, ScanFilter, SessionAdapter};
use chrono::DateTime;
use serde_json::Value;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

/// Read-only adapter for Grok Build local sessions.
///
/// Grok Build resolves its data root as `$GROK_HOME` or `<home>/.grok`
/// (`%USERPROFILE%\.grok` on Windows). Sessions live under
/// `<grok_home>/sessions/<encoded-cwd>/<session_id>/` and contain
/// `summary.json` (metadata), `updates.jsonl` (ACP session/update
/// notifications) and `chat_history.jsonl` (model conversation).
pub struct GrokBuildAdapter {
    pub custom_grok_home: Option<PathBuf>,
}

/// Result of probing the filesystem for Grok Build sessions.
#[derive(Debug, Clone, Default)]
pub struct GrokDetection {
    /// Directory that holds the session folders (usually `<grok_home>/sessions`).
    pub sessions_root: Option<PathBuf>,
    /// A Grok Build home that exists but has no sessions directory yet.
    pub home_without_sessions: Option<PathBuf>,
    /// Every path that was checked, in order.
    pub checked: Vec<PathBuf>,
    /// Newer agent-host-daemon root (agent-host-daemon/projects + sessions).
    pub daemon_roots: Vec<PathBuf>,
}

impl GrokBuildAdapter {
    pub fn new(custom_grok_home: Option<PathBuf>) -> Self {
        Self {
            custom_grok_home: custom_grok_home.filter(|p| !p.as_os_str().is_empty()),
        }
    }

    pub fn detect(&self) -> GrokDetection {
        let mut det = GrokDetection::default();
        let mut seen = HashSet::new();
        let custom = self.custom_grok_home.as_deref();

        // A manually chosen folder may itself be the sessions dir or one session dir.
        if let Some(c) = custom {
            let c = paths::clean_user_path(&c.to_string_lossy());
            for probe in [c.clone(), c.join(".grok")] {
                det.checked.push(probe.join("agent-host-daemon"));
                if let Some(d) = super::grok_daemon::daemon_root_for(&probe) {
                    if !det.daemon_roots.contains(&d) {
                        det.daemon_roots.push(d);
                    }
                }
            }
            for probe in [c.clone(), c.join("sessions"), c.join(".grok").join("sessions")] {
                det.checked.push(probe.clone());
                if looks_like_sessions_root(&probe) {
                    det.sessions_root = Some(probe);
                    return det;
                }
            }
            if is_session_dir(&c) {
                det.sessions_root = Some(c);
                return det;
            }
            if !det.daemon_roots.is_empty() {
                return det;
            }
        }

        for home in candidate_homes(custom) {
            let daemon = home.join("agent-host-daemon");
            if !det.checked.contains(&daemon) {
                det.checked.push(daemon.clone());
            }
            if let Some(d) = super::grok_daemon::daemon_root_for(&home) {
                if !det.daemon_roots.contains(&d) {
                    det.daemon_roots.push(d);
                }
            }
            let sessions = home.join("sessions");
            if !seen.insert(sessions.clone()) {
                continue;
            }
            det.checked.push(sessions.clone());
            if det.sessions_root.is_none() && sessions.is_dir() && legacy_root_has_sessions(&sessions) {
                det.sessions_root = Some(sessions);
            }
            if det.home_without_sessions.is_none() && looks_like_grok_home(&home) {
                det.home_without_sessions = Some(home);
            }
        }
        det
    }

    #[allow(dead_code)]
    /// Kept for compatibility: the detected Grok home, else the first candidate.
    pub fn resolve_grok_home(&self) -> Option<PathBuf> {
        let det = self.detect();
        if let Some(r) = det.sessions_root {
            if r.file_name().map(|n| n == "sessions").unwrap_or(false) {
                return r.parent().map(|p| p.to_path_buf()).or(Some(r));
            }
            return Some(r);
        }
        det.home_without_sessions
            .or_else(|| candidate_homes(self.custom_grok_home.as_deref()).into_iter().next())
    }
}

fn candidate_homes(custom: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut push = |p: PathBuf| {
        if !out.contains(&p) {
            out.push(p);
        }
    };
    if let Some(c) = custom {
        let c = paths::clean_user_path(&c.to_string_lossy());
        push(c.clone());
        push(c.join(".grok"));
        return out;
    }
    if let Some(env) = paths::env_dir("GROK_HOME") {
        push(env);
    }
    for home in paths::home_candidates() {
        push(home.join(".grok"));
    }
    if cfg!(windows) {
        for var in ["LOCALAPPDATA", "APPDATA"] {
            if let Some(d) = paths::env_dir(var) {
                push(d.join("grok"));
                push(d.join(".grok"));
            }
        }
        for home in paths::home_candidates() {
            push(home.join("AppData").join("Local").join("grok"));
            push(home.join("AppData").join("Roaming").join("grok"));
        }
        for home in paths::wsl_home_candidates() {
            push(home.join(".grok"));
        }
    }
    out
}

/// A legacy sessions root counts only if it actually contains legacy sessions,
/// so an unrelated/empty "sessions" dir does not hide the daemon format.
fn legacy_root_has_sessions(root: &Path) -> bool {
    for child in subdirs(root) {
        if is_session_dir(&child) || subdirs(&child).iter().any(|g| is_session_dir(g)) {
            return true;
        }
    }
    false
}

fn looks_like_grok_home(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    ["config.toml", "bin", "sessions", "settings.json", "auth.json", "logs", "agent-host-daemon"]
        .iter()
        .any(|n| dir.join(n).exists())
}

fn is_session_dir(dir: &Path) -> bool {
    dir.is_dir()
        && (dir.join("updates.jsonl").is_file()
            || dir.join("chat_history.jsonl").is_file()
            || dir.join("summary.json").is_file())
}

fn subdirs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir)
        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect())
        .unwrap_or_default();
    v.sort();
    v
}

/// A sessions root directly contains session dirs (flat layout) or cwd
/// buckets that contain session dirs.
fn looks_like_sessions_root(dir: &Path) -> bool {
    if !dir.is_dir() || is_session_dir(dir) {
        return false;
    }
    if dir.join(".cwd").is_file() {
        return true;
    }
    let children = subdirs(dir);
    if children.iter().any(|c| is_session_dir(c)) {
        return true;
    }
    if children
        .iter()
        .any(|c| subdirs(c).iter().any(|g| is_session_dir(g)))
    {
        return true;
    }
    // An empty `sessions` directory still counts as detected.
    dir.file_name().map(|n| n == "sessions").unwrap_or(false)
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

/// Decode a cwd bucket directory name. Short paths are URL-encoded
/// (`C%3A%5CUsers%5Cme%5Cproj`); very long paths use `<slug>-<hash>` with the
/// original path stored in a `.cwd` file inside the bucket.
fn decode_bucket_cwd(bucket: &Path) -> String {
    if let Ok(s) = fs::read_to_string(bucket.join(".cwd")) {
        if !s.trim().is_empty() {
            return s.trim().to_string();
        }
    }
    let name = bucket
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let decoded = urlencoding::decode(&name)
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| name.clone());
    let is_abs = decoded.starts_with('/')
        || decoded.starts_with('\\')
        || decoded.chars().nth(1) == Some(':');
    if is_abs {
        decoded
    } else {
        String::new()
    }
}

fn read_summary(sess_dir: &Path) -> Option<Value> {
    fs::read_to_string(sess_dir.join("summary.json"))
        .ok()
        .and_then(|txt| serde_json::from_str(&txt).ok())
}

impl GrokBuildAdapter {
    fn collect_session(
        &self,
        sess_dir: &Path,
        bucket_cwd: &str,
        filter: &ScanFilter,
        out: &mut Vec<DiscoveredSession>,
    ) {
        let updates_path = sess_dir.join("updates.jsonl");
        let chat_path = sess_dir.join("chat_history.jsonl");
        let transcript = if updates_path.is_file() {
            updates_path.clone()
        } else if chat_path.is_file() {
            chat_path.clone()
        } else {
            return;
        };

        let sid = sess_dir
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let summary_val = read_summary(sess_dir);

        let cwd = summary_val
            .as_ref()
            .and_then(|v| v.pointer("/info/cwd").and_then(|x| x.as_str()))
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| bucket_cwd.to_string());

        let title = summary_val
            .as_ref()
            .and_then(|v| {
                ["generated_title", "session_summary", "title"]
                    .iter()
                    .find_map(|k| v.get(*k).and_then(|x| x.as_str()))
                    .map(|s| s.trim().to_string())
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("Grok Build 会话 {}", &sid[..sid.len().min(8)]));

        let mtime = file_mtime_ms(&transcript);
        let started_at = summary_val
            .as_ref()
            .and_then(|v| v.get("created_at").and_then(|x| x.as_str()))
            .and_then(parse_rfc3339_ms)
            .unwrap_or(mtime);
        let updated_at = summary_val
            .as_ref()
            .and_then(|v| {
                v.get("last_active_at")
                    .and_then(|x| x.as_str())
                    .or_else(|| v.get("updated_at").and_then(|x| x.as_str()))
            })
            .and_then(parse_rfc3339_ms)
            .unwrap_or(mtime);
        let num_messages = summary_val
            .as_ref()
            .and_then(|v| v.get("num_messages").and_then(|x| x.as_u64()))
            .unwrap_or(1) as usize;

        if let Some(since) = filter.since_ms {
            if updated_at < since {
                return;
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
            locator: transcript.to_string_lossy().to_string(),
            already_imported: false,
        });
    }
}

fn push_message(messages: &mut Vec<NormalizedMessage>, role: &str, content: String, ts: i64) {
    let trimmed = content.trim().to_string();
    if trimmed.is_empty() {
        return;
    }
    if let Some(last) = messages.last_mut() {
        if last.role == role {
            last.content.push_str("\n\n");
            last.content.push_str(&trimmed);
            return;
        }
    }
    let seq = messages.len() + 1;
    messages.push(NormalizedMessage {
        role: role.to_string(),
        content: trimmed,
        external_id: Some(format!("gb_{}", seq)),
        created_at: ts,
    });
}

fn text_of_content(c: &Value) -> String {
    match c {
        Value::String(s) => s.clone(),
        Value::Array(arr) => arr
            .iter()
            .filter_map(|p| {
                if let Some(s) = p.as_str() {
                    Some(s.to_string())
                } else {
                    let is_text = p
                        .get("type")
                        .and_then(|t| t.as_str())
                        .map(|t| t == "text")
                        .unwrap_or(true);
                    if is_text {
                        p.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())
                    } else {
                        None
                    }
                }
            })
            .collect::<Vec<_>>()
            .join(""),
        Value::Object(_) => {
            let is_text = c
                .get("type")
                .and_then(|t| t.as_str())
                .map(|t| t == "text")
                .unwrap_or(true);
            if is_text {
                c.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string()
            } else {
                String::new()
            }
        }
        _ => String::new(),
    }
}

/// Parse `updates.jsonl` (ACP `session/update` notifications).
fn parse_updates(path: &Path, default_ts: i64) -> Vec<NormalizedMessage> {
    let Ok(file) = File::open(path) else {
        return vec![];
    };
    let reader = BufReader::new(file);
    let mut messages: Vec<NormalizedMessage> = Vec::new();
    let mut current_role: Option<&'static str> = None;
    let mut current_buf = String::new();
    let mut current_ts = default_ts;

    let flush = |role: &mut Option<&'static str>,
                 buf: &mut String,
                 ts: i64,
                 out: &mut Vec<NormalizedMessage>| {
        if let Some(r) = role.take() {
            let text = std::mem::take(buf);
            push_message(out, r, text, ts);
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
        // Tolerate wrappers some tools add when exporting.
        let v = if v.get("method").is_none() && v.get("update").is_none() {
            v.get("payload").or_else(|| v.get("data")).cloned().unwrap_or(v)
        } else {
            v
        };
        let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let params = if method.is_empty() && v.get("update").is_some() {
            Some(&v)
        } else if method == "session/update" || method.ends_with("/session/update") {
            v.get("params")
        } else {
            None
        };
        let Some(params) = params else {
            continue;
        };

        let ts = v
            .get("timestamp")
            .and_then(|t| t.as_i64())
            .map(|t| if t < 100_000_000_000 { t * 1000 } else { t })
            .or_else(|| {
                params
                    .pointer("/_meta/timestamp")
                    .or_else(|| params.pointer("/meta/timestamp"))
                    .and_then(|t| t.as_str())
                    .and_then(parse_rfc3339_ms)
            })
            .unwrap_or(current_ts + 10);

        let Some(update) = params.get("update") else {
            continue;
        };
        let kind = update
            .get("sessionUpdate")
            .or_else(|| update.get("session_update"))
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

        let text = update.get("content").map(text_of_content).unwrap_or_default();
        if text.is_empty() {
            continue;
        }

        if current_role != Some(role) {
            flush(&mut current_role, &mut current_buf, current_ts, &mut messages);
            current_role = Some(role);
            current_ts = ts;
        }
        current_buf.push_str(&text);
    }
    flush(&mut current_role, &mut current_buf, current_ts, &mut messages);
    messages
}

/// Parse `chat_history.jsonl`: ConversationItem lines (`{"type":"user",...}`,
/// format v1) or legacy ChatRequestMessage lines (`{"role":"user",...}`, v0).
fn parse_chat_history(path: &Path, default_ts: i64) -> Vec<NormalizedMessage> {
    let Ok(file) = File::open(path) else {
        return vec![];
    };
    let reader = BufReader::new(file);
    let mut messages = Vec::new();
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let kind = v
            .get("type")
            .and_then(|t| t.as_str())
            .or_else(|| v.get("role").and_then(|t| t.as_str()))
            .unwrap_or("");
        let role = match kind {
            "user" => "user",
            "assistant" => "assistant",
            _ => continue,
        };
        if role == "user" {
            if let Some(reason) = v.get("synthetic_reason").and_then(|r| r.as_str()) {
                if reason != "human" {
                    continue;
                }
            }
        }
        let text = v.get("content").map(text_of_content).unwrap_or_default();
        push_message(&mut messages, role, text, default_ts);
    }
    messages
}

impl SessionAdapter for GrokBuildAdapter {
    fn source_id(&self) -> &'static str {
        "grok_build"
    }

    fn display_name(&self) -> &'static str {
        "Grok Build"
    }

    fn discover(&self, filter: &ScanFilter) -> Result<Vec<DiscoveredSession>, String> {
        let det = self.detect();
        let mut daemon_items = Vec::new();
        for d in &det.daemon_roots {
            let scan = super::grok_daemon::scan(d, filter.since_ms, self.source_id());
            daemon_items.extend(scan.sessions);
        }
        let Some(root) = det.sessions_root else {
            let mut seen = HashSet::new();
            daemon_items.retain(|s| seen.insert(s.external_id.clone()));
            daemon_items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
            return Ok(daemon_items);
        };

        let mut out = Vec::new();
        if is_session_dir(&root) {
            let bucket_cwd = root.parent().map(decode_bucket_cwd).unwrap_or_default();
            self.collect_session(&root, &bucket_cwd, filter, &mut out);
            return Ok(out);
        }

        for child in subdirs(&root) {
            if is_session_dir(&child) {
                // Flat layout: sessions/<session_id>/
                let bucket_cwd = decode_bucket_cwd(&root);
                self.collect_session(&child, &bucket_cwd, filter, &mut out);
                continue;
            }
            // Bucket layout: sessions/<encoded-cwd>/<session_id>/
            let bucket_cwd = decode_bucket_cwd(&child);
            for sess in subdirs(&child) {
                if is_session_dir(&sess) {
                    self.collect_session(&sess, &bucket_cwd, filter, &mut out);
                }
            }
        }

        // Daemon (newer) format wins when the same session id exists in both.
        let mut merged = daemon_items;
        merged.extend(out);
        let mut seen = HashSet::new();
        merged.retain(|s| seen.insert(s.external_id.clone()));
        merged.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(merged)
    }

    fn read_session(&self, item: &DiscoveredSession) -> Result<NormalizedSession, String> {
        let path = Path::new(&item.locator);
        if path.is_file() && path.extension().map(|e| e == "jsonl").unwrap_or(false) && item.locator.replace('\\', "/").contains("/agent-transcripts/") {
            return super::grok_daemon::read_session(item, self.source_id());
        }
        if !path.is_file() {
            return Err(format!("找不到会话文件 {}", path.display()));
        }
        let dir = path.parent().unwrap_or(Path::new("."));
        let updates = dir.join("updates.jsonl");
        let chat = dir.join("chat_history.jsonl");

        let mut messages = if updates.is_file() {
            parse_updates(&updates, item.started_at)
        } else {
            vec![]
        };
        if messages.is_empty() && chat.is_file() {
            messages = parse_chat_history(&chat, item.started_at);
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


#[cfg(test)]
mod tests {
    use super::*;

    fn write_session(dir: &Path, summary: Option<&str>, updates: Option<&str>, chat: Option<&str>) {
        fs::create_dir_all(dir).unwrap();
        if let Some(s) = summary {
            fs::write(dir.join("summary.json"), s).unwrap();
        }
        if let Some(u) = updates {
            fs::write(dir.join("updates.jsonl"), u).unwrap();
        }
        if let Some(c) = chat {
            fs::write(dir.join("chat_history.jsonl"), c).unwrap();
        }
    }

    const UPDATES: &str = concat!(
        r#"{"timestamp":1798538400,"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"把界面改成浅色"}}}}"#,
        "\n",
        r#"{"timestamp":1798538401,"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"并且支持关系图谱"}}}}"#,
        "\n",
        r#"{"timestamp":1798538402,"method":"_x.ai/session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"tool_call"}}}"#,
        "\n",
        r#"{"timestamp":1798538403,"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"好的，采用瓷白背景与高亮连线。"}}}}"#,
    );

    #[test]
    fn grok_build_adapter_reads_summary_and_updates_jsonl() {
        let dir = tempfile::tempdir().unwrap();
        let encoded_cwd = urlencoding::encode("/workspace/repos/linklink");
        let sess_dir = dir.path().join("sessions").join(encoded_cwd.as_ref()).join("019fa651");
        write_session(
            &sess_dir,
            Some(r#"{"info": {"cwd": "/workspace/repos/linklink"}, "session_summary": "设计浅色关系图谱", "created_at": "2026-12-29T10:00:00Z", "updated_at": "2026-12-29T10:15:00Z", "num_messages": 2}"#),
            Some(UPDATES),
            None,
        );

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

    #[test]
    fn windows_style_bucket_and_manual_sessions_dir_selection() {
        let dir = tempfile::tempdir().unwrap();
        // Windows cwd encoded as C%3A%5CUsers%5Cme%5Cproj
        let bucket = dir.path().join("sessions").join("C%3A%5CUsers%5Cme%5Cproj");
        write_session(
            &bucket.join("win-1"),
            Some(r#"{"info": {"cwd": "C:\\Users\\me\\proj"}, "generated_title": "Windows 会话", "session_summary": "旧标题"}"#),
            Some(UPDATES),
            None,
        );
        // Selecting the .grok home or the sessions dir itself both work.
        for pick in [dir.path().to_path_buf(), dir.path().join("sessions")] {
            let adapter = GrokBuildAdapter::new(Some(pick));
            assert!(adapter.detect().sessions_root.is_some());
            let found = adapter.discover(&ScanFilter::default()).unwrap();
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].title, "Windows 会话");
            assert_eq!(found[0].project, "proj");
            assert_eq!(found[0].cwd, r"C:\Users\me\proj");
        }
    }

    #[test]
    fn flat_layout_and_chat_history_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        // Flat layout, no summary.json, no updates.jsonl: only chat_history.jsonl.
        let chat = [
            r#"{"type":"system","content":"sys"}"#,
            r#"{"type":"user","content":[{"type":"text","text":"reminder"}],"synthetic_reason":"system_reminder"}"#,
            r#"{"type":"user","content":[{"type":"text","text":"帮我修复登录 bug"}]}"#,
            r#"{"type":"reasoning","summary":[]}"#,
            r#"{"type":"assistant","content":"已经修好了。","tool_calls":[]}"#,
            r#"{"role":"user","content":"再加个测试"}"#,
        ]
        .join("\n");
        write_session(&sessions.join("flat-1"), None, None, Some(&chat));

        let adapter = GrokBuildAdapter::new(Some(sessions.clone()));
        let found = adapter.discover(&ScanFilter::default()).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].external_id, "flat-1");
        let norm = adapter.read_session(&found[0]).unwrap();
        assert_eq!(norm.messages.len(), 3);
        assert_eq!(norm.messages[0].content, "帮我修复登录 bug");
        assert_eq!(norm.messages[1].role, "assistant");
        assert_eq!(norm.messages[2].content, "再加个测试");
    }

    #[test]
    fn hashed_bucket_uses_dot_cwd_file() {
        let dir = tempfile::tempdir().unwrap();
        let bucket = dir.path().join("sessions").join("very-long-project-0123456789abcdef");
        fs::create_dir_all(&bucket).unwrap();
        fs::write(bucket.join(".cwd"), "/home/me/very/long/project").unwrap();
        write_session(&bucket.join("h-1"), None, Some(UPDATES), None);
        let adapter = GrokBuildAdapter::new(Some(dir.path().to_path_buf()));
        let found = adapter.discover(&ScanFilter::default()).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].cwd, "/home/me/very/long/project");
        assert_eq!(found[0].project, "project");
    }

    #[test]
    fn detection_reports_checked_paths_and_home_without_sessions() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("bin")).unwrap();
        let adapter = GrokBuildAdapter::new(Some(dir.path().to_path_buf()));
        let det = adapter.detect();
        assert!(det.sessions_root.is_none());
        assert_eq!(det.home_without_sessions.as_deref(), Some(dir.path()));
        assert!(!det.checked.is_empty());

        let missing = dir.path().join("does-not-exist");
        let det = GrokBuildAdapter::new(Some(missing)).detect();
        assert!(det.sessions_root.is_none());
        assert!(det.home_without_sessions.is_none());
        assert!(det.checked.len() >= 2);
    }
}

#[cfg(test)]
mod daemon_tests {
    use super::*;
    use std::fs;

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let daemon = dir.path().join(".grok").join("agent-host-daemon");
        let sid = "a3b3fb11-368d-41a3-89e2-b9276bf42b31";
        let sdir = daemon.join("sessions").join(sid);
        fs::create_dir_all(&sdir).unwrap();
        fs::write(
            sdir.join("meta.json"),
            r#"{"schemaVersion":1,"sessionId":"a3b3fb11-368d-41a3-89e2-b9276bf42b31","origin":"host-native","createdAtMs":1798598830591,"updatedAtMs":1798601716150,"title":"Caliview DBC configuration error","isArchived":false,"workspacePaths":["D:\\workspace\\has-open-calib"],"latestRootBlobIdHex":"0cfe"}"#,
        )
        .unwrap();
        fs::write(sdir.join("session.sqlite"), b"opaque").unwrap();
        // A live session without transcript yet.
        let live = daemon.join("sessions").join("bbbbbbbb-0000-0000-0000-000000000000");
        fs::create_dir_all(&live).unwrap();
        fs::write(live.join("meta.json"), r#"{"sessionId":"bbbbbbbb-0000-0000-0000-000000000000","title":"live"}"#).unwrap();

        let tdir = daemon
            .join("projects")
            .join("d-workspace-has-open-calib")
            .join("agent-transcripts")
            .join(sid);
        fs::create_dir_all(&tdir).unwrap();
        let lines = [
            r#"{"role":"user","message":{"content":[{"type":"text","text":"<timestamp>Wednesday</timestamp>\n<message_address>t0u</message_address>\n<user_query>\n为什么 DBC 配置报错\n</user_query>"}]}}"#,
            r#"{"role":"assistant","message":{"content":[{"type":"text","text":"**分析原因**\n\n是因为路径不对。"},{"type":"tool_use","name":"Grep","input":{"pattern":"x"}}]}}"#,
            r#"{"role":"user","message":{"content":[{"type":"tool_result","content":"ignored"}]}}"#,
            r#"{"role":"assistant","message":{"content":[{"type":"text","text":"已修复。"}]}}"#,
        ];
        fs::write(tdir.join(format!("{sid}.jsonl")), lines.join("\n")).unwrap();
        dir
    }

    #[test]
    fn daemon_layout_is_detected_from_grok_home_and_daemon_dir() {
        let dir = fixture();
        let grok = dir.path().join(".grok");
        for pick in [grok.clone(), grok.join("agent-host-daemon"), grok.join("agent-host-daemon").join("projects")] {
            let adapter = GrokBuildAdapter::new(Some(pick.clone()));
            let det = adapter.detect();
            assert_eq!(det.daemon_roots.len(), 1, "pick {}", pick.display());
            let found = adapter.discover(&ScanFilter::default()).unwrap();
            assert_eq!(found.len(), 1, "pick {}", pick.display());
            assert_eq!(found[0].title, "Caliview DBC configuration error");
            assert_eq!(found[0].project, "has-open-calib");
            assert_eq!(found[0].cwd, r"D:\workspace\has-open-calib");
            assert_eq!(found[0].started_at, 1798598830591);
            assert_eq!(found[0].updated_at, 1798601716150);
        }
    }

    #[test]
    fn daemon_transcript_extracts_user_query_and_skips_tools() {
        let dir = fixture();
        let adapter = GrokBuildAdapter::new(Some(dir.path().join(".grok")));
        let found = adapter.discover(&ScanFilter::default()).unwrap();
        let norm = adapter.read_session(&found[0]).unwrap();
        assert_eq!(norm.messages.len(), 2);
        assert_eq!(norm.messages[0].role, "user");
        assert_eq!(norm.messages[0].content, "为什么 DBC 配置报错");
        assert_eq!(norm.messages[1].role, "assistant");
        assert!(norm.messages[1].content.contains("是因为路径不对"));
        assert!(norm.messages[1].content.contains("已修复"));
        assert!(!norm.messages[1].content.contains("Grep"));
    }

    #[test]
    fn daemon_time_filter_and_missing_transcript_count() {
        let dir = fixture();
        let daemon = dir.path().join(".grok").join("agent-host-daemon");
        let all = crate::import::grok_daemon::scan(&daemon, None, "grok_build");
        assert_eq!(all.sessions.len(), 1);
        assert_eq!(all.without_transcript, 1);
        let later = crate::import::grok_daemon::scan(&daemon, Some(1798601716151), "grok_build");
        assert_eq!(later.sessions.len(), 0);
    }

    #[test]
    fn daemon_and_legacy_are_merged() {
        let dir = fixture();
        let legacy = dir
            .path()
            .join(".grok")
            .join("sessions")
            .join(urlencoding::encode("/workspace/repos/linklink").as_ref())
            .join("legacy-1");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(
            legacy.join("updates.jsonl"),
            r#"{"method":"session/update","params":{"update":{"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"旧格式"}}}}"#,
        )
        .unwrap();
        let adapter = GrokBuildAdapter::new(Some(dir.path().join(".grok")));
        let found = adapter.discover(&ScanFilter::default()).unwrap();
        assert_eq!(found.len(), 2);
        let legacy_item = found.iter().find(|s| s.external_id == "legacy-1").unwrap();
        let norm = adapter.read_session(legacy_item).unwrap();
        assert_eq!(norm.messages[0].content, "旧格式");
    }
}
