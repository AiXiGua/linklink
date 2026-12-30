//! Grok Build "agent-host-daemon" storage (newer desktop / agent-host format).
//!
//! Layout under grok_home/agent-host-daemon/:
//! - sessions/<sessionId>/meta.json (+ session.sqlite, which is opaque and not read)
//! - projects/<projectKey>/agent-transcripts/<sessionId>/<sessionId>.jsonl
//!
//! Only sessions that have a transcript jsonl are importable. Files are only
//! opened for reading; nothing is written or locked.

use super::{DiscoveredSession, NormalizedMessage, NormalizedSession};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct DaemonMeta {
    pub title: Option<String>,
    pub workspace: Option<String>,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
}

/// True if dir looks like an agent-host-daemon root.
pub fn is_daemon_root(dir: &Path) -> bool {
    dir.is_dir() && (dir.join("projects").is_dir() || dir.join("sessions").is_dir())
}

/// Resolve a candidate grok home (or the daemon dir itself) to the daemon root.
pub fn daemon_root_for(candidate: &Path) -> Option<PathBuf> {
    let nested = candidate.join("agent-host-daemon");
    if is_daemon_root(&nested) {
        return Some(nested);
    }
    if candidate.file_name().map(|n| n == "agent-host-daemon").unwrap_or(false) && is_daemon_root(candidate) {
        return Some(candidate.to_path_buf());
    }
    // User picked agent-host-daemon/projects or agent-host-daemon/sessions.
    if let Some(name) = candidate.file_name().and_then(|n| n.to_str()) {
        if (name == "projects" || name == "sessions")
            && candidate
                .parent()
                .and_then(|p| p.file_name())
                .map(|n| n == "agent-host-daemon")
                .unwrap_or(false)
        {
            return candidate.parent().map(|p| p.to_path_buf());
        }
    }
    None
}

fn subdirs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir)
        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect())
        .unwrap_or_default();
    v.sort();
    v
}

