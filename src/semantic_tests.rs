use crate::graph::{build_graph, EdgeKind};
use crate::model::{Memory, MemoryKind, MemoryStatus};
use crate::search::SearchIndex;
use crate::semantic::{Concepts, TOP_K};
use crate::store::Store;
use std::time::Instant;

fn memory(id: &str, title: &str, project: &str) -> Memory {
    Memory {
        id: id.into(),
        title: title.into(),
        kind: MemoryKind::Pitfall,
        content: String::new(),
        project: project.into(),
        tags: vec![],
        history: vec![],
        status: MemoryStatus::Active,
        source_session_id: None,
        superseded_by: None,
        supersedes: None,
        created_at: 1,
        updated_at: 1,
    }
}

#[test]
fn concept_threshold_and_boundaries() {
    for (a, b) in [
        ("ZOOM", "OOM"),
        ("端口清单", "端口被占用"),
        ("内存泄漏", "内存不足"),
        ("DB 连接超时", "连接被拒"),
        ("OOM / 死锁 / 连接被拒", "内存耗尽"),
        ("", "空指针"),
    ] {
        assert!(
            Concepts::parse(a).compare(&Concepts::parse(b)).is_none(),
            "{a} / {b}"
        );
    }
    let hit = Concepts::parse("排查OOM")
        .compare(&Concepts::parse("内存不足和死锁"))
        .unwrap();
    assert_eq!(hit.evidence, ["OOM", "内存不足"]);
    assert!((hit.similarity - 0.7071).abs() < 0.001);
}

#[test]
fn scoped_edges_and_revisions() {
    let mut a = memory("a", "端口已占用", "alpha");
    let mut b = memory("b", "EADDRINUSE", "beta");
    let graph = |x: &Memory, y: &Memory| build_graph(&[x.clone(), y.clone()], None, true, false);
    let g = graph(&a, &b);
    assert_eq!(g.edges.len(), 1);
    assert_eq!(g.edges[0].kind, EdgeKind::Semantic);
    assert_eq!(g.edges[0].semantic.as_ref().unwrap().status, "inferred");
    assert!(
        build_graph(&[a.clone(), b.clone()], Some("beta"), true, false)
            .edges
            .is_empty()
    );
    a.tags.push("rare".into());
    b.tags = a.tags.clone();
    let both = graph(&a, &b);
    assert_eq!(both.edges.len(), 1);
    assert_eq!(both.edges[0].kind, EdgeKind::SharedTag);
    assert!(both.edges[0].semantic.is_some());
    b.project = a.project.clone();
    b.supersedes = Some("a".into());
    a.status = MemoryStatus::Superseded;
    let e = &graph(&a, &b).edges[0];
    assert_eq!(e.kind, EdgeKind::Supersedes);
    assert_eq!((&*e.source, &*e.target), ("a", "b"));
    assert!(e.semantic.is_none());
}

#[test]
fn restart_merge_and_duplicate_upserts() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("data.redb");
    let a = memory("a", "数据库锁定", "A");
    let mut b = memory("b", "SQLITE_BUSY", "B");
    {
        let store = Store::open(&path).unwrap();
        for m in [&a, &b, &b] {
            store.upsert_memory(m).unwrap();
        }
    }
    let store = Store::open(&path).unwrap();
    let rows = store.list_memories().unwrap();
    assert_eq!(rows.len(), 2);
    let mut idx = SearchIndex::rebuild(rows.clone(), vec![]);
    assert_eq!(
        build_graph(&rows, None, true, false)
            .filter_semantic(true)
            .edges
            .len(),
        1
    );
    assert!(idx.related_memories(&a, 6).is_empty());
    assert_eq!(
        idx.search_memories("数据库锁定", None, Some("B"), false, 3)
            .len(),
        1
    );
    b.title = "更换主题".into();
    b.updated_at += 1;
    store.upsert_memory(&b).unwrap();
    idx.upsert_memory(b);
    assert!(idx
        .search_memories("数据库锁定", None, Some("B"), false, 3)
        .is_empty());
    assert!(
        build_graph(&store.list_memories().unwrap(), None, true, false)
            .edges
            .is_empty()
    );
    // No delete route exists. Simulate deletion in the source table, then reopen like startup.
    drop(store);
    {
        let db = redb::Database::open(&path).unwrap();
        let tx = db.begin_write().unwrap();
        tx.open_table(redb::TableDefinition::<&str, &[u8]>::new("memories"))
            .unwrap()
            .remove("a")
            .unwrap();
        tx.commit().unwrap();
    }
    let remaining = Store::open(&path).unwrap().list_memories().unwrap();
    assert_eq!(remaining.len(), 1);
    assert!(SearchIndex::rebuild(remaining, vec![])
        .search_memories("数据库锁定", None, None, false, 3)
        .is_empty());
}

