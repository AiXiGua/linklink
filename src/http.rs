use crate::demo::demo_dataset;
use crate::extractor::AppState;
use crate::graph::{build_graph, expand_graph_query};
use crate::import::ScanFilter;
use crate::llm::{ChatMessage, LlmClient};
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
use axum::routing::{get, post, put};
use axum::{Json, Router};
use rust_embed::Embed;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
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
        .route("/graph", get(get_graph))
        .route("/graph/query", get(query_graph))
        .route("/settings", get(get_settings))
        .route("/settings/llm", put(update_llm_settings))
        .route("/settings/llm/test", post(test_llm_settings))
        .route("/import/scan", get(import_scan))
        .route("/import/start", post(import_start))
        .route("/import/status", get(import_status))
        .route("/import/cancel", post(import_cancel))
        .route("/import/pick-path", post(import_pick_path))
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
    let cfg = state.config.read().unwrap().clone();
    Json(serde_json::json!({
        "status": "ok",
        "name": "linklink",
        "version": env!("CARGO_PKG_VERSION"),
        "port": cfg.port,
        "search_mode": "bm25_jieba_graph",
        "llm": {
            "base_url": cfg.llm.base_url,
            "model": cfg.llm.model,
            "api_key_masked": cfg.masked_api_key(),
            "max_tokens": cfg.llm.max_tokens,
            "configured": cfg.is_llm_configured(),
        },
        "counts": counts,
    }))
}

async fn get_settings(State(state): State<AppState>) -> impl IntoResponse {
    let cfg = state.config.read().unwrap().clone();
    Json(serde_json::json!({
        "host": cfg.host,
        "port": cfg.port,
        "data_dir": state.data_dir.to_string_lossy(),
        "llm": {
            "base_url": cfg.llm.base_url,
            "model": cfg.llm.model,
            "api_key_masked": cfg.masked_api_key(),
            "api_key_set": !cfg.llm.api_key.trim().is_empty(),
            "max_tokens": cfg.llm.max_tokens,
            "configured": cfg.is_llm_configured(),
        }
    }))
}

#[derive(Deserialize)]
struct UpdateLlmRequest {
    base_url: String,
    model: String,
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    clear_api_key: Option<bool>,
    #[serde(default)]
    max_tokens: Option<u32>,
}

async fn update_llm_settings(
    State(state): State<AppState>,
    Json(req): Json<UpdateLlmRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let base_url = req.base_url.trim().to_string();
    let model = req.model.trim().to_string();
    if base_url.is_empty() || model.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            "base_url 和 model 不能为空".to_string(),
        ));
    }

    let updated_cfg = {
        let mut cfg = state.config.write().unwrap();
        cfg.llm.base_url = base_url;
        cfg.llm.model = model;
        if req.clear_api_key.unwrap_or(false) {
            cfg.llm.api_key.clear();
        } else if let Some(key) = req.api_key {
            let trimmed = key.trim();
            if !trimmed.is_empty() {
                cfg.llm.api_key = trimmed.to_string();
            }
        }
        if let Some(mt) = req.max_tokens {
            cfg.llm.max_tokens = mt.clamp(256, 131072);
        }
        cfg.clone()
    };

    updated_cfg
        .save(&state.data_dir)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    if updated_cfg.is_llm_configured() {
        let now = now_ms();
        if let Ok(jobs) = state.store.list_all_pending_jobs() {
            for job in jobs {
                if job.next_run_at > now + 5000 {
                    let _ = state.store.upsert_pending_job(&PendingJob {
                        next_run_at: now,
                        last_error: None,
                        ..job
                    });
                }
            }
        }
        state.worker_notify.notify_one();
    }

    let _ = state.events.send(LiveEvent::SettingsUpdated);

    Ok(Json(serde_json::json!({
        "ok": true,
        "llm": {
            "base_url": updated_cfg.llm.base_url,
            "model": updated_cfg.llm.model,
            "api_key_masked": updated_cfg.masked_api_key(),
            "api_key_set": !updated_cfg.llm.api_key.trim().is_empty(),
            "max_tokens": updated_cfg.llm.max_tokens,
            "configured": updated_cfg.is_llm_configured(),
        }
    })))
}

#[derive(Deserialize)]
struct TestLlmRequest {
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    api_key: Option<String>,
}

