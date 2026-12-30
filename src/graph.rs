use crate::model::{Memory, MemoryKind, MemoryStatus};
use crate::search::{is_stopword, tokenize, SearchIndex};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};

const MAX_EDGES_PER_NODE: usize = 6;
const SIMILARITY_THRESHOLD: f64 = 0.18;

#[derive(Debug, Clone, Serialize)]
pub struct GraphNode {
    pub id: String,
    pub kind: MemoryKind,
    pub title: String,
    pub content: String,
    pub project: String,
    pub tags: Vec<String>,
    pub status: MemoryStatus,
    pub source_session_id: Option<String>,
    pub supersedes: Option<String>,
    pub superseded_by: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub degree: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeKind {
    Supersedes,
    SameSession,
    SharedTag,
    Similarity,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphEdge {
    pub id: String,
    pub source: String,
    pub target: String,
    pub kind: EdgeKind,
    pub weight: f64,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub projects: Vec<String>,
    pub demo: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueryHopNode {
    pub id: String,
    pub hop: u8,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueryActiveEdge {
    pub id: String,
    pub from: String,
    pub to: String,
    pub hop: u8,
    pub label: String,
    pub kind: EdgeKind,
    pub weight: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphQueryResult {
    pub query: String,
    pub focus_id: Option<String>,
    pub seeds: Vec<String>,
    pub nodes: Vec<QueryHopNode>,
    pub edges: Vec<QueryActiveEdge>,
}

/// Builds the full memory relationship graph without extra LLM calls.
/// Edges come from: supersede history, same session, shared tags, and TF-IDF cosine similarity.
pub fn build_graph(
    memories: &[Memory],
    project_filter: Option<&str>,
    include_superseded: bool,
    demo: bool,
) -> GraphData {
    let proj_filter = project_filter
        .map(|p| p.trim().to_lowercase())
        .filter(|p| !p.is_empty());

    let mut all_projects: HashSet<String> = HashSet::new();
    for m in memories {
        if !m.project.trim().is_empty() {
            all_projects.insert(m.project.clone());
        }
    }
    let mut projects: Vec<String> = all_projects.into_iter().collect();
    projects.sort();

    let filtered: Vec<&Memory> = memories
        .iter()
        .filter(|m| include_superseded || m.status == MemoryStatus::Active)
        .filter(|m| {
            proj_filter
                .as_deref()
                .map(|p| m.project.to_lowercase() == p)
                .unwrap_or(true)
        })
        .collect();

    let n = filtered.len();
    let id_set: HashSet<&str> = filtered.iter().map(|m| m.id.as_str()).collect();

    // Build TF-IDF vectors for content similarity
    let mut doc_tf: Vec<HashMap<String, f64>> = Vec::with_capacity(n);
    let mut df: HashMap<String, usize> = HashMap::new();

    for m in &filtered {
        let mut tf: HashMap<String, f64> = HashMap::new();
        let mut add = |text: &str, w: f64| {
            for t in tokenize(text) {
                if t.chars().count() < 2 || is_stopword(&t) {
                    continue;
                }
                *tf.entry(t).or_insert(0.0) += w;
            }
        };
        add(&m.title, 2.2);
        for tag in &m.tags {
            add(tag, 1.8);
        }
        add(&m.content, 1.0);
        for term in tf.keys() {
            *df.entry(term.clone()).or_insert(0) += 1;
        }
        doc_tf.push(tf);
    }

    let nf = (n.max(1)) as f64;
    let mut tfidf_vecs: Vec<HashMap<String, f64>> = Vec::with_capacity(n);
    let mut norms: Vec<f64> = Vec::with_capacity(n);
    for tf in &doc_tf {
        let mut vec = HashMap::new();
        let mut sq_sum = 0.0;
        for (term, &raw_tf) in tf {
            let doc_freq = *df.get(term).unwrap_or(&1) as f64;
            let idf = ((nf + 1.0) / (doc_freq + 1.0)).ln() + 1.0;
            let w = (1.0 + raw_tf.ln()) * idf;
            sq_sum += w * w;
            vec.insert(term.clone(), w);
        }
        norms.push(sq_sum.sqrt().max(1e-9));
        tfidf_vecs.push(vec);
    }

    // Collect candidate edges keyed by unordered pair (min_idx, max_idx)
    let mut candidates: Vec<(usize, usize, EdgeKind, f64, String)> = Vec::new();

    for i in 0..n {
        let a = filtered[i];
        let a_tags: HashSet<String> = a.tags.iter().map(|t| t.to_lowercase()).collect();

        for j in (i + 1)..n {
            let b = filtered[j];

            // 1. Supersede relationship (highest priority)
            let is_supersede = a.supersedes.as_deref() == Some(b.id.as_str())
                || b.supersedes.as_deref() == Some(a.id.as_str())
                || a.superseded_by.as_deref() == Some(b.id.as_str())
                || b.superseded_by.as_deref() == Some(a.id.as_str());
            if is_supersede {
                candidates.push((i, j, EdgeKind::Supersedes, 1.0, "结论演进".to_string()));
                continue;
            }

            // 2. Same session
            let same_session = a.source_session_id.is_some()
                && a.source_session_id == b.source_session_id
                && !a.source_session_id.as_deref().unwrap_or("").is_empty();

            // 3. Shared tags
            let shared_tags: Vec<String> = b
                .tags
                .iter()
                .filter(|t| a_tags.contains(&t.to_lowercase()))
                .cloned()
                .collect();

            // 4. TF-IDF cosine similarity + top shared term
            let (cos_sim, top_term) =
                cosine_with_top_term(&tfidf_vecs[i], norms[i], &tfidf_vecs[j], norms[j]);

            if same_session {
                let label = if !shared_tags.is_empty() {
                    format!("同一会话 · {}", shared_tags[0])
                } else {
                    "同一会话".to_string()
                };
                let weight = (0.86 + 0.08 * cos_sim).min(0.96);
                candidates.push((i, j, EdgeKind::SameSession, weight, label));
            } else if !shared_tags.is_empty() {
                let tag_preview = shared_tags
                    .iter()
                    .take(2)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(" / ");
                let same_proj_bonus = if !a.project.is_empty() && a.project == b.project {
                    0.08
                } else {
                    0.0
                };
                let weight = (0.56
                    + (shared_tags.len().min(3) as f64) * 0.08
                    + 0.14 * cos_sim
                    + same_proj_bonus)
                    .min(0.88);
                candidates.push((
                    i,
                    j,
                    EdgeKind::SharedTag,
                    weight,
                    format!("都提到 {}", tag_preview),
                ));
            } else if cos_sim >= SIMILARITY_THRESHOLD {
                let label = match top_term {
                    Some(t) => format!("语义相近 · {}", t),
                    None => "内容相近".to_string(),
                };
                let weight = (0.35 + cos_sim * 0.55).min(0.82);
                candidates.push((i, j, EdgeKind::Similarity, weight, label));
            }
        }
    }

    // Sort candidates by weight desc and enforce MAX_EDGES_PER_NODE cap
    candidates.sort_by(|a, b| {
        b.3.partial_cmp(&a.3)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut deg = vec![0usize; n];
    let mut edges = Vec::new();

    for (i, j, kind, weight, label) in candidates {
        // Always keep Supersedes edges; cap others at MAX_EDGES_PER_NODE
        if kind != EdgeKind::Supersedes
            && (deg[i] >= MAX_EDGES_PER_NODE || deg[j] >= MAX_EDGES_PER_NODE)
        {
            continue;
        }
        deg[i] += 1;
        deg[j] += 1;
        let src = filtered[i].id.clone();
        let dst = filtered[j].id.clone();
        let edge_id = format!("e_{}_{}", i, j);
        edges.push(GraphEdge {
            id: edge_id,
            source: src,
            target: dst,
            kind,
            weight: (weight * 1000.0).round() / 1000.0,
            label,
        });
    }

    let nodes: Vec<GraphNode> = filtered
        .iter()
        .enumerate()
        .map(|(idx, m)| GraphNode {
            id: m.id.clone(),
            kind: m.kind,
            title: m.title.clone(),
            content: m.content.clone(),
            project: m.project.clone(),
            tags: m.tags.clone(),
            status: m.status,
            source_session_id: m.source_session_id.clone(),
            supersedes: m.supersedes.clone().filter(|id| id_set.contains(id.as_str())),
            superseded_by: m
                .superseded_by
                .clone()
                .filter(|id| id_set.contains(id.as_str())),
            created_at: m.created_at,
            updated_at: m.updated_at,
            degree: deg[idx],
        })
        .collect();

    GraphData {
        nodes,
        edges,
        projects,
        demo,
    }
}

fn cosine_with_top_term(
    a: &HashMap<String, f64>,
    norm_a: f64,
    b: &HashMap<String, f64>,
    norm_b: f64,
) -> (f64, Option<String>) {
    let (small, large) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let mut dot = 0.0;
    let mut best_term: Option<&str> = None;
    let mut best_contrib = 0.0;
    for (term, &wa) in small {
        if let Some(&wb) = large.get(term) {
            let prod = wa * wb;
            dot += prod;
            if prod > best_contrib {
                best_contrib = prod;
                best_term = Some(term.as_str());
            }
        }
    }
    if dot <= 0.0 {
        return (0.0, None);
    }
    let sim = dot / (norm_a * norm_b);
    (sim, best_term.map(|s| s.to_string()))
}

/// Expands a natural-language query or a clicked focus node across 1–2 hops of the graph.
pub fn expand_graph_query(
    graph: &GraphData,
    search: &SearchIndex,
    query: &str,
    focus_id: Option<&str>,
    project: Option<&str>,
    max_hops: u8,
) -> GraphQueryResult {
    let node_ids: HashSet<&str> = graph.nodes.iter().map(|n| n.id.as_str()).collect();

    let mut seed_scores: Vec<(String, f64)> = Vec::new();
    if let Some(fid) = focus_id.map(str::trim).filter(|s| !s.is_empty()) {
        if node_ids.contains(fid) {
            seed_scores.push((fid.to_string(), 10.0));
        }
    } else if !query.trim().is_empty() {
        let hits = search.search_memories(query, None, project, true, 6);
        let top_score = hits.first().map(|h| h.score).unwrap_or(1.0).max(0.01);
        for hit in hits {
            if !node_ids.contains(hit.memory.id.as_str()) {
                continue;
            }
            // Keep strong matches relative to top match so chain stays focused
            if seed_scores.is_empty() || hit.score >= top_score * 0.32 {
                seed_scores.push((hit.memory.id, hit.score));
            }
            if seed_scores.len() >= 5 {
                break;
            }
        }
    }

    if seed_scores.is_empty() {
        return GraphQueryResult {
            query: query.to_string(),
            focus_id: focus_id.map(|s| s.to_string()),
            seeds: vec![],
            nodes: vec![],
            edges: vec![],
        };
    }

    // Build adjacency list
    let mut adj: HashMap<&str, Vec<&GraphEdge>> = HashMap::new();
    for e in &graph.edges {
        adj.entry(e.source.as_str()).or_default().push(e);
        adj.entry(e.target.as_str()).or_default().push(e);
    }

    let mut visited_hop: HashMap<String, (u8, f64)> = HashMap::new();
    let mut queue: VecDeque<(String, u8, f64)> = VecDeque::new();
    let seeds: Vec<String> = seed_scores.iter().map(|(id, _)| id.clone()).collect();

    for (id, score) in seed_scores {
        visited_hop.insert(id.clone(), (0, score));
        queue.push_back((id, 0, score));
    }

    let mut active_edges: Vec<QueryActiveEdge> = Vec::new();
    let mut seen_edges: HashSet<String> = HashSet::new();

    while let Some((curr, hop, curr_score)) = queue.pop_front() {
        if hop >= max_hops {
            continue;
        }
        let mut neighbors = adj
            .get(curr.as_str())
            .cloned()
            .unwrap_or_default();
        // Expand along highest-weight edges first; limit fan-out at hop 1 so 2nd hop stays clean
        neighbors.sort_by(|a, b| {
            b.weight
                .partial_cmp(&a.weight)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let fan_limit = if hop == 0 { 5 } else { 2 };
        let mut taken = 0usize;

        for edge in neighbors {
            let next_id = if edge.source == curr {
                &edge.target
            } else {
                &edge.source
            };
            let next_hop = hop + 1;
            let next_score = curr_score * edge.weight * 0.65;

            let already = visited_hop.get(next_id).map(|(h, _)| *h);
            // Only traverse forward to unvisited or deeper nodes (or connect hop-0 seeds)
            let is_seed_to_seed = hop == 0 && already == Some(0);
            if already.is_some() && !is_seed_to_seed {
                continue;
            }

            if seen_edges.insert(edge.id.clone()) {
                active_edges.push(QueryActiveEdge {
                    id: edge.id.clone(),
                    from: curr.clone(),
                    to: next_id.clone(),
                    hop: next_hop,
                    label: edge.label.clone(),
                    kind: edge.kind,
                    weight: edge.weight,
                });
            }

            if already.is_none() {
                visited_hop.insert(next_id.clone(), (next_hop, next_score));
                queue.push_back((next_id.clone(), next_hop, next_score));
                taken += 1;
                if taken >= fan_limit {
                    break;
                }
            }
        }
    }

    let mut nodes: Vec<QueryHopNode> = visited_hop
        .into_iter()
        .map(|(id, (hop, score))| QueryHopNode {
            id,
            hop,
            score: (score * 100.0).round() / 100.0,
        })
        .collect();
    nodes.sort_by(|a, b| {
        a.hop
            .cmp(&b.hop)
            .then_with(|| {
                b.score
                    .partial_cmp(&a.score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    GraphQueryResult {
        query: query.to_string(),
        focus_id: focus_id.map(|s| s.to_string()),
        seeds,
        nodes,
        edges: active_edges,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::now_ms;

    fn mk(id: &str, kind: MemoryKind, title: &str, content: &str, project: &str, tags: &[&str], sid: Option<&str>) -> Memory {
        Memory {
            id: id.into(),
            kind,
            title: title.into(),
            content: content.into(),
            project: project.into(),
            tags: tags.iter().map(|s| s.to_string()).collect(),
            status: MemoryStatus::Active,
            superseded_by: None,
            supersedes: None,
            source_session_id: sid.map(|s| s.to_string()),
            created_at: now_ms(),
            updated_at: now_ms(),
            history: vec![],
        }
    }

    #[test]
    fn graph_builds_typed_edges_and_expands_hops() {
        let mut m1 = mk(
            "mem_1",
            MemoryKind::Pitfall,
            "Windows 交叉编译缺少静态 CRT",
            "使用 cargo-xwin 编译 Windows exe 时需要配置 +crt-static 避免缺少 VCRUNTIME140.dll",
            "linklink",
            &["cargo-xwin", "windows"],
            Some("ses_a"),
        );
        let m2 = mk(
            "mem_2",
            MemoryKind::Decision,
            "桌面端使用 WebView2 单文件窗口",
            "通过 wry 与 tao 封装原生窗口，关闭时最小化到系统托盘",
            "linklink",
            &["windows", "webview2"],
            Some("ses_a"),
        );
        let mut m3 = mk(
            "mem_3",
            MemoryKind::Convention,
            "界面统一采用浅色主题",
            "图谱界面使用浅色瓷白背景，不使用深色模式",
            "linklink",
            &["ui", "webview2"],
            Some("ses_b"),
        );
        m1.superseded_by = None;
        m3.supersedes = None;

        let mems = vec![m1, m2, m3];
        let graph = build_graph(&mems, None, true, false);
        assert_eq!(graph.nodes.len(), 3);
        assert!(graph.edges.iter().any(|e| e.kind == EdgeKind::SameSession));
        assert!(graph.edges.iter().any(|e| e.kind == EdgeKind::SharedTag));

        let idx = SearchIndex::rebuild(mems, vec![]);
        let res = expand_graph_query(&graph, &idx, "VCRUNTIME140 静态编译", None, None, 2);
        assert!(res.seeds.contains(&"mem_1".to_string()));
        assert!(res.nodes.iter().any(|n| n.id == "mem_2" && n.hop == 1));
        assert!(res.nodes.iter().any(|n| n.id == "mem_3" && n.hop == 2));
    }
}
