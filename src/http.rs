use crate::extractor::AppState;
use crate::model::{
    new_id, now_ms, IngestEvent, LiveEvent, Memory, MemoryKind, MemoryStatus, Message, PendingJob,
    Session,
};
use crate::redact::redact;
use axum::extract::{Path, Query, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use std::convert::Infallible;
use std::path::Path as StdPath;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;

#[derive(Embed)]
#[folder = "web/dist"]
struct WebAssets;

pub fn build_router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/ingest", post(ingest))
        .route("/memories", get(list_memories).post(create_memory_api))
        .route("/memories/{id}", get(get_memory))
        .route("/sessions", get(list_sessions))
        .route("/sessions/{id}", get(get_session))
        .route("/projects", get(list_projects))
        .route("/events", get(sse_events));

    Router::new()
        .nest("/api", api)
        .fallback(static_handler)
        .layer(middleware::from_fn(localhost_guard))
        .with_state(state)
}

async fn localhost_guard(req: Request, next: Next) -> Response {
    if let Some(host) = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()) {
        let host_only = if host.starts_with('[') {
            host.split(']').next().unwrap_or(host).trim_start_matches('[')
        } else {
            host.split(':').next().unwrap_or(host)
        };
        if !matches!(host_only, "127.0.0.1" | "localhost" | "::1") {
            return (StatusCode::FORBIDDEN, "Forbidden host").into_response();
        }
    }

    if let Some(origin) = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        let allowed = origin.starts_with("http://127.0.0.1")
            || origin.starts_with("http://localhost")
            || origin.starts_with("http://[::1]");
        if !allowed {
            return (StatusCode::FORBIDDEN, "Forbidden origin").into_response();
        }
    }

    if let Some(site) = req
        .headers()
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
    {
        if site.eq_ignore_ascii_case("cross-site") {
            return (StatusCode::FORBIDDEN, "Cross-site request blocked").into_response();
        }
    }

    next.run(req).await
}

async fn health(State(state): State<AppState>) -> impl IntoResponse {
    let counts = state.store.counts().unwrap_or_default();
    Json(serde_json::json!({
        "status": "ok",
        "name": "linklink",
        "version": env!("CARGO_PKG_VERSION"),
        "port": state.config.port,
        "search_mode": "bm25_jieba",
        "llm": {
            "base_url": state.config.llm.base_url,
            "model": state.config.llm.model,
            "api_key_masked": state.config.masked_api_key(),
            "max_tokens": state.config.llm.max_tokens,
        },
        "counts": counts,
    }))
}

fn infer_project(project: &str, cwd: &str) -> String {
    let p = project.trim();
    if !p.is_empty() {
        return p.to_string();
    }
    let c = cwd.trim();
    if c.is_empty() {
        return String::new();
    }
    StdPath::new(c)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}

fn ensure_session(
    state: &AppState,
    session_id: &str,
    project: &str,
    cwd: &str,
    title: &str,
) -> Result<Session, String> {
    let now = now_ms();
    let mut session = match state.store.get_session(session_id)? {
        Some(s) => s,
        None => Session {
            id: session_id.to_string(),
            project: infer_project(project, cwd),
            cwd: cwd.to_string(),
            title: title.to_string(),
            summary: String::new(),
            status: "active".to_string(),
            started_at: now,
            updated_at: now,
            ended_at: None,
            message_count: 0,
        },
    };
    if session.project.is_empty() {
        session.project = infer_project(project, cwd);
    }
    if session.cwd.is_empty() && !cwd.is_empty() {
        session.cwd = cwd.to_string();
    }
    if !title.trim().is_empty() {
        session.title = title.trim().to_string();
    }
    session.updated_at = now;
    state.store.upsert_session(&session)?;
    state.search.write().unwrap().upsert_session(session.clone());
    Ok(session)
}