async fn test_llm_settings(
    State(state): State<AppState>,
    Json(req): Json<TestLlmRequest>,
) -> impl IntoResponse {
    let mut llm_cfg = state.config.read().unwrap().llm.clone();
    if let Some(u) = req.base_url.filter(|s| !s.trim().is_empty()) {
        llm_cfg.base_url = u.trim().to_string();
    }
    if let Some(m) = req.model.filter(|s| !s.trim().is_empty()) {
        llm_cfg.model = m.trim().to_string();
    }
    if let Some(k) = req.api_key.filter(|s| !s.trim().is_empty()) {
        llm_cfg.api_key = k.trim().to_string();
    }
    llm_cfg.max_tokens = llm_cfg.max_tokens.min(256).max(64);

    let start = std::time::Instant::now();
    let client = LlmClient::new(llm_cfg);
    let messages = vec![
        ChatMessage {
            role: "system".to_string(),
            content: "Reply with OK only.".to_string(),
        },
        ChatMessage {
            role: "user".to_string(),
            content: "ping".to_string(),
        },
    ];
    match client.chat_stream(messages).await {
        Ok(reply) => Json(serde_json::json!({
            "ok": true,
            "latency_ms": start.elapsed().as_millis() as u64,
            "message": format!("连接成功（响应: {}）", reply.trim().chars().take(40).collect::<String>()),
        })),
        Err(err) => Json(serde_json::json!({
            "ok": false,
            "latency_ms": start.elapsed().as_millis() as u64,
            "message": err,
        })),
    }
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
    source: Option<&str>,
    project: &str,
    cwd: &str,
    title: &str,
) -> Result<Session, String> {
    let now = now_ms();
    let mut session = match state.store.get_session(session_id)? {
        Some(s) => s,
        None => Session {
            id: session_id.to_string(),
            source: source.unwrap_or("opencode").to_string(),
            external_id: Some(session_id.to_string()),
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
            source,
            project,
            cwd,
            title,
        } => {
            let s = ensure_session(&state, &session_id, source.as_deref(), &project, &cwd, &title)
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
            let mut s = ensure_session(&state, &session_id, None, &project, &cwd, "")
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            if s.title.is_empty() {
                s.title = cleaned.chars().take(40).collect();
            }
            let inserted = state
                .store
                .append_message(&Message {
                    id: new_id("msg"),
                    session_id: session_id.clone(),
                    role: "user".to_string(),
                    content: cleaned,
                    external_id: message_id,
                    created_at: now,
                })
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            if inserted {
                s.message_count = state
                    .store
                    .list_session_messages(&session_id)
                    .map(|v| v.len())
                    .unwrap_or(s.message_count + 1);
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
            let mut s = ensure_session(&state, &session_id, None, &project, &cwd, "")
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            let inserted = state
                .store
                .append_message(&Message {
                    id: new_id("msg"),
                    session_id: session_id.clone(),
                    role: "assistant".to_string(),
                    content: cleaned,
                    external_id: message_id,
                    created_at: now,
                })
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            if inserted {
                s.message_count = state
                    .store
                    .list_session_messages(&session_id)
                    .map(|v| v.len())
                    .unwrap_or(s.message_count + 1);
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
            let debounce = state.config.read().unwrap().extract_debounce_secs;
            schedule_extraction(&state, &session_id, debounce)?;
        }
        IngestEvent::SessionEnd { session_id } => {
            if let Some(mut s) = state
                .store
                .get_session(&session_id)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
            {
                s.status = "ended".to_string();
                s.ended_at = Some(now);
                s.updated_at = now;
                state
                    .store
                    .upsert_session(&s)
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
                state.search.write().unwrap().upsert_session(s.clone());
                let _ = state.events.send(LiveEvent::SessionUpdated { id: s.id });
            }
            schedule_extraction(&state, &session_id, 1)?;
        }
    }

    Ok(Json(serde_json::json!({ "ok": true })))
}

fn schedule_extraction(
    state: &AppState,
    session_id: &str,
    delay_secs: u64,
) -> Result<(), (StatusCode, String)> {
    let now = now_ms();
    let job = PendingJob {
        session_id: session_id.to_string(),
        scheduled_at: now,
        attempts: 0,
        next_run_at: now + (delay_secs as i64) * 1000,
        last_error: None,
        created_at: now,
    };
    state
        .store
        .upsert_pending_job(&job)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let pending = state
        .store
        .list_all_pending_jobs()
        .map(|v| v.len())
        .unwrap_or(0);
    let _ = state
        .events
        .send(LiveEvent::StatusUpdated { pending_jobs: pending });
    state.worker_notify.notify_one();
    Ok(())
}

#[derive(Deserialize)]
struct ListMemoriesQuery {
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
    #[serde(default)]
    demo: bool,
}

#[derive(Serialize)]
struct MemoryItemResponse {
    #[serde(flatten)]
    memory: Memory,
    score: f64,
}

async fn list_memories(
    State(state): State<AppState>,
    Query(params): Query<ListMemoriesQuery>,
) -> impl IntoResponse {
    let kind = params.kind.as_deref().and_then(MemoryKind::parse);
    let limit = params.limit.unwrap_or(100).clamp(1, 500);
    let hits = if params.demo {
        demo_dataset().search.search_memories(
            &params.q,
            kind,
            params.project.as_deref(),
            params.include_superseded,
            limit,
        )
    } else {
        let idx = state.search.read().unwrap();
        idx.search_memories(
            &params.q,
            kind,
            params.project.as_deref(),
            params.include_superseded,
            limit,
        )
    };
    let items: Vec<MemoryItemResponse> = hits
        .into_iter()
        .map(|h| MemoryItemResponse {
            memory: h.memory,
            score: h.score,
        })
        .collect();
    Json(serde_json::json!({ "items": items, "demo": params.demo }))
}

#[derive(Deserialize)]
struct CreateMemoryRequest {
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
    Json(req): Json<CreateMemoryRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let Some(kind) = MemoryKind::parse(&req.kind) else {
        return Err((
            StatusCode::BAD_REQUEST,
            "kind 必须是 preference/decision/convention/pitfall/todo".to_string(),
        ));
    };
    let title = redact(req.title.trim());
    let content = redact(req.content.trim());
    if title.is_empty() || content.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "title 和 content 不能为空".to_string()));
    }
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
        .upsert_memory(&mem)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    state.search.write().unwrap().upsert_memory(mem.clone());
    let _ = state
        .events
        .send(LiveEvent::MemoryUpdated { id: mem.id.clone() });
    Ok((StatusCode::CREATED, Json(mem)))
}

