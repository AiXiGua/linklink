use super::*;
use crate::{
    graph::{build_indexed_graph, EdgeKind},
    model::MemoryKind,
    search::SearchIndex,
};
use axum::{routing::post, Json, Router};
use std::sync::Mutex;

const IMPORT: &str = "Importer starts only after the index is ready";
const INDEX: &str = "Index builder creates the required index";
const CN: &str = "掉线后补拉权威快照";
const EN: &str = "Reconcile with a fresh snapshot after reconnect";

fn mem(id: &str, title: &str, project: &str) -> Memory {
    Memory {
        id: id.into(),
        kind: MemoryKind::Decision,
        title: title.into(),
        content: "".into(),
        project: project.into(),
        tags: vec!["PRIVATE_TAG".into()],
        source_session_id: Some(format!("private-session-{id}")),
        status: MemoryStatus::Active,
        supersedes: None,
        superseded_by: None,
        updated_at: 123,
        created_at: 123,
        history: vec![],
    }
}
fn runtime(url: &str, model: &str, queries: bool, judge: bool) -> Runtime {
    Runtime::new(Provider::configure(|k| {
        match k {
            "URL" => url,
            "MODEL" => model,
            "API_KEY" => "secret-mock",
            "DIMENSIONS" => "4",
            "QUERIES" if queries => "1",
            "RELATIONS" if judge => "1",
            "RELATION_MODEL" => "test-judge",
            _ => "",
        }
        .to_string()
    }))
}
fn verdict(kind: &str, direction: &str, a: &str, b: &str) -> Value {
    json!({"kind":kind,"direction":direction,"confidence":0.96,"quote_a":a,"quote_b":b})
}

#[test]
fn abstain_on_unsupported_direction_negation_or_bad_schema() {
    let cases = [
        (CN, EN, "depends_on", "a_to_b", false),
        (
            "一处端口冲突",
            "修改端口没有解决问题，已回滚",
            "solves",
            "b_to_a",
            false,
        ),
        (IMPORT, INDEX, "depends_on", "a_to_b", true),
        (IMPORT, INDEX, "depends_on", "b_to_a", false),
        (
            "The controlled experiment confirms the hypothesis",
            "Hypothesis about task ordering",
            "supports",
            "a_to_b",
            true,
        ),
        (
            "The patch fixed the rendering defect",
            "Rendering defect on navigation",
            "solves",
            "a_to_b",
            true,
        ),
        (
            "旧规则七天过期",
            "新规则十四天过期",
            "supersedes",
            "b_to_a",
            false,
        ),
    ];
    for (a, b, kind, direction, expected) in cases {
        let raw = verdict(kind, direction, a, b);
        let x = mem("a", a, "app");
        let y = mem("b", b, "app");
        let result = validate(&raw.to_string(), &x, &y);
        assert_eq!(result.is_some(), expected, "{a}");
        if let Some(r) = result {
            assert_eq!(r.source, "a");
            assert_eq!(r.target, "b");
            assert_eq!(r.kind, kind);
            assert_eq!(r.status, "unverified");
        }
    }
    for (k, v) in [
        ("quote_b", json!("Invented source")),
        ("confidence", json!(0.8)),
        ("unexpected", json!(true)),
        ("quote_a", json!("")),
        ("direction", json!("both")),
    ] {
        let mut raw = verdict("depends_on", "a_to_b", IMPORT, INDEX);
        raw[k] = v;
        assert!(validate(
            &raw.to_string(),
            &mem("a", IMPORT, "a"),
            &mem("b", INDEX, "a")
        )
        .is_none());
    }
}
#[test]
fn explicit_history_is_project_scoped_and_order_independent() {
    let mut old = mem("old", "原保留期为7天", "A");
    old.status = MemoryStatus::Superseded;
    let mut successor = mem("new", "明确将7天替换为14天", "A");
    successor.supersedes = Some(old.id.clone());
    let mut other = mem("other", "保留期改为14天", "B");
    other.supersedes = Some(old.id.clone()); // untrusted legacy cross-project pointer
    let mut rows = [old, successor, other];
    for _ in 0..2 {
        let g = build_indexed_graph(&rows, None, true, false, &Snapshot::default());
        let edges: Vec<_> = g
            .edges
            .iter()
            .filter(|e| e.kind == EdgeKind::Supersedes)
            .collect();
        assert_eq!(edges.len(), 1);
        assert_eq!((&*edges[0].source, &*edges[0].target), ("new", "old"));
        assert!(g
            .nodes
            .iter()
            .find(|m| m.id == "other")
            .unwrap()
            .supersedes
            .is_none());
        rows.reverse();
    }
}
#[test]
fn configuration_and_dimensions_fail_closed() {
    for url in [
        "http://example.org/v1",
        "https://key@example.org/v1",
        "file:///tmp",
        "https://example.com/?token=secret",
        "",
    ] {
        assert!(runtime(url, "mock", true, true).provider.is_none())
    }
    for v in [
        vec![0., 0.],
        vec![1.],
        vec![f32::NAN, 0.],
        vec![f32::INFINITY, 1.],
    ] {
        assert!(normalize(v, 2).is_none())
    }
    assert!((cosine(&normalize(vec![3., 4.], 2).unwrap(), &[1., 0.]) - 0.6).abs() < 1e-6);
}