#[test]
fn mutual_top_k_is_bounded() {
    let rows: Vec<_> = (0..9)
        .map(|i| memory(&format!("m{i}"), "OOM", "p"))
        .collect();
    let g = build_graph(&rows, None, true, false).filter_semantic(true);
    assert!(!g.edges.is_empty());
    assert!(g.nodes.iter().all(|n| n.degree <= TOP_K));
}

#[test]
fn bilingual_recall() {
    let cases = [
        ("端口已被占用", "EADDRINUSE"),
        ("连接被拒", "connection refused"),
        ("内存耗尽", "OOM"),
        ("编译卡死", "build hangs"),
        ("重试间隔翻倍", "exponential backoff"),
        ("域名解析失败", "could not resolve host"),
        ("磁盘空间不足", "ENOSPC"),
        ("登录态失效", "session expired"),
        ("令牌过期", "expired token"),
        ("无法分配更多堆空间", "OOM"),
        ("打包一直没有进展", "build hangs"),
    ];
    // Each query gets a single relevant document. Keep two unsupported paraphrases in the denominator.
    let mut rows: Vec<_> = cases[..9]
        .iter()
        .map(|(_, s)| memory(s, s, "app"))
        .collect();
    rows.extend(
        [
            "端口清单",
            "内存泄漏",
            "登录界面",
            "构建日志",
            "ZOOM",
            "连接池大小",
            "堆栈跟踪",
            "磁盘目录",
        ]
        .map(|s| memory(s, s, "app")),
    );
    let idx = SearchIndex::rebuild(rows, vec![]);
    for semantic in [false, true] {
        let start = Instant::now();
        let mut correct = 0;
        let rounds = 20;
        for _ in 0..rounds {
            for (q, expected) in cases {
                let hits = idx.rank_memories(q, None, None, false, 3, semantic, None);
                if hits.iter().any(|h| h.memory.id == expected) {
                    correct += 1
                }
            }
        }
        println!(
            "semantic={semantic} recall@3={}/{} mean_us={:.1}",
            correct / rounds,
            cases.len(),
            start.elapsed().as_secs_f64() * 1e6 / (rounds * cases.len()) as f64
        );
        if semantic {
            assert!(correct >= rounds * 9);
        }
    }
}

#[test]
fn demo_excludes_incidental_questions_and_keeps_cross_project_topics() {
    let data = crate::demo::demo_dataset();
    let graph = build_graph(&data.memories, None, true, true).filter_semantic(true);
    assert!(graph
        .edges
        .iter()
        .all(|e| e.source != "demo_ll_12" && e.target != "demo_ll_12"));
    assert!(graph
        .edges
        .iter()
        .any(|e| e.semantic.as_ref().unwrap().concept == "静态链接运行库"));
    let index = &data.search;
    let now = Instant::now();
    for _ in 0..10 {
        let g = build_graph(&data.memories, None, true, true);
        std::hint::black_box(crate::graph::expand_graph_query(
            &g,
            index,
            "static runtime",
            None,
            None,
            2,
        ));
    }
    println!(
        "demo nodes={} semantic_edges={} graph+query_mean_ms={:.2}",
        data.memories.len(),
        graph.edges.len(),
        now.elapsed().as_secs_f64() * 100.
    );
}
