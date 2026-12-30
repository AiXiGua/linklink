use super::{NormalizedMessage, NormalizedSession};
use crate::model::now_ms;
use serde_json::Value;

/// Parses a generic JSON import payload (either an array of sessions or {"sessions": [...]}).
pub fn parse_generic_json(raw: &str) -> Result<Vec<NormalizedSession>, String> {
    let val: Value =
        serde_json::from_str(raw).map_err(|e| format!("JSON 格式解析失败: {e}"))?;

    let items = if let Some(arr) = val.as_array() {
        arr.clone()
    } else if let Some(arr) = val.get("sessions").and_then(|v| v.as_array()) {
        arr.clone()
    } else if val.is_object() {
        vec![val]
    } else {
        return Err("JSON 必须是会话数组或包含 sessions 字段的对象".to_string());
    };

    let now = now_ms();
    let mut out = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let external_id = item
            .get("external_id")
            .or_else(|| item.get("session_id"))
            .or_else(|| item.get("id"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("json_session_{}_{}", now, idx));

        let source = item
            .get("source")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "json".to_string());

        let cwd = item
            .get("cwd")
            .or_else(|| item.get("directory"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let project = item
            .get("project")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                cwd.trim()
                    .trim_end_matches(&['/', '\\'][..])
                    .rsplit(|c| c == '/' || c == '\\')
                    .next()
                    .unwrap_or("")
                    .to_string()
            });

        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("导入会话 {}", &external_id[..external_id.len().min(12)]));

        let started_at = parse_ts(item.get("started_at").or_else(|| item.get("created_at")))
            .unwrap_or(now);
        let updated_at = parse_ts(item.get("updated_at")).unwrap_or(started_at);

        let raw_msgs = item
            .get("messages")
            .or_else(|| item.get("turns"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut messages = Vec::new();
        for (m_idx, m) in raw_msgs.iter().enumerate() {
            let role_raw = m.get("role").and_then(|v| v.as_str()).unwrap_or("user");
            let role = match role_raw.to_lowercase().as_str() {
                "user" | "human" => "user",
                "assistant" | "ai" | "model" | "agent" => "assistant",
                _ => continue,
            };
            let content = m
                .get("content")
                .or_else(|| m.get("text"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            if content.is_empty() {
                continue;
            }
            let ts = parse_ts(m.get("created_at").or_else(|| m.get("timestamp")))
                .unwrap_or(started_at + (m_idx as i64) * 1000);
            let ext = m
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| Some(format!("json_m_{}", m_idx)));
            messages.push(NormalizedMessage {
                role: role.to_string(),
                content,
                external_id: ext,
                created_at: ts,
            });
        }

        if !messages.is_empty() {
            out.push(NormalizedSession {
                source,
                external_id,
                project,
                cwd,
                title,
                started_at,
                updated_at,
                messages,
            });
        }
    }

    Ok(out)
}

fn parse_ts(v: Option<&Value>) -> Option<i64> {
    let val = v?;
    if let Some(n) = val.as_i64() {
        return Some(if n < 10_000_000_000 { n * 1000 } else { n });
    }
    if let Some(s) = val.as_str() {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
            return Some(dt.timestamp_millis());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generic_json_parses_sessions() {
        let payload = r#"{
            "sessions": [
                {
                    "id": "ext_99",
                    "source": "codex",
                    "project": "demo-app",
                    "title": "重构缓存层",
                    "created_at": "2026-12-28T08:00:00Z",
                    "messages": [
                        { "role": "user", "text": "把缓存改成 LRU" },
                        { "role": "assistant", "content": "已完成替换并补充基准测试。" }
                    ]
                }
            ]
        }"#;
        let parsed = parse_generic_json(payload).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].source, "codex");
        assert_eq!(parsed[0].external_id, "ext_99");
        assert_eq!(parsed[0].messages.len(), 2);
    }
}