type Calls = Arc<Mutex<Vec<Value>>>;
async fn mock() -> (String, Calls) {
    let calls: Calls = Default::default();
    let embeddings = calls.clone();
    let chat = calls.clone();
    let app = Router::new()
        .route(
            "/v1/embeddings",
            post(move |Json(data): Json<Value>| async move {
                embeddings.lock().unwrap().push(data.clone());
                let input = data["input"].as_str().unwrap().trim();
                if input == "hold" {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                let vector = match input {
                    CN | EN | "恢复网络后如何重新同步" => vec![4, 0, 0, 0],
                    IMPORT | INDEX | "先准备目录再导入" => vec![0, 3, 0, 0],
                    "TQ-4317" | "TQ-43170" => vec![0, 0, 1, 0],
                    _ => vec![0, 0, 0, 1],
                };
                if data["model"] == "broken" {
                    return Json(json!({"data":[{"embedding":[0,0,0,0]}]}));
                }
                Json(json!({"data":[{"embedding":vector}]}))
            }),
        )
        .route(
            "/v1/chat/completions",
            post(move |Json(data): Json<Value>| async move {
                chat.lock().unwrap().push(data.clone());
                let user: Value =
                    serde_json::from_str(data["messages"][1]["content"].as_str().unwrap()).unwrap();
                let a = user["A"][0].as_str().unwrap();
                let b = user["B"][0].as_str().unwrap();
                let response = verdict("depends_on", "a_to_b", a, b);
                Json(json!({"choices":[{"message":{"content":response.to_string()}}]}))
            }),
        );
    let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = tcp.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(tcp, app).await.unwrap() });
    (format!("http://{addr}/v1"), calls)
}