#[derive(Deserialize)]
struct DemoFlagQuery {
    #[serde(default)]
    demo: bool,
}

async fn get_memory(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<DemoFlagQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if q.demo || id.starts_with("demo_") {
        let ds = demo_dataset();
        let Some(mem) = ds.memories.iter().find(|m| m.id == id).cloned() else {
            return Err((StatusCode::NOT_FOUND, "未找到该演示记忆".to_string()));
        };
        let related = ds.search.related_memories(&mem, 6);
        let source_session = mem
            .source_session_id
            .as_deref()
            .and_then(|sid| ds.sessions.iter().find(|s| s.id == sid).cloned());
        return Ok(Json(serde_json::json!({
            "memory": mem,
            "related": related,
            "source_session": source_session,
            "source_messages": [],
            "demo": true,
        })));
    }

    let Some(mem) = state
        .store
        .get_memory(&id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    else {
        return Err((StatusCode::NOT_FOUND, "未找到该记忆".to_string()));
    };

    let related = state.search.read().unwrap().related_memories(&mem, 6);
    let source_session = match &mem.source_session_id {
        Some(sid) => state.store.get_session(sid).ok().flatten(),
        None => None,
    };
    let source_messages = match &mem.source_session_id {
        Some(sid) => state.store.list_session_messages(sid).unwrap_or_default(),
        None => vec![],
    };

    Ok(Json(serde_json::json!({
        "memory": mem,
        "related": related,
        "source_session": source_session,
        "source_messages": source_messages,
        "demo": false,
    })))
}

#[derive(Deserialize)]
struct ListSessionsQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    project: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    demo: bool,
}

async fn list_sessions(
    State(state): State<AppState>,
    Query(params): Query<ListSessionsQuery>,
) -> impl IntoResponse {
    let limit = params.limit.unwrap_or(50).clamp(1, 200);
    let hits = if params.demo {
        demo_dataset()
            .search
            .search_sessions(&params.q, params.project.as_deref(), limit)
    } else {
        let idx = state.search.read().unwrap();
        idx.search_sessions(&params.q, params.project.as_deref(), limit)
    };
    let items: Vec<serde_json::Value> = hits
        .into_iter()
        .map(|h| {
            serde_json::json!({
                "session": h.session,
                "score": h.score,
            })
        })
        .collect();
    Json(serde_json::json!({ "items": items, "demo": params.demo }))
}


