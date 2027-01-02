//! Derived candidate index only. Read and classify the winning rows in the
//! original redb snapshot. Never trust the index for visibility or totals.
use super::*;
use crate::{redact::redact, semantic::Concepts};
use redb::{ReadTransaction, WriteTransaction};
use rusqlite::{params, Connection};
use std::{collections::HashSet, sync::Mutex};
pub(super) const LOG: TableDefinition<u64, &str> = TableDefinition::new("search_changes_v1");
const WINDOW: u64 = 65536;
type Fallible<T> = Result<T, Box<dyn std::error::Error>>;
pub(super) fn changed(tx: &WriteTransaction, kind: char, id: &str) -> Result<(), String> {
    let mut log = tx.open_table(LOG).map_err(|e| e.to_string())?;
    let seq = log
        .last()
        .map_err(|e| e.to_string())?
        .map_or(1, |(n, _)| n.value() + 1);
    let event = format!("{}{}{}", crate::model::new_id("seq"), kind, id);
    // JSON keeps colons and arbitrary session IDs unambiguous.
    let row = serde_json::to_string(&(event, kind, id)).unwrap();
    log.insert(seq, row.as_str()).map_err(|e| e.to_string())?;
    if seq > WINDOW {
        log.remove(seq - WINDOW).map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub(super) struct Sidecar {
    started: std::sync::Once,
    building: std::sync::atomic::AtomicBool,
    path: std::path::PathBuf,
    db: Mutex<Option<Connection>>,
}
pub(super) struct Candidates {
    pub ids: HashSet<String>,
    pub notes: HashSet<String>,
}
fn grams(s: &str) -> Vec<String> {
    let chars = s
        .to_lowercase()
        .replace('ſ', "s")
        .chars()
        .collect::<Vec<_>>();
    chars
        .windows(3)
        .map(|c| format!("g{:x}z{:x}z{:x}", c[0] as u32, c[1] as u32, c[2] as u32))
        .collect()
}
fn bigrams(s: &str) -> Vec<String> {
    s.to_lowercase()
        .replace('ſ', "s")
        .chars()
        .collect::<Vec<_>>()
        .windows(2)
        .map(|c| format!("b{:x}z{:x}", c[0] as u32, c[1] as u32))
        .collect()
}
fn tokens(out: &mut HashSet<String>, text: &str) {
    let s = redact(text);
    out.extend(grams(&s));
    out.extend(bigrams(&s));
    out.extend(Concepts::parse(&s).ids().map(|n| format!("c{n}")));
    out.extend(
        crate::search::tokenize(&s)
            .into_iter()
            .map(|t| format!("w{t}")),
    );
}
fn expression(q: &str, hybrid: bool) -> Option<String> {
    // Unicode simple fold beyond ASCII/CJK and very short strings use
    // the original bounded regex matcher. No user-provided FTS syntax.
    if !q
        .chars()
        .all(|c| c.is_ascii() || ('一'..='鿿').contains(&c))
    {
        return None;
    }
    let mut parts = vec![q.to_owned()];
    let mut clauses = vec![];
    if hybrid {
        clauses.extend(Concepts::parse(q).ids().map(|n| format!("c{n}")));
        if !q.is_ascii() || q.contains(char::is_whitespace) {
            let words = crate::search::tokenize_query(q)
                .into_iter()
                .filter(|w| {
                    w.chars().count() >= 2
                        && !crate::search::is_stopword(w)
                        && !crate::search::is_generic_term(w)
                })
                .collect::<HashSet<_>>();
            if words.len() > 1 {
                parts.extend(words)
            }
        }
    }
    for s in parts {
        let g = if s.chars().count() == 2 {
            bigrams(&s)
        } else {
            grams(&s)
        };
        if g.is_empty() {
            return None;
        }
        clauses.push(format!(
            "({})",
            g.into_iter().take(24).collect::<Vec<_>>().join(" AND ")
        ));
    }
    Some(clauses.join(" OR "))
}
impl Sidecar {
    pub fn new(path: &Path) -> Self {
        let mut name = path.as_os_str().to_owned();
        name.push(".search-v1.sqlite");
        Self {
            started: Default::default(),
            building: Default::default(),
            path: name.into(),
            db: Mutex::new(None),
        }
    }
    #[cfg(test)]
    fn find(&self, tx: &ReadTransaction, q: &str, hybrid: bool) -> Option<Candidates> {
        self.select(tx, q, hybrid, &[])
    }
    pub fn select(
        &self,
        tx: &ReadTransaction,
        q: &str,
        hybrid: bool,
        insights: &[dream::Insight],
    ) -> Option<Candidates> {
        if std::env::var_os("LINKLINK_DISABLE_FTS").is_some() {
            return None;
        }
        let expr = expression(q, hybrid)?;
        if self.building.load(std::sync::atomic::Ordering::Acquire) {
            return None;
        }
        self.run(tx, &expr, insights)
    }
    fn run(
        &self,
        tx: &ReadTransaction,
        expr: &str,
        insights: &[dream::Insight],
    ) -> Option<Candidates> {
        let mut db = self.db.try_lock().ok()?;
        if db.is_none() {
            let c = Connection::open(&self.path).ok()?;
            c.execute_batch("PRAGMA trusted_schema=OFF;
              CREATE TABLE IF NOT EXISTS mark(seq INTEGER, token TEXT);
              CREATE TABLE IF NOT EXISTS docs(key TEXT UNIQUE,sid TEXT,mid TEXT);
              CREATE INDEX IF NOT EXISTS links ON docs(sid);
              CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(body,content='',contentless_delete=1,detail=none);").ok()?;
            *db = Some(c);
        }
        lookup(db.as_mut()?, tx, expr, insights).ok()
    }
}
impl Store {
    // HTTP cold start must not wait for an entire index build. Readers use
    // the original snapshot scan until the SQLite transaction commits.
    pub(crate) fn warm_history(self: &std::sync::Arc<Self>) {
        use std::sync::atomic::Ordering;
        if std::env::var_os("LINKLINK_DISABLE_FTS").is_some() {
            return;
        }
        self.index.started.call_once(|| {
            let store = self.clone();
            store.index.building.store(true, Ordering::Release);
            tokio::task::spawn_blocking(move || {
                if let Ok(tx) = store.db.begin_read() {
                    store.index.run(&tx, "warmup", &[]);
                }
                store.index.building.store(false, Ordering::Release);
            });
        });
    }
}
fn lookup(
    db: &mut Connection,
    tx: &ReadTransaction,
    expr: &str,
    insights: &[dream::Insight],
) -> Fallible<Candidates> {
    let log = tx.open_table(LOG)?;
    let (n, last) = log.last()?.ok_or("missing epoch")?;
    let n = n.value();
    let sql = db.transaction()?;
    let (prev, token) = sql.query_row(
        "SELECT COALESCE(max(seq),0),coalesce(token,'') FROM mark",
        [],
        |r| Ok((r.get::<_, u64>(0)?, r.get::<_, String>(1)?)),
    )?;
    if prev > n {
        return Err("older snapshot".into());
    }
    if prev == 0 || !log.get(prev)?.is_some_and(|v| v.value() == token) {
        sql.execute_batch("DELETE FROM docs; DELETE FROM terms;")?;
        for (kind, tab) in [('s', SESSIONS), ('m', MEMORIES)] {
            for row in tx.open_table(tab)?.iter()? {
                project(&sql, tx, kind, row?.0.value())?;
            }
        }
    } else if prev < n {
        let mut unique = HashSet::new();
        for row in log.range((prev + 1)..)? {
            let (_, kind, id): (String, char, String) = serde_json::from_str(row?.1.value())?;
            if unique.insert((kind, id.clone())) {
                project(&sql, tx, kind, &id)?
            }
        }
    }
    if n != prev || token != last.value() {
        sql.execute("DELETE FROM mark", [])?;
        sql.execute("INSERT INTO mark VALUES(?,?)", params![n, last.value()])?;
    }
    sql.commit()?;
    let mut stmt = db.prepare(
        "SELECT DISTINCT sid FROM terms JOIN docs ON docs.rowid=terms.rowid WHERE terms MATCH ?",
    )?;
    let mut ids = stmt
        .query_map([expr], |r| r.get(0))?
        .collect::<rusqlite::Result<HashSet<String>>>()?;
    // Derived insights can change independently. Always admit their current
    // evidence and use the existing visibility and quote checks.
    ids.extend(
        insights
            .iter()
            .flat_map(|i| i.evidence.iter().map(|e| e.session_id.clone())),
    );
    let notes = links(db, &ids)?;
    Ok(Candidates { ids, notes })
}
fn links(db: &Connection, ids: &HashSet<String>) -> Fallible<HashSet<String>> {
    let mut stmt = db.prepare("SELECT mid FROM docs WHERE sid=? AND mid IS NOT NULL")?;
    let mut notes = HashSet::new();
    for sid in ids {
        for row in stmt.query_map([sid], |r| r.get::<_, String>(0))? {
            notes.insert(row?);
        }
    }
    Ok(notes)
}
fn project(sql: &Connection, tx: &ReadTransaction, kind: char, id: &str) -> Fallible<()> {
    let key = format!("{kind}{id}");
    sql.execute(
        "DELETE FROM terms WHERE rowid=(SELECT rowid FROM docs WHERE key=?)",
        [&key],
    )?;
    sql.execute("DELETE FROM docs WHERE key=?", [&key])?;
    let mut words = HashSet::new();
    let (sid, mid) = if kind == 'm' {
        let Some(v) = tx.open_table(MEMORIES)?.get(id)? else {
            return Ok(());
        };
        let m: Memory = serde_json::from_slice(v.value())?;
        let Some(sid) = m.source_session_id else {
            return Ok(());
        };
        let tags = m.tags.iter().map(|t| redact(t)).collect::<Vec<_>>();
        tokens(
            &mut words,
            &format!("{}\n{}\n{}", m.title, m.content, tags.join(" ")),
        );
        (sid, Some(id))
    } else {
        let Some(v) = tx.open_table(SESSIONS)?.get(id)? else {
            return Ok(());
        };
        let s: Session = serde_json::from_slice(v.value())?;
        tokens(&mut words, &s.title);
        tokens(&mut words, &s.summary);
        history::visit_messages(tx, id, |_, m| {
            tokens(&mut words, &m.content);
            true
        })
        .map_err(|_| "messages")?;
        (s.id, None)
    };
    sql.execute("INSERT INTO docs VALUES(?,?,?)", params![key, sid, mid])?;
    sql.execute(
        "INSERT INTO terms(rowid,body) VALUES(?,?)",
        params![
            sql.last_insert_rowid(),
            words.into_iter().collect::<Vec<_>>().join(" ")
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn legacy_replay_deletion_rollback_and_rebuild() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("legacy.redb");
        let s = json!({"id":"a:b","source":"codex","title":"legacy","project":"X","started_at":1,"updated_at":2,"message_count":1});
        let msg = json!({"id":"msg_rollout_x","role":"user","session_id":"a:b","content":"TQ-4317 EADDRINUSE","created_at":1});
        {
            let db = Database::create(&path).unwrap();
            let tx = db.begin_write().unwrap();
            tx.open_table(SESSIONS)
                .unwrap()
                .insert("a:b", serde_json::to_vec(&s).unwrap().as_slice())
                .unwrap();
            tx.open_table(MESSAGES)
                .unwrap()
                .insert(
                    "a:b:0000000000000001:msg_rollout_x",
                    serde_json::to_vec(&msg).unwrap().as_slice(),
                )
                .unwrap();
            tx.commit().unwrap();
        }
        let find = |db: &Store, q: &str| {
            db.index
                .find(&db.db.begin_read().unwrap(), q, true)
                .unwrap()
                .ids
                .contains("a:b")
        };
        let db = Store::open(&path).unwrap();
        assert!(find(&db, "TQ-4317"));
        let old = db.db.begin_read().unwrap();
        db.sync_rollout("a:b", &[]).unwrap();
        drop(db);
        drop(old);
        let db = Store::open(&path).unwrap();
        assert!(!find(&db, "TQ-4317"));
        let old = db.db.begin_read().unwrap();
        db.sync_rollout("a:b", &[serde_json::from_value(msg).unwrap()])
            .unwrap();
        assert!(find(&db, "TQ-4317"));
        assert!(db.index.find(&old, "TQ-4317", true).is_none());
        drop(old);
        let file = db.index.path.clone();
        drop(db);
        std::fs::write(&file, b"broken").unwrap();
        let db = Store::open(&path).unwrap();
        assert!(db
            .index
            .find(&db.db.begin_read().unwrap(), "TQ-4317", true)
            .is_none());
        drop(db);
        std::fs::remove_file(file).unwrap();
        assert!(find(&Store::open(&path).unwrap(), "TQ-4317"));
    }
}