fn mtime_ms(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn read_meta(daemon: &Path, sid: &str) -> Option<DaemonMeta> {
    let txt = fs::read_to_string(daemon.join("sessions").join(sid).join("meta.json")).ok()?;
    let v: Value = serde_json::from_str(&txt).ok()?;
    let ms = |k: &str| -> Option<i64> {
        v.get(k).and_then(|x| x.as_i64()).or_else(|| {
            v.get(k)
                .and_then(|x| x.as_str())
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .map(|d| d.timestamp_millis())
        })
    };
    Some(DaemonMeta {
        title: v
            .get("title")
            .and_then(|x| x.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        workspace: v
            .get("workspacePaths")
            .and_then(|x| x.as_array())
            .and_then(|a| a.iter().find_map(|p| p.as_str()))
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty()),
        created_at: ms("createdAtMs"),
        updated_at: ms("updatedAtMs"),
    })
}

fn project_name(cwd: &str) -> String {
    cwd.trim()
        .trim_end_matches(&['/', '\\'][..])
        .rsplit(|c| c == '/' || c == '\\')
        .next()
        .unwrap_or("")
        .to_string()
}

/// Find transcript files: projects/<key>/agent-transcripts/<sid>/<sid>.jsonl
/// (also tolerates <sid>.jsonl directly inside agent-transcripts).
fn transcript_files(daemon: &Path) -> Vec<(String, String, PathBuf)> {
    let mut out = Vec::new();
    for project in subdirs(&daemon.join("projects")) {
        let key = project
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let tdir = project.join("agent-transcripts");
        let Ok(entries) = fs::read_dir(&tdir) else {
            continue;
        };
        let mut entries: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        entries.sort();
        for p in entries {
            if p.is_dir() {
                let sid = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                let preferred = p.join(format!("{sid}.jsonl"));
                if preferred.is_file() {
                    out.push((sid, key.clone(), preferred));
                    continue;
                }
                if let Ok(files) = fs::read_dir(&p) {
                    let mut jsonl: Vec<PathBuf> = files
                        .flatten()
                        .map(|e| e.path())
                        .filter(|f| f.is_file() && f.extension().map(|e| e == "jsonl").unwrap_or(false))
                        .collect();
                    jsonl.sort();
                    if let Some(f) = jsonl.into_iter().next() {
                        out.push((sid, key.clone(), f));
                    }
                }
            } else if p.is_file() && p.extension().map(|e| e == "jsonl").unwrap_or(false) {
                let sid = p.file_stem().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                out.push((sid, key.clone(), p));
            }
        }
    }
    out
}

pub struct DaemonScan {
    pub sessions: Vec<DiscoveredSession>,
    /// Session dirs under sessions/ that have no transcript yet.
    pub without_transcript: usize,
    #[allow(dead_code)]
    pub total_session_dirs: usize,
}

fn has_transcript_anywhere(daemon: &Path, sid: &str) -> bool {
    for project in subdirs(&daemon.join("projects")) {
        let d = project.join("agent-transcripts").join(sid);
        if d.join(format!("{sid}.jsonl")).is_file() {
            return true;
        }
        if project.join("agent-transcripts").join(format!("{sid}.jsonl")).is_file() {
            return true;
        }
    }
    false
}

pub fn scan(daemon: &Path, since_ms: Option<i64>, source: &str) -> DaemonScan {
    let transcripts = transcript_files(daemon);
    let mut by_id: HashMap<String, DiscoveredSession> = HashMap::new();
    for (sid, key, path) in transcripts {
        let meta = read_meta(daemon, &sid).unwrap_or_default();
        let mtime = mtime_ms(&path);
        let started_at = meta.created_at.unwrap_or(mtime);
        let updated_at = meta.updated_at.unwrap_or(mtime);
        if let Some(since) = since_ms {
            if updated_at < since {
                continue;
            }
        }
        let cwd = meta.workspace.clone().unwrap_or_default();
        let project = if cwd.is_empty() { key.clone() } else { project_name(&cwd) };
        let title = meta
            .title
            .clone()
            .unwrap_or_else(|| format!("Grok Build 会话 {}", &sid[..sid.len().min(8)]));
        let item = DiscoveredSession {
            source: source.to_string(),
            external_id: sid.clone(),
            title,
            project,
            cwd,
            started_at,
            updated_at,
            message_count_hint: 1,
            locator: path.to_string_lossy().to_string(),
            already_imported: false,
        };
        by_id
            .entry(sid)
            .and_modify(|old| {
                if item.updated_at > old.updated_at {
                    *old = item.clone();
                }
            })
            .or_insert(item);
    }

    let session_dirs = subdirs(&daemon.join("sessions"));
    let total_session_dirs = session_dirs.len();
    let without_transcript = session_dirs
        .iter()
        .filter(|d| {
            let sid = d.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            !has_transcript_anywhere(daemon, &sid)
        })
        .count();

    let mut sessions: Vec<DiscoveredSession> = by_id.into_values().collect();
    sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    DaemonScan { sessions, without_transcript, total_session_dirs }
}

fn strip_tag_block(text: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(&open) {
        out.push_str(&rest[..start]);
        let after = &rest[start + open.len()..];
        match after.find(&close) {
            Some(end) => rest = &after[end + close.len()..],
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Extract the user's own text from a daemon user message.
pub fn clean_user_text(text: &str) -> String {
    if let Some(start) = text.find("<user_query>") {
        let after = &text[start + "<user_query>".len()..];
        let inner = match after.find("</user_query>") {
            Some(end) => &after[..end],
            None => after,
        };
        return inner.trim().to_string();
    }
    let mut t = text.to_string();
    for tag in [
        "timestamp",
        "message_address",
        "system_notification",
        "system_reminder",
        "attached_files",
        "environment_context",
        "user_info",
    ] {
        t = strip_tag_block(&t, tag);
    }
    t.trim().to_string()
}

fn content_texts(content: Option<&Value>) -> Vec<String> {
    match content {
        Some(Value::String(s)) => vec![s.clone()],
        Some(Value::Array(arr)) => arr
            .iter()
            .filter(|p| p.get("type").and_then(|t| t.as_str()).map(|t| t == "text").unwrap_or(false))
            .filter_map(|p| p.get("text").and_then(|t| t.as_str()).map(|s| s.to_string()))
            .collect(),
        _ => vec![],
    }
}

pub fn read_transcript(path: &Path, default_ts: i64) -> Result<Vec<NormalizedMessage>, String> {
    let file = File::open(path).map_err(|e| format!("读取 {} 失败: {}", path.display(), e))?;
    let reader = BufReader::new(file);
    let mut messages: Vec<NormalizedMessage> = Vec::new();
    for line in reader.lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let role = v
            .get("role")
            .or_else(|| v.pointer("/message/role"))
            .and_then(|r| r.as_str())
            .unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let content = v.pointer("/message/content").or_else(|| v.get("content"));
        let texts = content_texts(content);
        let mut joined = texts.join("\n");
        if role == "user" {
            joined = clean_user_text(&joined);
        } else {
            joined = joined.trim().to_string();
        }
        if joined.is_empty() {
            continue;
        }
        if let Some(last) = messages.last_mut() {
            if last.role == role {
                last.content.push_str("\n\n");
                last.content.push_str(&joined);
                continue;
            }
        }
        let seq = messages.len() + 1;
        messages.push(NormalizedMessage {
            role: role.to_string(),
            content: joined,
            external_id: Some(format!("gbd_{seq}")),
            created_at: default_ts,
        });
    }
    Ok(messages)
}

pub fn read_session(item: &DiscoveredSession, source: &str) -> Result<NormalizedSession, String> {
    let messages = read_transcript(Path::new(&item.locator), item.started_at)?;
    Ok(NormalizedSession {
        source: source.to_string(),
        external_id: item.external_id.clone(),
        project: item.project.clone(),
        cwd: item.cwd.clone(),
        title: item.title.clone(),
        started_at: item.started_at,
        updated_at: item.updated_at,
        messages,
    })
}