async fn get_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<DemoFlagQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if q.demo || id.starts_with("demo_") {
        let ds = demo_dataset();
        let Some(session) = ds.sessions.iter().find(|s| s.id == id).cloned() else {
            return Err((StatusCode::NOT_FOUND, "未找到该演示会话".to_string()));
        };
        let memories: Vec<Memory> = ds
            .memories
            .iter()
            .filter(|m| m.source_session_id.as_deref() == Some(id.as_str()))
            .cloned()
            .collect();
        return Ok(Json(serde_json::json!({
            "session": session,
            "messages": [],
            "memories": memories,
            "demo": true,
        })));
    }

    let Some(session) = state
        .store
        .get_session(&id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?
    else {
        return Err((StatusCode::NOT_FOUND, "未找到该会话".to_string()));
    };
    let messages = state
        .store
        .list_session_messages(&id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let memories: Vec<Memory> = state
        .store
        .list_memories()
        .unwrap_or_default()
        .into_iter()
        .filter(|m| m.source_session_id.as_deref() == Some(id.as_str()))
        .collect();

    Ok(Json(serde_json::json!({
        "session": session,
        "messages": messages,
        "memories": memories,
        "demo": false,
    })))
}

async fn list_projects(
    State(state): State<AppState>,
    Query(q): Query<DemoFlagQuery>,
) -> impl IntoResponse {
    let mut set = HashSet::new();
    if q.demo {
        for m in &demo_dataset().memories {
            if !m.project.is_empty() {
                set.insert(m.project.clone());
            }
        }
    } else {
        if let Ok(mems) = state.store.list_memories() {
            for m in mems {
                if !m.project.is_empty() {
                    set.insert(m.project);
                }
            }
        }
        if let Ok(sessions) = state.store.list_sessions() {
            for s in sessions {
                if !s.project.is_empty() {
                    set.insert(s.project);
                }
            }
        }
    }
    let mut projects: Vec<String> = set.into_iter().collect();
    projects.sort();
    Json(serde_json::json!({ "projects": projects }))
}

#[derive(Deserialize)]
struct GraphParams {
    #[serde(default)]
    project: Option<String>,
    #[serde(default = "default_true")]
    include_superseded: bool,
    #[serde(default)]
    demo: bool,
}

fn default_true() -> bool {
    true
}

async fn get_graph(
    State(state): State<AppState>,
    Query(params): Query<GraphParams>,
) -> impl IntoResponse {
    if params.demo {
        let g = build_graph(
            &demo_dataset().memories,
            params.project.as_deref(),
            params.include_superseded,
            true,
        );
        return Json(g);
    }
    let mems = state.store.list_memories().unwrap_or_default();
    let g = build_graph(
        &mems,
        params.project.as_deref(),
        params.include_superseded,
        false,
    );
    Json(g)
}

#[derive(Deserialize)]
struct GraphQueryParams {
    #[serde(default)]
    q: String,
    #[serde(default)]
    focus_id: Option<String>,
    #[serde(default)]
    project: Option<String>,
    #[serde(default)]
    demo: bool,
    #[serde(default)]
    hops: Option<u8>,
}

async fn query_graph(
    State(state): State<AppState>,
    Query(params): Query<GraphQueryParams>,
) -> impl IntoResponse {
    let max_hops = params.hops.unwrap_or(2).clamp(1, 3);
    if params.demo {
        let ds = demo_dataset();
        let g = build_graph(&ds.memories, params.project.as_deref(), true, true);
        let res = expand_graph_query(
            &g,
            &ds.search,
            &params.q,
            params.focus_id.as_deref(),
            params.project.as_deref(),
            max_hops,
        );
        return Json(res);
    }
    let mems = state.store.list_memories().unwrap_or_default();
    let g = build_graph(&mems, params.project.as_deref(), true, false);
    let idx = state.search.read().unwrap();
    let res = expand_graph_query(
        &g,
        &idx,
        &params.q,
        params.focus_id.as_deref(),
        params.project.as_deref(),
        max_hops,
    );
    Json(res)
}

#[derive(Deserialize)]
struct ImportScanQuery {
    #[serde(default)]
    since_days: Option<i64>,
    #[serde(default)]
    opencode_db_path: Option<String>,
    #[serde(default)]
    grok_home: Option<String>,
    #[serde(default)]
    opencode_url: Option<String>,
}

async fn import_scan(
    State(state): State<AppState>,
    Query(q): Query<ImportScanQuery>,
) -> impl IntoResponse {
    let since_ms = q
        .since_days
        .filter(|&d| d > 0)
        .map(|d| now_ms() - d * 86_400_000);
    let filter = ScanFilter {
        since_ms,
        opencode_db_path: q.opencode_db_path.filter(|s| !s.trim().is_empty()),
        grok_home: q.grok_home.filter(|s| !s.trim().is_empty()),
        opencode_url: q.opencode_url.filter(|s| !s.trim().is_empty()),
    };
    let result = state.import_manager.scan(&state.store, &filter);
    Json(result)
}

#[derive(Deserialize)]
struct ImportStartRequest {
    #[serde(default)]
    sources: Vec<String>,
    #[serde(default)]
    since_days: Option<i64>,
    #[serde(default)]
    opencode_db_path: Option<String>,
    #[serde(default)]
    grok_home: Option<String>,
    #[serde(default)]
    opencode_url: Option<String>,
    #[serde(default)]
    generic_json: Option<String>,
}

async fn import_start(
    State(state): State<AppState>,
    Json(req): Json<ImportStartRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let since_ms = req
        .since_days
        .filter(|&d| d > 0)
        .map(|d| now_ms() - d * 86_400_000);
    let filter = ScanFilter {
        since_ms,
        opencode_db_path: req.opencode_db_path.filter(|s| !s.trim().is_empty()),
        grok_home: req.grok_home.filter(|s| !s.trim().is_empty()),
        opencode_url: req.opencode_url.filter(|s| !s.trim().is_empty()),
    };
    let generic = req.generic_json.filter(|s| !s.trim().is_empty());
    if req.sources.is_empty() && generic.is_none() {
        return Err((
            StatusCode::BAD_REQUEST,
            "请至少选择一个来源或提供通用 JSON 数据".to_string(),
        ));
    }

    let run_id = state
        .import_manager
        .start_background_import(
            state.store.clone(),
            state.search.clone(),
            state.events.clone(),
            state.worker_notify.clone(),
            req.sources,
            filter,
            generic,
        )
        .map_err(|e| (StatusCode::CONFLICT, e))?;

    Ok(Json(serde_json::json!({ "ok": true, "run_id": run_id })))
}

async fn import_status(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.import_manager.status())
}

