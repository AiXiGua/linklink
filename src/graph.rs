use crate::model::{Memory, MemoryKind, MemoryStatus};
use crate::search::{is_generic_term, is_stopword, tokenize, SearchIndex};
use crate::semantic::{Concepts, Match, TOP_K};
use serde::Serialize;
use std::sync::{Arc, Mutex, OnceLock};
#[derive(Default)]
pub(crate) struct Cache(Mutex<VecDeque<Entry>>);
struct Entry {
    generation: u64,
    vectors: Arc<crate::vectors::Snapshot>,
    scope: (Option<String>, bool, bool),
    graph: Arc<GraphData>,
}
impl Cache {
    pub(crate) fn get(
        &self,
        store: &crate::store::Store,
        project: Option<&str>,
        superseded: bool,
        semantic: bool,
        vectors: Arc<crate::vectors::Snapshot>,
    ) -> Result<Arc<GraphData>, String> {
        let mut entries = self.0.lock().map_err(|_| "graph lock")?;
        let generation = store.graph_generation()?;
        let scope = (project.map(str::to_owned), superseded, semantic);
        entries.retain(|e| e.generation == generation && Arc::ptr_eq(&vectors, &e.vectors));
        if let Some(e) = entries.iter().find(|e| e.scope == scope) {
            return Ok(e.graph.clone());
        }
        let graph = Arc::new(
            build_indexed_graph(
                &store.visible_memories()?,
                project,
                superseded,
                false,
                &vectors,
            )
            .filter_semantic(semantic),
        );
        if entries.len() == 4 {
            entries.pop_front();
        }
        entries.push_back(Entry {
            generation,
            vectors,
            scope,
            graph: graph.clone(),
        });
        Ok(graph)
    }
}
use std::collections::{HashMap, HashSet, VecDeque};