#[tokio::test]
async fn scoped_mock_recall_cache_judgments_and_rebuild() {
    let (url, calls) = mock().await;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("data.redb");
    let store = Store::open(&path).unwrap();
    let rows = [
        mem("1", CN, "alpha"),
        mem("2", EN, "beta"),
        mem("3", IMPORT, "alpha"),
        mem("4", INDEX, "alpha"),
        mem("5", "Issue TQ-4317", "beta"),
        mem("6", "TQ-43170", "gamma"),
    ];
    for m in &rows {
        store.upsert_memory(m).unwrap()
    }
    let rt = runtime(&url, "ok", true, true);
    let mut w = Worker::load(&store);
    w.step(&store, &rt).await.unwrap();
    w.step(&store, &rt).await.unwrap();
    assert_eq!(calls.lock().unwrap().len(), 7);
    let log = serde_json::to_string(&*calls.lock().unwrap()).unwrap();
    for private in [
        "PRIVATE_TAG",
        "private-session",
        "secret-mock",
        "alpha",
        "beta",
    ] {
        assert!(!log.contains(private))
    }
    let g = build_indexed_graph(&rows, None, true, false, &rt.snapshot()).filter_semantic(true);
    assert_eq!(g.edges.len(), 2);
    let cross = g
        .edges
        .iter()
        .find(|e| e.source == "1")
        .unwrap()
        .semantic
        .as_ref()
        .unwrap();
    assert_eq!(cross.version, "embedding-v1");
    assert!(cross.relation.is_none());
    let r = g
        .edges
        .iter()
        .find(|e| e.source == "3")
        .unwrap()
        .semantic
        .as_ref()
        .unwrap()
        .relation
        .as_ref()
        .unwrap();
    assert_eq!(r.source, "3");
    assert_eq!(r.target, "4");
    assert_eq!(r.kind, "depends_on");
    let idx = SearchIndex::rebuild(rows.to_vec(), vec![]);
    let mut expected = 0;
    let mut baseline = 0;
    let mut recovered = 0;
    let mut elapsed = Duration::ZERO;
    for (text, project, ids) in [
        ("恢复网络后如何重新同步", None, vec!["1", "2"]),
        ("恢复网络后如何重新同步", Some("beta"), vec!["2"]),
        ("先准备目录再导入", None, vec!["3", "4"]),
    ] {
        let lexical = idx.search_memories(text, None, project, false, 3);
        baseline += ids
            .iter()
            .filter(|id| lexical.iter().any(|h| h.memory.id == **id))
            .count();
        expected += ids.len();
        let start = Instant::now();
        let q = rt.query(text).await.unwrap();
        let hits = idx.rank_memories(text, None, project, false, 3, true, Some(&q));
        elapsed += start.elapsed();
        recovered += ids
            .iter()
            .filter(|id| hits.iter().any(|h| h.memory.id == **id))
            .count();
        assert!(ids.iter().all(|id| hits.iter().any(|h| h.memory.id == *id)));
        if project.is_some() {
            assert!(hits.iter().all(|h| h.memory.project == "beta"))
        }
    }
    println!(
        "mock recall@3 baseline={baseline}/{expected} hybrid={recovered}/{expected}, mean_us={}",
        elapsed.as_micros() / 3
    );
    let q = rt.query("TQ-4317").await.unwrap();
    assert_eq!(
        idx.rank_memories("TQ-4317", None, None, false, 1, true, Some(&q))[0]
            .memory
            .id,
        "5"
    );
    let n = calls.lock().unwrap().len();
    drop(store);
    let store = Store::open(&path).unwrap();
    let rt2 = runtime(&url, "ok", false, true);
    let mut w = Worker::load(&store);
    w.step(&store, &rt2).await.unwrap();
    assert!(rt2.query("hidden").await.is_none());
    assert_eq!(calls.lock().unwrap().len(), n);
    assert!(rt2
        .snapshot()
        .compare(&rows[2], &rows[3])
        .unwrap()
        .relation
        .is_some());
    let mut changed = rows[2].clone();
    changed.title = "Other subject".into();
    assert!(rt2.snapshot().compare(&changed, &rows[3]).is_none());
    store.upsert_memory(&changed).unwrap();
    w.step(&store, &rt2).await.unwrap();
    assert_eq!(calls.lock().unwrap().len(), n + 1);
    drop(store);
    {
        let db = redb::Database::open(&path).unwrap();
        let tx = db.begin_write().unwrap();
        tx.open_table(redb::TableDefinition::<&str, &[u8]>::new("memories"))
            .unwrap()
            .remove("4")
            .unwrap();
        tx.commit().unwrap();
    }
    let store = Store::open(&path).unwrap();
    let mut w = Worker::load(&store);
    w.step(&store, &rt2).await.unwrap();
    assert!(!rt2.snapshot().rows.contains_key("4"));
    assert!(w.decisions.is_empty());
    let changed_model = runtime(&url, "second", false, false);
    w.step(&store, &changed_model).await.unwrap();
    assert_eq!(calls.lock().unwrap().len(), n + 6);
    let bad = runtime(&url, "broken", false, false);
    w.step(&store, &bad).await.unwrap();
    assert!(bad.snapshot().rows.is_empty());
    assert_eq!(bad.status()["state"], "degraded");
    let count = calls.lock().unwrap().len();
    w.step(&store, &bad).await.unwrap();
    assert_eq!(calls.lock().unwrap().len(), count);
}
#[tokio::test]
async fn discard_inflight_revision_and_limit_work() {
    let (url, calls) = mock().await;
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("data.redb")).unwrap();
    let rt = runtime(&url, "ok", false, false);
    store.upsert_memory(&mem("same", "hold", "app")).unwrap();
    let mut w = Worker::load(&store);
    tokio::join!(w.step(&store, &rt), async {
        while calls.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(2)).await
        }
        store.upsert_memory(&mem("same", "new", "app")).unwrap();
    });
    assert!(rt.snapshot().rows.is_empty());
    for i in 0..20 {
        store
            .upsert_memory(&mem(&i.to_string(), "new", "app"))
            .unwrap()
    }
    w.step(&store, &rt).await.unwrap();
    assert_eq!(calls.lock().unwrap().len(), BUDGET + 1);
}

#[test]
fn import_clock_does_not_reverse_source_history() {
    use crate::extractor::can_revise;
    let tmp = tempfile::tempdir().unwrap();
    let store = Store::open(&tmp.path().join("test.redb")).unwrap();
    let session = |id: &str, project: &str, event: i64, import: i64| -> crate::model::Session {
        serde_json::from_value(json!({"id":id,"project":project,"started_at":event-1,"ended_at":event,"updated_at":import})).unwrap()
    };
    let early = session("early", "A", 100, 900);
    let late = session("late", "A", 200, 400);
    let other = session("other", "B", 300, 1000);
    for s in [&late, &other, &early] {
        store.upsert_session(s).unwrap()
    }
    let mut old = mem("old", "保留7天", "A");
    old.source_session_id = Some(early.id.clone());
    let mut new = mem("new", "替换为14天", "A");
    new.source_session_id = Some(late.id.clone());
    assert!(can_revise(&store, &late, &old));
    assert!(!can_revise(&store, &early, &new));
    assert!(!can_revise(&store, &other, &old));
}