async fn import_cancel(State(state): State<AppState>) -> impl IntoResponse {
    let cancelled = state.import_manager.cancel();
    Json(serde_json::json!({ "ok": true, "cancelled": cancelled }))
}

#[derive(Deserialize)]
struct PickPathRequest {
    /// "grok_build" or "opencode"
    #[serde(default)]
    source: String,
}

/// Opens a native folder picker (Windows) so the user can point the importer at
/// a Grok Build / OpenCode data directory manually.
async fn import_pick_path(Json(req): Json<PickPathRequest>) -> impl IntoResponse {
    let source = req.source.clone();
    let picked = tokio::task::spawn_blocking(move || pick_folder_native(&source))
        .await
        .unwrap_or_else(|e| Err(format!("目录选择失败: {e}")));
    match picked {
        Ok(Some(path)) => Json(serde_json::json!({ "ok": true, "supported": true, "path": path })),
        Ok(None) => Json(serde_json::json!({ "ok": true, "supported": true, "path": null })),
        Err(msg) => Json(serde_json::json!({ "ok": false, "supported": false, "path": null, "error": msg })),
    }
}

#[cfg(windows)]
fn pick_folder_native(source: &str) -> Result<Option<String>, String> {
    let title = match source {
        "opencode" => "选择 OpenCode 数据目录（包含 opencode.db）或 opencode.db 所在的上级目录",
        _ => "选择 Grok Build 数据目录（.grok 或其中的 sessions 目录）",
    };
    let mut dlg = rfd::FileDialog::new().set_title(title);
    if source == "grok_build" {
        if let Some(home) = crate::import::paths::home_candidates().into_iter().next() {
            let g = home.join(".grok");
            dlg = dlg.set_directory(if g.is_dir() { g } else { home });
        }
    }
    Ok(dlg.pick_folder().map(|p| p.to_string_lossy().to_string()))
}

#[cfg(not(windows))]
fn pick_folder_native(_source: &str) -> Result<Option<String>, String> {
    Err("当前平台不支持原生目录选择，请直接输入路径".to_string())
}

async fn sse_events(
    State(state): State<AppState>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let rx = state.events.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(ev) => serde_json::to_string(&ev)
            .ok()
            .map(|data| Ok(Event::default().data(data))),
        Err(_) => None,
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

async fn static_handler(req: Request) -> Response {
    let path = req.uri().path().trim_start_matches('/');
    let asset_path = if path.is_empty() { "index.html" } else { path };

    if let Some(file) = WebAssets::get(asset_path) {
        let mime = mime_guess::from_path(asset_path).first_or_octet_stream();
        let mut resp = Response::new(axum::body::Body::from(file.data.into_owned()));
        if let Ok(hv) = HeaderValue::from_str(mime.as_ref()) {
            resp.headers_mut().insert(header::CONTENT_TYPE, hv);
        }
        return resp;
    }

    if let Some(index) = WebAssets::get("index.html") {
        let mut resp = Response::new(axum::body::Body::from(index.data.into_owned()));
        resp.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        return resp;
    }

    (StatusCode::NOT_FOUND, "Not Found").into_response()
}