const MAX_EDGES_PER_NODE: usize = 6;
const SIMILARITY_THRESHOLD: f64 = 0.20;
const MAX_SEEDS: usize = 3;
const MAX_CHAIN_NODES: usize = 11;
const SEED_SCORE_RATIO: f64 = 0.48;
const MIN_EDGE_WEIGHT_HOP1: f64 = 0.44;
const MIN_EDGE_WEIGHT_HOP2: f64 = 0.56;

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
    Semantic,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphEdge {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub semantic: Option<Match>,
    /// Snapshot revisions for source and target, in evidence order.
    pub source_updated_at: i64,
    pub target_updated_at: i64,
    pub id: String,
    pub source: String,
    pub target: String,
    pub kind: EdgeKind,
    pub weight: f64,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphData {
    #[serde(skip)]
    adjacency: OnceLock<HashMap<String, Vec<usize>>>,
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

impl GraphData {
    pub fn filter_semantic(mut self, only: bool) -> Self {
        if only {
            self.adjacency.take();
            self.edges.retain(|e| e.semantic.is_some());
            let mut degree = HashMap::new();
            for e in &self.edges {
                *degree.entry(&e.source).or_insert(0) += 1;
                *degree.entry(&e.target).or_insert(0) += 1;
            }
            self.nodes.retain_mut(|n| {
                n.degree = degree.get(&n.id).copied().unwrap_or(0);
                n.degree != 0
            });
        }
        self
    }
}

/// Builds the full memory relationship graph without extra LLM calls.
/// Edges come from: supersede history, same session, specific shared tags, TF-IDF cosine similarity and mutual concept neighbors.
pub fn build_graph(
    memories: &[Memory],
    project_filter: Option<&str>,
    include_superseded: bool,
    demo: bool,
) -> GraphData {
    build_indexed_graph(
        memories,
        project_filter,
        include_superseded,
        demo,
        &Default::default(),
    )
}

pub fn build_indexed_graph(
    memories: &[Memory],
    project_filter: Option<&str>,
    include_superseded: bool,
    demo: bool,
    vectors: &crate::vectors::Snapshot,
) -> GraphData {
    build_candidates(
        memories,
        project_filter,
        include_superseded,
        demo,
        vectors,
        false,
    )
}
fn build_candidates(
    memories: &[Memory],
    project_filter: Option<&str>,
    include_superseded: bool,
    demo: bool,
    vectors: &crate::vectors::Snapshot,
    exhaustive: bool,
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

    // Compute tag document frequency so generic / overly common tags are discounted
    let mut tag_df: HashMap<String, usize> = HashMap::new();
    for m in &filtered {
        let unique_tags: HashSet<String> = m.tags.iter().map(|t| t.to_lowercase()).collect();
        for t in unique_tags {
            *tag_df.entry(t).or_insert(0) += 1;
        }
    }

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
                let term_w = if is_generic_term(&t) { w * 0.4 } else { w };
                *tf.entry(t).or_insert(0.0) += term_w;
            }
        };
        add(&m.title, 2.2);
        for tag in &m.tags {
            add(tag, 1.6);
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

    let is_tag_generic = |tag_lower: &str| -> bool {
        if is_generic_term(tag_lower) {
            return true;
        }
        if n >= 10 {
            let freq = *tag_df.get(tag_lower).unwrap_or(&1) as f64;
            if freq / nf > 0.16 {
                return true;
            }
        }
        false
    };

    // Collect candidate edges keyed by unordered pair (min_idx, max_idx)
    let mut candidates: Vec<(usize, usize, EdgeKind, f64, String)> = Vec::new();

    let concepts: Vec<_> = filtered.iter().map(|m| Concepts::memory(m)).collect();
    let dense: Vec<_> = filtered.iter().map(|m| vectors.vector(m)).collect();
    // Retain O(nK) semantic candidates even if all documents cover one topic.
    let mut nearest = vec![Vec::<(usize, f64)>::new(); n];
    // Preserve full-scope DF and global degree competition. If two documents
    // share only frequent terms, Cauchy-Schwarz bounds their cosine by the
    // product of their normalized frequent-subvector lengths. Never prune
    // structural links, common concepts, or pairs with dense coverage.
    let mut posts = HashMap::<String, Vec<usize>>::new();
    let mut keys = vec![Vec::new(); n];
    let mut residual = vec![0.; n];
    for (i, m) in filtered.iter().enumerate() {
        let k = &mut keys[i];
        if let Some(sid) = m.source_session_id.as_ref().filter(|s| !s.is_empty()) {
            k.push(format!("s{sid}"));
        }
        k.extend(m.tags.iter().map(|t| format!("t{}", t.to_lowercase())));
        k.extend(
            [Some(&m.id), m.supersedes.as_ref(), m.superseded_by.as_ref()]
                .into_iter()
                .flatten()
                .map(|id| format!("r{id}")),
        );
        k.extend(concepts[i].ids().map(|id| format!("c{id}")));
        if dense[i].is_some() {
            k.push("dense".into());
        }
        let mut tail = 0.;
        for (term, w) in &tfidf_vecs[i] {
            if df[term] * 8 > n {
                tail += w * w;
            } else {
                k.push(format!("w{term}"));
            }
        }
        residual[i] = tail.sqrt() / norms[i];
        for key in k {
            posts.entry(key.clone()).or_default().push(i);
        }
    }
    let mut tails = (0..n).collect::<Vec<_>>();
    tails.sort_by(|&a, &b| residual[b].total_cmp(&residual[a]));
    let mut marks = vec![usize::MAX; n];
    for i in 0..n {
        let a = filtered[i];
        let a_tags: HashSet<String> = a.tags.iter().map(|t| t.to_lowercase()).collect();

        let mut targets = Vec::new();
        let mut add = |j: usize| {
            if j > i && marks[j] != i {
                marks[j] = i;
                targets.push(j);
            }
        };
        if exhaustive {
            (i + 1..n).for_each(&mut add);
        } else {
            for key in &keys[i] {
                posts[key].iter().copied().for_each(&mut add);
            }
            for &j in &tails {
                if residual[i] * residual[j] + 1e-9 < SIMILARITY_THRESHOLD {
                    break;
                }
                add(j);
            }
            targets.sort_unstable();
        }
        for j in targets {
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

            let similarity = dense[i]
                .zip(dense[j])
                .and_then(|(x, y)| vectors.score(x, y))
                .or_else(|| concepts[i].similarity(&concepts[j]));
            if let Some(score) = similarity {
                for (from, to) in [(i, j), (j, i)] {
                    let list = &mut nearest[from];
                    list.push((to, score));
                    // Prefer nearby revisions on ties so a popular topic isn't
                    // monopolized by the same few IDs on every node.
                    list.sort_by(|(a, x), (b, y)| {
                        y.total_cmp(x)
                            .then_with(|| from.abs_diff(*a).cmp(&from.abs_diff(*b)))
                            .then_with(|| filtered[*a].id.cmp(&filtered[*b].id))
                    });
                    list.truncate(TOP_K);
                }
            }

            // 2. Same session
            let same_session = a.source_session_id.is_some()
                && a.source_session_id == b.source_session_id
                && !a.source_session_id.as_deref().unwrap_or("").is_empty();

            // 3. Shared tags, sorted rarest (most specific) first
            let mut shared_tags: Vec<String> = b
                .tags
                .iter()
                .filter(|t| a_tags.contains(&t.to_lowercase()))
                .cloned()
                .collect();
            shared_tags.sort_by_key(|t| {
                let lower = t.to_lowercase();
                let gen_rank = if is_tag_generic(&lower) {
                    1usize
                } else {
                    0usize
                };
                let freq = *tag_df.get(&lower).unwrap_or(&usize::MAX);
                (gen_rank, freq)
            });

            // 4. TF-IDF cosine similarity + top shared term
            let (cos_sim, top_term) =
                cosine_with_top_term(&tfidf_vecs[i], norms[i], &tfidf_vecs[j], norms[j]);
            let same_proj = !a.project.is_empty() && a.project == b.project;

            if same_session {
                let label = if let Some(best_tag) = shared_tags.first() {
                    if !is_tag_generic(&best_tag.to_lowercase()) {
                        format!("同一会话 · {}", best_tag)
                    } else {
                        "同一会话".to_string()
                    }
                } else {
                    "同一会话".to_string()
                };
                let weight = (0.86 + 0.08 * cos_sim).min(0.96);
                candidates.push((i, j, EdgeKind::SameSession, weight, label));
            } else if !shared_tags.is_empty() {
                let specific_tags: Vec<&String> = shared_tags
                    .iter()
                    .filter(|t| !is_tag_generic(&t.to_lowercase()))
                    .collect();

                // Don't let generic shared words (windows, 搜索, 构建, etc.) alone create strong links
                if specific_tags.is_empty() {
                    if !same_proj && cos_sim < 0.16 {
                        continue;
                    }
                    if cos_sim < 0.10 {
                        continue;
                    }
                    let tag_preview = shared_tags.first().cloned().unwrap_or_default();
                    let weight =
                        (0.26 + 0.35 * cos_sim + if same_proj { 0.05 } else { 0.0 }).min(0.40);
                    candidates.push((
                        i,
                        j,
                        EdgeKind::SharedTag,
                        weight,
                        format!("同属 {}", tag_preview),
                    ));
                } else {
                    let tag_preview = specific_tags
                        .iter()
                        .take(2)
                        .map(|s| s.as_str())
                        .collect::<Vec<_>>()
                        .join(" / ");
                    let same_proj_bonus = if same_proj { 0.08 } else { 0.0 };
                    let weight = (0.56
                        + (specific_tags.len().min(3) as f64) * 0.09
                        + 0.16 * cos_sim
                        + same_proj_bonus)
                        .min(0.88);
                    candidates.push((
                        i,
                        j,
                        EdgeKind::SharedTag,
                        weight,
                        format!("都提到 {}", tag_preview),
                    ));
                }
            } else if cos_sim >= SIMILARITY_THRESHOLD {
                let label = match top_term {
                    Some(t) if !is_generic_term(&t) => format!("词法相近 · {}", t),
                    _ => "词法相近".to_string(),
                };
                let weight = (0.36 + cos_sim * 0.56).min(0.82);
                candidates.push((i, j, EdgeKind::Similarity, weight, label));
            }
        }
    }

    // Sort candidates by weight desc and enforce MAX_EDGES_PER_NODE cap
    candidates.sort_by(|a, b| b.3.partial_cmp(&a.3).unwrap_or(std::cmp::Ordering::Equal));

    let mut deg = vec![0usize; n];
    let mut edges = Vec::new();

    let mut pairs = HashMap::new();
    for (i, j, kind, weight, label) in candidates {
        // Always keep Supersedes edges; cap others at MAX_EDGES_PER_NODE
        if kind != EdgeKind::Supersedes
            && (deg[i] >= MAX_EDGES_PER_NODE || deg[j] >= MAX_EDGES_PER_NODE)
        {
            continue;
        }
        deg[i] += 1;
        deg[j] += 1;
        pairs.insert((i, j), edges.len());
        let src = filtered[i].id.clone();
        let dst = filtered[j].id.clone();
        let edge_id = format!("e_{}_{}", i, j);
        edges.push(GraphEdge {
            source_updated_at: filtered[i].updated_at,
            target_updated_at: filtered[j].updated_at,
            semantic: None,
            id: edge_id,
            source: src,
            target: dst,
            kind,
            weight: (weight * 1000.0).round() / 1000.0,
            label,
        });
    }

    // Keep existing edge types and their budget. Attach a second reason rather
    // than drawing parallel edges. Mutual top-K caps both endpoints.
    for (i, list) in nearest.iter().enumerate() {
        for &(j, _) in list {
            if i >= j || !nearest[j].iter().any(|&(k, _)| k == i) {
                continue;
            }
            let Some(hit) = vectors
                .compare(filtered[i], filtered[j])
                .or_else(|| concepts[i].compare(&concepts[j]))
            else {
                continue;
            };
            let label = format!("语义推断 · {}", hit.concept);
            let weight = 0.8 * hit.similarity;
            if let Some(&idx) = pairs.get(&(i, j)) {
                let edge = &mut edges[idx];
                edge.label.push_str(&format!(" / {label}"));
                edge.semantic = Some(hit);
                edge.weight = edge.weight.max(weight);
            } else {
                deg[i] += 1;
                deg[j] += 1;
                edges.push(GraphEdge {
                    id: format!("s_{}_{}", filtered[i].id, filtered[j].id),
                    source: filtered[i].id.clone(),
                    target: filtered[j].id.clone(),
                    kind: EdgeKind::Semantic,
                    weight,
                    label,
                    source_updated_at: filtered[i].updated_at,
                    target_updated_at: filtered[j].updated_at,
                    semantic: Some(hit),
                });
            }
        }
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
            supersedes: m
                .supersedes
                .clone()
                .filter(|id| id_set.contains(id.as_str())),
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
        adjacency: Default::default(),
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
            let term_rank = if is_generic_term(term) {
                prod * 0.35
            } else {
                prod
            };
            if term_rank > best_contrib
                || (term_rank == best_contrib && Some(term.as_str()) < best_term)
            {
                best_contrib = term_rank;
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

/// Expands a natural-language query or a clicked focus node into a focused, tree-like chain
/// (capped at ~3 primary seeds and ~11 total nodes, with one best parent edge per non-seed node).
pub fn expand_graph_query(
    graph: &GraphData,
    search: &SearchIndex,
    query: &str,
    focus_id: Option<&str>,
    project: Option<&str>,
    max_hops: u8,
) -> GraphQueryResult {
    expand_indexed_query(graph, search, query, focus_id, project, max_hops, None)
}

pub fn expand_indexed_query(
    graph: &GraphData,
    search: &SearchIndex,
    query: &str,
    focus_id: Option<&str>,
    project: Option<&str>,
    max_hops: u8,
    vector: Option<&crate::vectors::Query>,
) -> GraphQueryResult {
    let adj = graph.adjacency.get_or_init(|| {
        let mut map: HashMap<String, Vec<usize>> =
            graph.nodes.iter().map(|n| (n.id.clone(), vec![])).collect();
        for (index, e) in graph.edges.iter().enumerate() {
            map.get_mut(&e.source).unwrap().push(index);
            map.get_mut(&e.target).unwrap().push(index);
        }
        map
    });

    let mut seed_scores: Vec<(String, f64)> = Vec::new();
    if let Some(fid) = focus_id.map(str::trim).filter(|s| !s.is_empty()) {
        if adj.contains_key(fid) {
            seed_scores.push((fid.to_string(), 10.0));
        }
    } else if !query.trim().is_empty() {
        let hits = search.rank_memories(query, None, project, true, usize::MAX, true, vector);
        let hits: Vec<_> = hits
            .into_iter()
            .filter(|h| adj.contains_key(h.memory.id.as_str()))
            .take(8)
            .collect();
        let top_score = hits.first().map(|h| h.score).unwrap_or(1.0).max(0.01);
        for hit in hits {
            if seed_scores.is_empty() || hit.score >= top_score * SEED_SCORE_RATIO {
                seed_scores.push((hit.memory.id, hit.score));
            }
            if seed_scores.len() >= MAX_SEEDS {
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

    let mut visited_hop: HashMap<String, (u8, f64)> = HashMap::new();
    let mut queue: VecDeque<(String, u8, f64)> = VecDeque::new();
    let seeds: Vec<String> = seed_scores.iter().map(|(id, _)| id.clone()).collect();
    let seed_set: HashSet<String> = seeds.iter().cloned().collect();

    for (id, score) in seed_scores {
        visited_hop.insert(id.clone(), (0, score));
        queue.push_back((id, 0, score));
    }

    let mut active_edges: Vec<QueryActiveEdge> = Vec::new();
    let mut seen_edges: HashSet<String> = HashSet::new();

    // Optional: connect directly related seeds (at most one edge per seed pair) if strong
    if seeds.len() > 1 {
        for sid in &seeds {
            if let Some(edges) = adj.get(sid.as_str()) {
                for &i in edges {
                    let edge = &graph.edges[i];
                    let other = if edge.source == *sid {
                        &edge.target
                    } else {
                        &edge.source
                    };
                    if seed_set.contains(other)
                        && edge.weight >= 0.56
                        && seen_edges.insert(edge.id.clone())
                    {
                        active_edges.push(QueryActiveEdge {
                            id: edge.id.clone(),
                            from: sid.clone(),
                            to: other.clone(),
                            hop: 1,
                            label: edge.label.clone(),
                            kind: edge.kind,
                            weight: edge.weight,
                        });
                    }
                }
            }
        }
    }

    // Tree-like BFS: each non-seed node gets at most ONE best parent edge; total capped at MAX_CHAIN_NODES
    while let Some((curr, hop, curr_score)) = queue.pop_front() {
        if hop >= max_hops || visited_hop.len() >= MAX_CHAIN_NODES {
            continue;
        }
        let min_weight = if hop == 0 {
            MIN_EDGE_WEIGHT_HOP1
        } else {
            MIN_EDGE_WEIGHT_HOP2
        };

        let mut neighbors: Vec<&GraphEdge> = adj
            .get(curr.as_str())
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|i| &graph.edges[i])
            .filter(|e| e.kind == EdgeKind::Supersedes || e.weight >= min_weight)
            .collect();

        neighbors.sort_by(|a, b| {
            b.weight
                .partial_cmp(&a.weight)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        let fan_limit = if hop == 0 {
            if seeds.len() == 1 {
                4
            } else {
                3
            }
        } else {
            2
        };
        let mut taken = 0usize;

        for edge in neighbors {
            if visited_hop.len() >= MAX_CHAIN_NODES {
                break;
            }
            let next_id = if edge.source == curr {
                &edge.target
            } else {
                &edge.source
            };
            // Strictly tree-like: skip any already-visited node so every non-seed has 1 parent edge
            if visited_hop.contains_key(next_id) {
                continue;
            }

            let next_hop = hop + 1;
            let next_score = curr_score * edge.weight * 0.68;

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

            visited_hop.insert(next_id.clone(), (next_hop, next_score));
            queue.push_back((next_id.clone(), next_hop, next_score));
            taken += 1;
            if taken >= fan_limit {
                break;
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
        a.hop.cmp(&b.hop).then_with(|| {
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
    use crate::demo::demo_dataset;
    use crate::model::now_ms;

    fn mk(
        id: &str,
        kind: MemoryKind,
        title: &str,
        content: &str,
        project: &str,
        tags: &[&str],
        sid: Option<&str>,
    ) -> Memory {
        Memory {
            id: id.to_string(),
            kind,
            title: title.to_string(),
            content: content.to_string(),
            project: project.to_string(),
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

    #[test]
    fn demo_query_stays_focused_and_tree_like() {
        let ds = demo_dataset();
        let mems = &ds.memories;
        let graph = build_graph(mems, None, true, true);
        let idx = SearchIndex::rebuild(ds.memories.clone(), ds.sessions.clone());
        let res = expand_graph_query(&graph, &idx, "构建卡住怎么解决", None, None, 2);

        assert!(!res.seeds.is_empty() && res.seeds.len() <= MAX_SEEDS);
        assert!(res.nodes.len() <= MAX_CHAIN_NODES);

        let title_map: HashMap<&str, &str> = mems
            .iter()
            .map(|m| (m.id.as_str(), m.title.as_str()))
            .collect();
        let seed_titles: Vec<&str> = res
            .seeds
            .iter()
            .filter_map(|id| title_map.get(id.as_str()).copied())
            .collect();
        assert!(
            seed_titles.iter().any(|t| t.contains("Cargo 构建卡住")),
            "expected Cargo build hang as primary seed, got: {:?}",
            seed_titles
        );
        assert!(
            !seed_titles.iter().any(|t| t.contains("停用词")),
            "unrelated stopword memory should not be a primary seed: {:?}",
            seed_titles
        );

        // Tree-like: each non-seed node has at most 1 incoming edge
        let seed_set: HashSet<&str> = res.seeds.iter().map(|s| s.as_str()).collect();
        let mut in_deg: HashMap<&str, usize> = HashMap::new();
        for e in &res.edges {
            if !seed_set.contains(e.to.as_str()) {
                *in_deg.entry(e.to.as_str()).or_insert(0) += 1;
            }
        }
        assert!(
            in_deg.values().all(|&d| d <= 1),
            "expected tree-like chain with at most 1 parent edge per non-seed node"
        );
    }
    #[test]
    fn scoped_pruning_agrees_with_exhaustive_degree_and_mutual_ties() {
        let note = |id: &str| mk(id, MemoryKind::Decision, id, "", "X", &[], None);
        let mut notes = vec![note("alpha"), note("beta")];
        for m in &mut notes {
            m.tags.push("specificlink".into());
        }
        for i in 0..20 {
            let mut n = note(&format!("unique{i}"));
            if i < 6 {
                n.supersedes = Some("beta".into());
            }
            if i > 10 {
                n.tags.push("windows".into());
            }
            notes.push(n);
        }
        let plain = crate::vectors::Snapshot::default();
        let tied = crate::vectors::Snapshot::tied(&notes);
        let check = |notes: &[Memory], v: &crate::vectors::Snapshot| {
            let edges = |exhaustive| {
                let mut out = build_candidates(notes, Some("X"), true, false, v, exhaustive)
                    .edges
                    .into_iter()
                    .map(|e| {
                        (
                            e.source,
                            e.target,
                            format!("{:?}", e.kind),
                            (1000. * e.weight).round() as u64,
                            e.semantic.is_some(),
                        )
                    })
                    .collect::<Vec<_>>();
                out.sort();
                out
            };
            let all = edges(true);
            assert_eq!(edges(false), all);
            all
        };
        let edges = check(&notes, &plain);
        assert!(!edges.iter().any(|e| e.0 == "alpha" && e.1 == "beta"));
        assert_eq!(edges.iter().filter(|e| e.2 == "Supersedes").count(), 6);
        assert!(check(&notes, &tied).iter().any(|e| e.4));
        notes[2].project = "Y".into();
        notes[0].updated_at += 1;
        assert!(check(&notes, &plain)
            .iter()
            .any(|e| e.0 == "alpha" && e.1 == "beta"));
        check(&notes, &tied);
        notes.remove(4);
        check(&notes, &tied);
    }

    #[test]
    fn membership_precedes_seed_limit_and_generation_change_rebuilds() {
        let mut notes = (0..12)
            .map(|i| {
                mk(
                    &format!("hidden{i}"),
                    MemoryKind::Decision,
                    "queryterm",
                    "",
                    "X",
                    &[],
                    None,
                )
            })
            .collect::<Vec<_>>();
        let mut m = mk(
            "visible",
            MemoryKind::Decision,
            "other",
            "queryterm",
            "X",
            &[],
            None,
        );
        notes.push(m.clone());
        let idx = SearchIndex::rebuild(notes, vec![]);
        let dir = tempfile::tempdir().unwrap();
        let db = crate::store::Store::open(&dir.path().join("test")).unwrap();
        db.put_memory(&m).unwrap();
        let v = Arc::new(crate::vectors::Snapshot::default());
        let read = |snap| db.graphs.get(&db, Some("X"), true, false, snap).unwrap();
        let g = read(v.clone());
        assert_eq!(
            expand_indexed_query(&g, &idx, "queryterm", None, None, 1, None).seeds,
            ["visible"]
        );
        assert!(Arc::ptr_eq(&g, &read(v.clone())));
        m.project = "Y".into();
        db.put_memory(&m).unwrap();
        let next = read(v.clone());
        assert!(next.nodes.is_empty());
        assert!(!Arc::ptr_eq(&next, &read(Arc::new(Default::default()))));
    }
}