async fn ingest(
    State(state): State<AppState>,
    Json(event): Json<IngestEvent>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let now = now_ms();
    match event {
        IngestEvent::SessionStart {
            session_id,
            project,
            cwd,
            title,
        } => {
            let s = ensure_session(&state, &session_id, &project, &cwd, &title)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            let _ = state.events.send(LiveEvent::SessionUpdated { id: s.id });
        }
        IngestEvent::SessionRename { session_id, title } => {
            if let Some(mut s) = state
                .store
                .get_session(&session_id)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
            {
                s.title = title.trim().to_string();
                s.updated_at = now;
                state
                    .store
                    .upsert_session(&s)
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
                state.search.write().unwrap().upsert_session(s.clone());
                let _ = state.events.send(LiveEvent::SessionUpdated { id: s.id });
            }
        }
        IngestEvent::UserPrompt {
            session_id,
            content,
            message_id,
            project,
            cwd,
        } => {
            let cleaned = redact(content.trim());
            if cleaned.is_empty() {
                return Ok(Json(serde_json::json!({ "ok": true, "ignored": true })));
            }
            let mut s = ensure_session(&state, &session_id, &project, &cwd, "")
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            if s.title.is_empty() {
                s.title = cleaned.chars().take(40).collect();
            }
            let inserted = state
                .store
                .append_message(&Message {
                    id: new_id("msg"),
                    session_id: session_id.clone(),
                    role: "user".into(),
                    content: cleaned,
                    external_id: message_id,
                    created_at: now,
                })
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            if inserted {
                s.message_count += 1;
                s.updated_at = now;
                state
                    .store
                    .upsert_session(&s)
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
                state.search.write().unwrap().upsert_session(s.clone());
                let _ = state.events.send(LiveEvent::SessionUpdated { id: s.id });
            }
        }
        IngestEvent::AssistantText {
            session_id,
            content,
            message_id,
            project,
            cwd,
        } => {
            let cleaned = redact(content.trim());
            if cleaned.is_empty() {
                return Ok(Json(serde_json::json!({ "ok": true, "ignored": true })));
            }
            let mut s = ensure_session(&state, &session_id, &project, &cwd, "")
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            let inserted = state
                .store
                .append_message(&Message {
                    id: new_id("msg"),
                    session_id: session_id.clone(),
                    role: "assistant".into(),
                    content: cleaned,
                    external_id: message_id,
                    created_at: now,
                })
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            if inserted {
                s.message_count += 1;
                s.updated_at = now;
                state
                    .store
                    .upsert_session(&s)
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
                state.search.write().unwrap().upsert_session(s.clone());
                let _ = state.events.send(LiveEvent::SessionUpdated { id: s.id });
            }
        }
        IngestEvent::TurnCompleted { session_id } => {
            let delay_ms = (state.config.extract_debounce_secs as i64) * 1000;
            let job = PendingJob {
                session_id: session_id.clone(),
                scheduled_at: now,
                attempts: 0,
                next_run_at: now + delay_ms,
                last_error: None,
                created_at: now,
            };
            state
                .store
                .upsert_pending_job(&job)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            state.worker_notify.notify_one();
            let pending = state
                .store
                .list_all_pending_jobs()
                .map(|v| v.len())
                .unwrap_or(0);
            let _ = state
                .events
                .send(LiveEvent::StatusUpdated { pending_jobs: pending });
        }
        IngestEvent::SessionEnd { session_id } => {
            if let Some(mut s) = state
                .store
                .get_session(&session_id)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
            {
                s.status = "ended".into();
                s.ended_at = Some(now);
                s.updated_at = now;
                state
                    .store
                    .upsert_session(&s)
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
                state.search.write().unwrap().upsert_session(s.clone());
                let _ = state.events.send(LiveEvent::SessionUpdated { id: s.id });
            }
            let job = PendingJob {
                session_id,
                scheduled_at: now,
                attempts: 0,
                next_run_at: now + 500,
                last_error: None,
                created_at: now,
            };
            state
                .store
                .upsert_pending_job(&job)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            state.worker_notify.notify_one();
        }
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Debug, Deserialize)]
struct MemoryQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    project: Option<String>,
    #[serde(default)]
    include_superseded: bool,
    #[serde(default)]
    limit: Option<usize>,
}

async fn list_memories(
    State(state): State<AppState>,
    Query(q): Query<MemoryQuery>,
) -> impl IntoResponse {
    let kind = q.kind.as_deref().and_then(MemoryKind::parse);
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let hits = {
        let idx = state.search.read().unwrap();
        idx.search_memories(&q.q, kind, q.project.as_deref(), q.include_superseded, limit)
    };
    Json(serde_json::json!({ "items": hits }))
}

#[derive(Debug, Deserialize)]
struct CreateMemoryReq {
    kind: String,
    title: String,
    content: String,
    #[serde(default)]
    project: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    source_session_id: Option<String>,
}

async fn create_memory_api(
    State(state): State<AppState>,
    Json(req): Json<CreateMemoryReq>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let title = redact(req.title.trim());
    let content = redact(req.content.trim());
    if title.is_empty() || content.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "title 和 content 不能为空".into()));
    }
    let kind = MemoryKind::parse(&req.kind).unwrap_or(MemoryKind::Decision);
    let now = now_ms();
    let mem = Memory {
        id: new_id("mem"),
        kind,
        title,
        content,
        project: req.project.trim().to_string(),
        tags: req
            .tags
            .into_iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .take(8)
            .collect(),
        status: MemoryStatus::Active,
        superseded_by: None,
        supersedes: None,
        source_session_id: req.source_session_id,
        created_at: now,
        updated_at: now,
        history: vec![],
    };
    state
        .store
        .put_memory(&mem)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    state.search.write().unwrap().upsert_memory(mem.clone());
    let _ = state
        .events
        .send(LiveEvent::MemoryUpdated { id: mem.id.clone() });
    Ok((StatusCode::CREATED, Json(mem)))
}

