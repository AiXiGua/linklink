//! Exercise the real stdio transport and loopback daemon with isolated data.
use serde_json::{json, Value};
use std::{
    io::Write,
    net::TcpListener,
    process::{Command, Stdio},
    time::Duration,
};

struct Server(std::process::Child);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn rpc(mut command: Command, args: &[&str], requests: Vec<Value>) -> Vec<Value> {
    let mut child = command
        .arg("mcp")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    for (id, mut request) in requests.into_iter().enumerate() {
        request["jsonrpc"] = json!("2.0");
        request["id"] = json!(id);
        writeln!(stdin, "{request}").unwrap();
    }
    drop(stdin);
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .enumerate()
        .map(|(i, line)| {
            let response: Value = serde_json::from_str(line).unwrap();
            assert_eq!(response["id"], i);
            response["result"].clone()
        })
        .collect()
}

fn call(tool: &str, args: Value) -> Value {
    json!({"method":"tools/call","params":{"name":tool,"arguments":args}})
}

#[tokio::test]
async fn read_only_history_is_scoped_and_searches_unextracted_turns() {
    let temp = tempfile::tempdir().unwrap();
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let base = format!("http://127.0.0.1:{port}/api");
    std::fs::write(
        temp.path().join("config.toml"),
        "auto_check_updates = false\n[llm]\nbase_url = \"http://127.0.0.1:1/v1\"\napi_key = \"\"\n",
    )
    .unwrap();
    let command = || {
        let mut c = Command::new(env!("CARGO_BIN_EXE_linklink"));
        c.env("LINKLINK_DATA_DIR", temp.path())
            .env("LINKLINK_PORT", port.to_string())
            .env_remove("LINKLINK_LLM_API_KEY")
            .env_remove("LINKLINK_LLM_BASE_URL");
        c
    };
    let mut server = Server(
        command()
            .arg("serve")
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    for _ in 0..150 {
        assert!(server.0.try_wait().unwrap().is_none());
        if http.get(format!("{base}/health")).send().await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    for (id, project) in [("s", "alpha"), ("s:other", "beta")] {
        for event in [
            json!({"event":"session_start","session_id":id,"project":project,"title":"历史测试","cwd":"/private-dir"}),
            json!({"event":"user_prompt","session_id":id,"content":format!("重连 TQ-4317 {project} <private>do-not-share</private>")}),
            json!({"event":"assistant_text","session_id":id,"content":"重连后同步快照"}),
        ] {
            http.post(format!("{base}/ingest"))
                .json(&event)
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap();
            // Turn ordering uses millisecond timestamps, then the message ID.
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
    let list = json!({"method":"tools/list"});
    let original = rpc(command(), &[], vec![list.clone()]);
    assert_eq!(original[0]["tools"].as_array().unwrap().len(), 3);
    let responses = rpc(
        command(),
        &["--history-only", "--project", "alpha"],
        vec![
            json!({"method":"initialize","params":{"protocolVersion":"2025-06-18"}}),
            list,
            call("session_search", json!({"query":"tq-4317"})),
            call("session_search", json!({"query":"重连","limit":1})),
            call("session_search", json!({"query":"重连","offset":1})),
            call("session_read", json!({"session_id":"s"})),
            call("session_read", json!({"session_id":"s:other"})),
            call("session_search", json!({"query":"重连","project":"beta"})),
            call("memory_save", json!({})),
            call("memory_get", json!({"id":"s:other"})),
            call("session_search", json!({"query":"  "})),
            call("session_search", json!({"query":"重连","limit":21})),
            call("session_read", json!({"session_id":"../settings"})),
            call("session_search", json!({"query":"重连","unexpected":true})),
        ],
    );
    assert_eq!(responses.len(), 14);
    assert_eq!(responses[0]["protocolVersion"], "2025-06-18");
    let tools = responses[1]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 2);
    assert!(tools
        .iter()
        .all(|t| t["annotations"]["readOnlyHint"] == true));
    for response in &responses[2..6] {
        let data: Value =
            serde_json::from_str(response["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(data, response["structuredContent"]);
        for secret in ["do-not-share", "beta", "private-dir", "s:other"] {
            assert!(!data.to_string().contains(secret));
        }
    }
    let hit = &responses[2]["structuredContent"]["items"][0];
    assert_eq!(hit["session_id"], "s");
    assert_eq!(hit["role"], "user");
    assert_eq!(responses[3]["structuredContent"]["next_offset"], 1);
    assert_eq!(
        responses[4]["structuredContent"]["items"][0]["role"],
        "assistant"
    );
    assert_eq!(
        responses[5]["structuredContent"]["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for denied in &responses[6..] {
        assert_eq!(denied["isError"], true, "{denied}");
    }
}
