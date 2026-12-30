use crate::model::{Memory, MemoryKind, MemoryStatus, Session};
use jieba_rs::Jieba;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

fn jieba() -> &'static Jieba {
    static JIEBA: OnceLock<Jieba> = OnceLock::new();
    JIEBA.get_or_init(Jieba::new)
}

/// Tokenizes mixed Chinese + English + code identifiers into lowercase search terms.
pub fn tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    for seg in jieba().cut_for_search(text, true) {
        let trimmed = seg.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.chars().all(|c| !c.is_alphanumeric()) {
            continue;
        }
        let lower = trimmed.to_lowercase();
        let is_ascii_ident = trimmed.is_ascii()
            && trimmed
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '/' | '.' | ':'));
        if is_ascii_ident {
            let parts = split_code_identifier(trimmed);
            if parts.len() > 1 {
                tokens.push(lower);
                tokens.extend(parts);
            } else {
                tokens.push(lower);
            }
        } else {
            tokens.push(lower);
        }
    }
    tokens
}

/// Splits camelCase, PascalCase, snake_case, kebab-case, paths, and :: namespaces.
pub fn split_code_identifier(ident: &str) -> Vec<String> {
    let mut out = Vec::new();
    for chunk in ident.split(|c: char| matches!(c, '_' | '-' | '/' | '\\' | '.' | ':')) {
        if chunk.is_empty() {
            continue;
        }
        let chars: Vec<char> = chunk.chars().collect();
        let mut start = 0;
        for i in 1..chars.len() {
            let prev = chars[i - 1];
            let curr = chars[i];
            let next = chars.get(i + 1).copied();
            let boundary = (prev.is_ascii_lowercase() && curr.is_ascii_uppercase())
                || (prev.is_ascii_digit() && curr.is_ascii_alphabetic())
                || (prev.is_ascii_alphabetic() && curr.is_ascii_digit())
                || (prev.is_ascii_uppercase()
                    && curr.is_ascii_uppercase()
                    && next.map(|n| n.is_ascii_lowercase()).unwrap_or(false));
            if boundary {
                let piece: String = chars[start..i].iter().collect();
                if !piece.is_empty() {
                    out.push(piece.to_lowercase());
                }
                start = i;
            }
        }
        let tail: String = chars[start..].iter().collect();
        if !tail.is_empty() {
            out.push(tail.to_lowercase());
        }
    }
    out
}

#[derive(Debug, Clone)]
struct IndexedDoc {
    term_weights: HashMap<String, f64>,
    doc_len: f64,
    lower_blob: String,
}

impl IndexedDoc {
    fn from_memory(m: &Memory) -> Self {
        let mut tw: HashMap<String, f64> = HashMap::new();
        let mut len = 0.0;
        let mut add = |text: &str, weight: f64| {
            for t in tokenize(text) {
                *tw.entry(t).or_insert(0.0) += weight;
                len += weight;
            }
        };
        add(&m.title, 3.0);
        for tag in &m.tags {
            add(tag, 2.0);
        }
        add(&m.project, 1.5);
        add(&m.content, 1.0);
        let lower_blob = format!(
            "{} {} {} {}",
            m.title.to_lowercase(),
            m.tags.join(" ").to_lowercase(),
            m.project.to_lowercase(),
            m.content.to_lowercase()
        );
        Self {
            term_weights: tw,
            doc_len: len.max(1.0),
            lower_blob,
        }
    }