async fn get_memory(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let Some(memory) = state
        .store
        .get_memory(&id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    else {
        return Err((StatusCode::NOT_FOUND, "记忆不存在".into()));
    };

    let (source_session, source_messages) = if let Some(sid) = &memory.source_session_id {
        let sess = state.store.get_session(sid).ok().flatten();
        let msgs = state.store.list_session_messages(sid).unwrap_or_default();
        (sess, msgs)
    } else {
        (None, vec![])
    };

    let superseded_by_memory = memory
        .superseded_by
        .as_deref()
        .and_then(|mid| state.store.get_memory(mid).ok().flatten());
    let supersedes_memory = memory
        .supersedes
        .as_deref()
        .and_then(|mid| state.store.get_memory(mid).ok().flatten());

    Ok(Json(serde_json::json!({
        "memory": memory,
        "source_session": source_session,
        "source_messages": source_messages,
        "superseded_by_memory": superseded_by_memory,
        "supersedes_memory": supersedes_memory,
    })))
}

#[derive(Debug, Deserialize)]
struct SessionQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    project: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

async fn list_sessions(
    State(state): State<AppState>,
    Query(q): Query<SessionQuery>,
) -> impl IntoResponse {
    let limit = q.limit.unwrap_or(50).clamp(1, 200);
    let hits = {
        let idx = state.search.read().unwrap();
        idx.search_sessions(&q.q, q.project.as_deref(), limit)
    };
    Json(serde_json::json!({ "items": hits }))
}

async fn get_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let Some(session) = state
        .store
        .get_session(&id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    else {
        return Err((StatusCode::NOT_FOUND, "会话不存在".into()));
    };
    let messages = state
        .store
        .list_session_messages(&id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let memories = state
        .store
        .list_memories_by_session(&id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(serde_json::json!({
        "session": session,
        "messages": messages,
        "memories": memories,
    })))
}

#[derive(Serialize)]
struct ProjectItem {
    name: String,
    count: usize,
}

async fn list_projects(State(state): State<AppState>) -> impl IntoResponse {
    let projects: Vec<ProjectItem> = state
        .search
        .read()
        .unwrap()
        .projects()
        .into_iter()
        .map(|(name, count)| ProjectItem { name, count })
        .collect();
    Json(serde_json::json!({ "projects": projects }))
}

async fn sse_events(
    State(state): State<AppState>,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    let rx = state.events.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|item| match item {
        Ok(ev) => {
            let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".into());
            Some(Ok(Event::default().data(data)))
        }
        Err(_) => None,
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

async fn static_handler(uri: axum::http::Uri) -> impl IntoResponse {
    let path = uri.path().trim_start_matches('/');
    let candidate = if path.is_empty() { "index.html" } else { path };

    if let Some(asset) = WebAssets::get(candidate) {
        return asset_response(candidate, asset.data.into_owned());
    }
    if let Some(index) = WebAssets::get("index.html") {
        return asset_response("index.html", index.data.into_owned());
    }
    (StatusCode::NOT_FOUND, "UI assets not embedded").into_response()
}

fn asset_response(path: &str, bytes: Vec<u8>) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let mut resp = Response::new(axum::body::Body::from(bytes));
    if let Ok(val) = HeaderValue::from_str(mime.as_ref()) {
        resp.headers_mut().insert(header::CONTENT_TYPE, val);
    }
    resp
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::extractor::process_job;
    use crate::llm::LlmClient;
    use crate::search::SearchIndex;
    use crate::store::Store;
    use axum::body::Body;
    use axum::http::Request;
    use std::sync::{Arc, RwLock};
    use tokio::sync::{broadcast, Notify};
    use tower::ServiceExt;

    fn test_state(llm_base_url: String) -> (AppState, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let mut cfg = Config::default();
        cfg.llm.base_url = llm_base_url;
        cfg.llm.model = "mock-model".into();
        cfg.llm.api_key = "not-needed".into();
        cfg.extract_debounce_secs = 0;
        let store = Arc::new(Store::open(&dir.path().join("data.redb")).unwrap());
        let search = Arc::new(RwLock::new(SearchIndex::new()));
        let (events, _) = broadcast::channel(32);
        let state = AppState {
            config: cfg,
            store,
            search,
            events,
            worker_notify: Arc::new(Notify::new()),
        };
        (state, dir)
    }

    #[tokio::test]
    async fn blocks_cross_site_requests() {
        let (state, _dir) = test_state("http://127.0.0.1:1".into());
        let app = build_router(state);

        let bad_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header("host", "127.0.0.1:3320")
                    .header("origin", "https://evil.example")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_origin.status(), StatusCode::FORBIDDEN);

        let bad_host = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header("host", "evil.example:3320")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_host.status(), StatusCode::FORBIDDEN);

        let ok = app
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header("host", "127.0.0.1:3320")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn end_to_end_ingest_extract_supersede_and_search() {
        // Start local mock SSE LLM server
        let response_body = Arc::new(RwLock::new(String::new()));
        let body_ref = response_body.clone();
        let mock_app = Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let body = body_ref.read().unwrap().clone();
                async move {
                    (
                        [(header::CONTENT_TYPE, "text/event-stream")],
                        body,
                    )
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, mock_app).await.unwrap();
        });

        let (state, _dir) = test_state(format!("http://{}/v1", addr));
        let app = build_router(state.clone());

        // Ingest session + user + assistant + turn_completed
        for payload in [
            serde_json::json!({
                "event": "session_start",
                "session_id": "s1",
                "project": "linklink",
                "cwd": "/repo/linklink",
                "title": "存储选型讨论"
            }),
            serde_json::json!({
                "event": "user_prompt",
                "session_id": "s1",
                "content": "我们决定用 SQLite 存记忆，密码 password=secret12345"
            }),
            serde_json::json!({
                "event": "assistant_text",
                "session_id": "s1",
                "content": "好的，先记录存储方案。"
            }),
            serde_json::json!({
                "event": "turn_completed",
                "session_id": "s1"
            }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/ingest")
                        .header("host", "127.0.0.1:3320")
                        .header("content-type", "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
        }

        // Verify redaction in stored transcript
        let msgs = state.store.list_session_messages("s1").unwrap();
        assert_eq!(msgs.len(), 2);
        assert!(!msgs[0].content.contains("secret12345"));

        // Mock LLM turn 1: add decision
        let json1 = serde_json::json!({
            "session_summary": "讨论存储选型，暂定 SQLite",
            "operations": [{
                "action": "add",
                "kind": "decision",
                "title": "存储暂定 SQLite",
                "content": "首版先用 SQLite 存储记忆",
                "tags": ["storage", "sqlite"]
            }]
        })
        .to_string();
        *response_body.write().unwrap() = format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            serde_json::json!({"choices":[{"delta":{"reasoning_content":"思考中..."}}]}),
            serde_json::json!({"choices":[{"delta":{"content": json1}}]})
        );

        let llm = LlmClient::new(state.config.llm.clone());
        let jobs = state.store.list_all_pending_jobs().unwrap();
        assert_eq!(jobs.len(), 1);
        process_job(&state, &llm, &jobs[0]).await.unwrap();
        state.store.delete_pending_job("s1").unwrap();

        let hits1 = state.search.read().unwrap().search_memories("存储", None, Some("linklink"), false, 10);
        assert_eq!(hits1.len(), 1);
        let old_id = hits1[0].memory.id.clone();

        // Turn 2: supersede old decision with redb
        let json2 = serde_json::json!({
            "session_summary": "改用纯 Rust 的 redb 替代 SQLite",
            "operations": [{
                "action": "supersede",
                "target_id": old_id,
                "kind": "decision",
                "title": "存储改用纯 Rust redb",
                "content": "为保持单文件零 C 依赖，存储改用 redb 替代 SQLite",
                "tags": ["storage", "redb"]
            }]
        })
        .to_string();
        *response_body.write().unwrap() = format!(
            "data: {}\n\ndata: [DONE]\n\n",
            serde_json::json!({"choices":[{"delta":{"content": json2}}]})
        );

        process_job(&state, &llm, &jobs[0]).await.unwrap();

        // Active search should only return the new redb decision, not the superseded SQLite one
        let hits2 = state.search.read().unwrap().search_memories("存储", None, Some("linklink"), false, 10);
        assert_eq!(hits2.len(), 1);
        assert!(hits2[0].memory.title.contains("redb"));
        assert_eq!(hits2[0].memory.supersedes.as_deref(), Some(old_id.as_str()));

        // Old memory is preserved in redb as superseded
        let old_mem = state.store.get_memory(&old_id).unwrap().unwrap();
        assert_eq!(old_mem.status, MemoryStatus::Superseded);
        assert_eq!(old_mem.superseded_by.as_deref(), Some(hits2[0].memory.id.as_str()));
    }
}
