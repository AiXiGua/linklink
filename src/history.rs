//! Read-only transcript queries. One redb snapshot per page, no model calls or
//! persistent copy of transcript text. Only user and assistant turns are visible.
use super::{Message, Session, Store, MESSAGES, SESSIONS};
use crate::redact::redact;
use redb::ReadableTable;
use regex::RegexBuilder;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(
    tag = "tool",
    content = "arguments",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Query {
    SessionSearch {
        query: String,
        project: Option<String>,
        source: Option<String>,
        #[serde(default)]
        offset: usize,
        limit: Option<usize>,
    },
    SessionRead {
        session_id: String,
        project: Option<String>,
        #[serde(default)]
        offset: usize,
        #[serde(default)]
        char_offset: usize,
        limit: Option<usize>,
    },
}

#[derive(Debug)]
pub enum Error {
    Invalid,
    NotFound,
    Database,
}

fn metadata(s: &Session) -> Value {
    json!({
        "session_id": s.id, "project": redact(&s.project), "source": redact(&s.source),
        "title": redact(&s.title).chars().take(160).collect::<String>(),
        "updated_at": s.updated_at
    })
}

fn visible(s: &Session, project: Option<&str>) -> bool {
    project.is_none_or(|p| p == s.project)
}

// A session ID can itself contain ':'. Never rely solely on the key prefix.
fn visit_messages(
    tx: &redb::ReadTransaction,
    id: &str,
    mut visit: impl FnMut(usize, Message) -> bool,
) -> Result<(), Error> {
    let prefix = format!("{id}:");
    let table = tx.open_table(MESSAGES).map_err(|_| Error::Database)?;
    let mut index = 0;
    for row in table
        .range(prefix.as_str()..)
        .map_err(|_| Error::Database)?
    {
        let (key, bytes) = row.map_err(|_| Error::Database)?;
        if !key.value().starts_with(&prefix) {
            break;
        }
        let msg: Message = serde_json::from_slice(bytes.value()).map_err(|_| Error::Database)?;
        if msg.session_id != id || !matches!(msg.role.as_str(), "user" | "assistant") {
            continue;
        }
        if !visit(index, msg) {
            break;
        }
        index += 1;
    }
    Ok(())
}

impl Query {
    pub fn execute(self, store: &Store) -> Result<Value, Error> {
        let (project, limit) = match &self {
            Self::SessionSearch { project, limit, .. }
            | Self::SessionRead { project, limit, .. } => (project.as_deref(), limit.unwrap_or(8)),
        };
        if !(1..=20).contains(&limit) || project.is_some_and(|p| p.trim().is_empty()) {
            return Err(Error::Invalid);
        }
        let tx = store.db.begin_read().map_err(|_| Error::Database)?;
        let sessions = tx.open_table(SESSIONS).map_err(|_| Error::Database)?;
        let mut items = Vec::new();
        match &self {
            Self::SessionSearch {
                query,
                source,
                offset,
                ..
            } => {
                let q = query.trim();
                if q.is_empty()
                    || query.chars().count() > 128
                    || source.as_ref().is_some_and(|s| s.trim().is_empty())
                {
                    return Err(Error::Invalid);
                }
                let pattern = RegexBuilder::new(&regex::escape(q))
                    .case_insensitive(true)
                    .build()
                    .map_err(|_| Error::Invalid)?;
                let mut candidates = Vec::new();
                for row in sessions.iter().map_err(|_| Error::Database)? {
                    let (_, bytes) = row.map_err(|_| Error::Database)?;
                    let s: Session =
                        serde_json::from_slice(bytes.value()).map_err(|_| Error::Database)?;
                    if visible(&s, project) && source.as_ref().is_none_or(|src| *src == s.source) {
                        candidates.push(s);
                    }
                }
                candidates
                    .sort_unstable_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.id.cmp(&b.id)));
                let mut skipped = 0;
                let mut has_more = false;
                for s in candidates {
                    let mut accept = |field: &str, text: &str, turn: Option<(usize, &Message)>| {
                        // Most turns do not match. Avoid running every redaction
                        // regex on those, then verify hits against the safe text.
                        if !pattern.is_match(text) {
                            return true;
                        }
                        let clean = redact(text);
                        let Some(found) = pattern.find(&clean) else {
                            return true;
                        };
                        if skipped < *offset {
                            skipped += 1;
                            return true;
                        }
                        if items.len() == limit {
                            has_more = true;
                            return false;
                        }
                        let start = clean[..found.start()].chars().count().saturating_sub(60);
                        let mut hit = metadata(&s);
                        hit["field"] = json!(field);
                        hit["snippet"] =
                            json!(clean.chars().skip(start).take(260).collect::<String>());
                        if let Some((index, m)) = turn {
                            hit["role"] = json!(m.role);
                            hit["message_id"] = json!(m.id);
                            hit["created_at"] = json!(m.created_at);
                            hit["offset"] = json!(index);
                            hit["char_offset"] = json!(start);
                        }
                        items.push(hit);
                        true
                    };
                    if !accept("title", &s.title, None) || !accept("summary", &s.summary, None) {
                        break;
                    }
                    visit_messages(&tx, &s.id, |i, m| {
                        accept("message", &m.content, Some((i, &m)))
                    })?;
                    if has_more {
                        break;
                    }
                }
                Ok(
                    json!({"items":items,"next_offset":has_more.then(||offset.saturating_add(limit))}),
                )
            }
            Self::SessionRead {
                session_id,
                offset,
                char_offset,
                ..
            } => {
                if session_id.trim().is_empty() {
                    return Err(Error::Invalid);
                }
                let bytes = sessions
                    .get(session_id.as_str())
                    .map_err(|_| Error::Database)?
                    .ok_or(Error::NotFound)?;
                let s: Session =
                    serde_json::from_slice(bytes.value()).map_err(|_| Error::Database)?;
                if !visible(&s, project) {
                    return Err(Error::NotFound);
                }
                let mut next = Value::Null;
                let mut budget = 12000usize;
                let mut invalid = false;
                visit_messages(&tx, &s.id, |i, m| {
                    if i < *offset {
                        return true;
                    }
                    if items.len() == limit || budget == 0 {
                        next = json!({"offset":i,"char_offset":0});
                        return false;
                    }
                    let start = if i == *offset { *char_offset } else { 0 };
                    let clean = redact(&m.content);
                    let mut chars = clean.chars().skip(start);
                    let text: String = chars.by_ref().take(budget).collect();
                    if start > 0 && text.is_empty() {
                        invalid = true;
                        return false;
                    }
                    let length = text.chars().count();
                    budget -= length;
                    items.push(
                        json!({"message_id":m.id,"role":m.role,"created_at":m.created_at,
                        "offset":i,"char_offset":start,"content":text}),
                    );
                    if chars.next().is_some() {
                        next = json!({"offset":i,"char_offset":start+length});
                        return false;
                    }
                    true
                })?;
                if invalid || (*char_offset > 0 && items.is_empty()) {
                    return Err(Error::Invalid);
                }
                let mut session = metadata(&s);
                session["summary"] =
                    json!(redact(&s.summary).chars().take(1000).collect::<String>());
                Ok(json!({"session":session,"items":items,"next":next}))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn execute(store: &Store, name: &str, args: Value) -> Value {
        let query: Query = serde_json::from_value(json!({"tool":name,"arguments":args})).unwrap();
        query.execute(store).unwrap()
    }

    #[test]
    fn persisted_history_is_literal_filtered_and_resumable() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("history.redb");
        let store = Store::open(&path).unwrap();
        let session: Session = serde_json::from_value(json!({
            "id":"first","title":"凭据 <private>hidden-title</private>","source":"json",
            "summary":"部署与回滚","started_at":1,"updated_at":2
        }))
        .unwrap();
        store.upsert_session(&session).unwrap();
        let long = format!("{}C++ [a.b] 🐈", "中".repeat(12001));
        for (i, (role, content)) in [
            ("system", "system-only"),
            ("tool", "tool-only"),
            ("user", long.as_str()),
            ("assistant", "结束 <private>hidden-body</private>"),
        ]
        .into_iter()
        .enumerate()
        {
            store
                .append_message(&Message {
                    id: i.to_string(),
                    role: role.into(),
                    session_id: "first".into(),
                    content: content.into(),
                    created_at: i as i64,
                    external_id: None,
                })
                .unwrap();
        }
        drop(store);
        let db = Store::open(&path).unwrap();
        let search = |args| execute(&db, "session_search", args);
        for q in [
            "system-only",
            "tool-only",
            "hidden-title",
            "hidden-body",
            "[aXb]",
        ] {
            assert_eq!(search(json!({"query":q}))["items"], json!([]));
        }
        assert_eq!(
            search(json!({"query":"部署","source":"other"}))["items"],
            json!([])
        );
        assert_eq!(
            search(json!({"query":"部署","source":"json"}))["items"][0]["field"],
            "summary"
        );
        let hits = search(json!({"query":"c++ [a.b]"}));
        let hit = &hits["items"][0];
        assert_eq!(hit["offset"], 0);
        assert_eq!(hit["char_offset"], 11941);
        assert!(hit["snippet"].as_str().unwrap().contains("🐈"));
        let read = |offset, start| {
            execute(
                &db,
                "session_read",
                json!({"session_id":"first","offset":offset,"char_offset":start}),
            )
        };
        let page = read(0, 0);
        assert_eq!(page["next"], json!({"offset":0,"char_offset":12000}));
        let rest = read(0, 12000);
        assert_eq!(rest["items"][0]["content"], "中C++ [a.b] 🐈");
        assert_eq!(rest["items"][1]["role"], "assistant");
        assert!(rest["next"].is_null());
        assert!(!rest.to_string().contains("hidden-"));
    }
}