    fn from_session(s: &Session) -> Self {
        let mut tw: HashMap<String, f64> = HashMap::new();
        let mut len = 0.0;
        let mut add = |text: &str, weight: f64| {
            for t in tokenize(text) {
                *tw.entry(t).or_insert(0.0) += weight;
                len += weight;
            }
        };
        add(&s.title, 3.0);
        add(&s.project, 1.5);
        add(&s.summary, 2.0);
        let lower_blob = format!(
            "{} {} {}",
            s.title.to_lowercase(),
            s.project.to_lowercase(),
            s.summary.to_lowercase()
        );
        Self {
            term_weights: tw,
            doc_len: len.max(1.0),
            lower_blob,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct MemorySearchHit {
    pub memory: Memory,
    pub score: f64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SessionSearchHit {
    pub session: Session,
    pub score: f64,
}

pub struct SearchIndex {
    memories: HashMap<String, (Memory, IndexedDoc)>,
    sessions: HashMap<String, (Session, IndexedDoc)>,
}

impl SearchIndex {
    pub fn new() -> Self {
        Self {
            memories: HashMap::new(),
            sessions: HashMap::new(),
        }
    }

    pub fn rebuild(memories: Vec<Memory>, sessions: Vec<Session>) -> Self {
        let mut idx = Self::new();
        for m in memories {
            idx.upsert_memory(m);
        }
        for s in sessions {
            idx.upsert_session(s);
        }
        idx
    }

    pub fn upsert_memory(&mut self, memory: Memory) {
        let doc = IndexedDoc::from_memory(&memory);
        self.memories.insert(memory.id.clone(), (memory, doc));
    }

    pub fn upsert_session(&mut self, session: Session) {
        let doc = IndexedDoc::from_session(&session);
        self.sessions.insert(session.id.clone(), (session, doc));
    }

    pub fn search_memories(
        &self,
        query: &str,
        kind: Option<MemoryKind>,
        project: Option<&str>,
        include_superseded: bool,
        limit: usize,
    ) -> Vec<MemorySearchHit> {
        let candidates: Vec<&(Memory, IndexedDoc)> = self
            .memories
            .values()
            .filter(|(m, _)| {
                if !include_superseded && m.status != MemoryStatus::Active {
                    return false;
                }
                if let Some(k) = kind {
                    if m.kind != k {
                        return false;
                    }
                }
                if let Some(p) = project {
                    let p = p.trim();
                    if !p.is_empty() && !m.project.eq_ignore_ascii_case(p) {
                        return false;
                    }
                }
                true
            })
            .collect();

        let q_trimmed = query.trim();
        if q_trimmed.is_empty() {
            let mut list: Vec<MemorySearchHit> = candidates
                .into_iter()
                .map(|(m, _)| MemorySearchHit {
                    memory: m.clone(),
                    score: 0.0,
                })
                .collect();
            list.sort_by(|a, b| b.memory.updated_at.cmp(&a.memory.updated_at));
            list.truncate(limit);
            return list;
        }

        let q_tokens: Vec<String> = {
            let mut seen = HashSet::new();
            tokenize(q_trimmed)
                .into_iter()
                .filter(|t| seen.insert(t.clone()))
                .collect()
        };
        let q_lower = q_trimmed.to_lowercase();
        let n = candidates.len().max(1) as f64;
        let avg_dl = candidates.iter().map(|(_, d)| d.doc_len).sum::<f64>() / n;
        let mut df: HashMap<&str, usize> = HashMap::new();
        for (_, doc) in &candidates {
            for qt in &q_tokens {
                if doc.term_weights.contains_key(qt) {
                    *df.entry(qt.as_str()).or_insert(0) += 1;
                }
            }
        }

        let k1 = 1.2_f64;
        let b = 0.75_f64;
        let mut hits = Vec::new();
        for (m, doc) in candidates {
            let mut score = 0.0;
            for qt in &q_tokens {
                if let Some(&tf) = doc.term_weights.get(qt) {
                    let doc_freq = *df.get(qt.as_str()).unwrap_or(&0) as f64;
                    let idf = ((n - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln();
                    let denom = tf + k1 * (1.0 - b + b * (doc.doc_len / avg_dl.max(1.0)));
                    score += idf * (tf * (k1 + 1.0)) / denom.max(1e-6);
                }
            }
            if doc.lower_blob.contains(&q_lower) {
                score += 2.5;
            }
            if score > 0.0 {
                hits.push(MemorySearchHit {
                    memory: m.clone(),
                    score,
                });
            }
        }

        hits.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.memory.updated_at.cmp(&a.memory.updated_at))
        });
        hits.truncate(limit);
        hits
    }

    pub fn search_sessions(
        &self,
        query: &str,
        project: Option<&str>,
        limit: usize,
    ) -> Vec<SessionSearchHit> {
        let candidates: Vec<&(Session, IndexedDoc)> = self
            .sessions
            .values()
            .filter(|(s, _)| {
                if let Some(p) = project {
                    let p = p.trim();
                    if !p.is_empty() && !s.project.eq_ignore_ascii_case(p) {
                        return false;
                    }
                }
                true
            })
            .collect();

        let q_trimmed = query.trim();
        if q_trimmed.is_empty() {
            let mut list: Vec<SessionSearchHit> = candidates
                .into_iter()
                .map(|(s, _)| SessionSearchHit {
                    session: s.clone(),
                    score: 0.0,
                })
                .collect();
            list.sort_by(|a, b| b.session.updated_at.cmp(&a.session.updated_at));
            list.truncate(limit);
            return list;
        }

        let q_tokens: Vec<String> = {
            let mut seen = HashSet::new();
            tokenize(q_trimmed)
                .into_iter()
                .filter(|t| seen.insert(t.clone()))
                .collect()
        };
        let q_lower = q_trimmed.to_lowercase();
        let n = candidates.len().max(1) as f64;
        let avg_dl = candidates.iter().map(|(_, d)| d.doc_len).sum::<f64>() / n;
        let mut df: HashMap<&str, usize> = HashMap::new();
        for (_, doc) in &candidates {
            for qt in &q_tokens {
                if doc.term_weights.contains_key(qt) {
                    *df.entry(qt.as_str()).or_insert(0) += 1;
                }
            }
        }

        let k1 = 1.2_f64;
        let b = 0.75_f64;
        let mut hits = Vec::new();
        for (s, doc) in candidates {
            let mut score = 0.0;
            for qt in &q_tokens {
                if let Some(&tf) = doc.term_weights.get(qt) {
                    let doc_freq = *df.get(qt.as_str()).unwrap_or(&0) as f64;
                    let idf = ((n - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln();
                    let denom = tf + k1 * (1.0 - b + b * (doc.doc_len / avg_dl.max(1.0)));
                    score += idf * (tf * (k1 + 1.0)) / denom.max(1e-6);
                }
            }
            if doc.lower_blob.contains(&q_lower) {
                score += 2.5;
            }
            if score > 0.0 {
                hits.push(SessionSearchHit {
                    session: s.clone(),
                    score,
                });
            }
        }

        hits.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.session.updated_at.cmp(&a.session.updated_at))
        });
        hits.truncate(limit);
        hits
    }

    pub fn projects(&self) -> Vec<(String, usize)> {
        let mut counts: HashMap<String, usize> = HashMap::new();
        for (m, _) in self.memories.values() {
            if m.status == MemoryStatus::Active && !m.project.trim().is_empty() {
                *counts.entry(m.project.clone()).or_insert(0) += 1;
            }
        }
        for (s, _) in self.sessions.values() {
            if !s.project.trim().is_empty() {
                counts.entry(s.project.clone()).or_insert(0);
            }
        }
        let mut out: Vec<(String, usize)> = counts.into_iter().collect();
        out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_memory(id: &str, title: &str, content: &str, status: MemoryStatus) -> Memory {
        Memory {
            id: id.into(),
            kind: MemoryKind::Decision,
            title: title.into(),
            content: content.into(),
            project: "linklink".into(),
            tags: vec!["rust".into()],
            status,
            superseded_by: None,
            supersedes: None,
            source_session_id: None,
            created_at: 1000,
            updated_at: 1000,
            history: vec![],
        }
    }

    #[test]
    fn splits_code_identifiers_and_chinese() {
        let toks = tokenize("修复 UserAuthService::handle_login 交叉编译卡住的问题");
        assert!(toks.contains(&"user".to_string()));
        assert!(toks.contains(&"auth".to_string()));
        assert!(toks.contains(&"service".to_string()));
        assert!(toks.contains(&"handle".to_string()));
        assert!(toks.contains(&"login".to_string()));
        assert!(toks.contains(&"交叉编译".to_string()) || toks.contains(&"编译".to_string()));
    }

    #[test]
    fn search_excludes_superseded_by_default() {
        let mut idx = SearchIndex::new();
        idx.upsert_memory(sample_memory(
            "m1",
            "旧方案使用 SQLite",
            "数据库采用 SQLite 存储",
            MemoryStatus::Superseded,
        ));
        idx.upsert_memory(sample_memory(
            "m2",
            "新方案改用 redb",
            "数据库改用纯 Rust 的 redb 单文件存储",
            MemoryStatus::Active,
        ));

        let active_hits = idx.search_memories("数据库", None, None, false, 10);
        assert_eq!(active_hits.len(), 1);
        assert_eq!(active_hits[0].memory.id, "m2");

        let all_hits = idx.search_memories("数据库", None, None, true, 10);
        assert_eq!(all_hits.len(), 2);
    }
}
