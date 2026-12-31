use crate::config::Config;
use crate::model::now_ms;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

pub const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/AiXiGua/linklink/releases/latest";
const DEFAULT_LATEST_API_URL: &str = LATEST_RELEASE_API;
const AUTO_CHECK_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStatus {
    Idle,
    Checking,
    Available,
    UpToDate,
    Downloading,
    Verifying,
    Applying,
    Restarting,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateState {
    pub status: UpdateStatus,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_notes: Option<String>,
    pub release_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub sha256_url: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub error: Option<String>,
    pub last_checked_at: Option<i64>,
    pub auto_check: bool,
}

impl UpdateState {
    pub fn new(auto_check: bool, last_checked_at: Option<i64>) -> Self {
        Self {
            status: UpdateStatus::Idle,
            current_version: env!("CARGO_PKG_VERSION").to_string(),
            latest_version: None,
            release_notes: None,
            release_url: None,
            asset_name: None,
            asset_url: None,
            sha256_url: None,
            downloaded_bytes: 0,
            total_bytes: None,
            error: None,
            last_checked_at,
            auto_check,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubAsset {
    pub name: String,
    pub browser_download_url: String,
    #[serde(default)]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubRelease {
    pub tag_name: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub html_url: Option<String>,
    #[serde(default)]
    pub assets: Vec<GitHubAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct UpdateCheckMeta {
    last_checked_at: Option<i64>,
}

pub fn load_last_checked_at(data_dir: &Path) -> Option<i64> {
    let raw = std::fs::read_to_string(data_dir.join("update-check.json")).ok()?;
    let meta: UpdateCheckMeta = serde_json::from_str(&raw).ok()?;
    meta.last_checked_at
}

pub fn save_last_checked_at(data_dir: &Path, ts: i64) {
    let _ = std::fs::create_dir_all(data_dir);
    let meta = UpdateCheckMeta {
        last_checked_at: Some(ts),
    };
    if let Ok(json) = serde_json::to_string_pretty(&meta) {
        let _ = std::fs::write(data_dir.join("update-check.json"), json);
    }
}

/// Clean up any leftover .old executable from a previous self-update.
pub fn cleanup_old_exe() {
    if let Ok(exe) = std::env::current_exe() {
        let old = old_exe_path(&exe);
        if old.exists() {
            let _ = std::fs::remove_file(&old);
        }
    }
}


/// Path of the installed executable. After the running exe has been renamed to
/// `.exe.old`, Windows may report the renamed path; strip that suffix so we
/// never relaunch the old binary.
fn installed_exe_path(current_exe: &Path) -> PathBuf {
    let s = current_exe.as_os_str().to_string_lossy().to_string();
    if let Some(stripped) = s.strip_suffix(".old") {
        let p = PathBuf::from(stripped);
        if p.exists() {
            return p;
        }
    }
    current_exe.to_path_buf()
}

fn old_exe_path(exe: &Path) -> PathBuf {
    let mut os = exe.as_os_str().to_os_string();
    os.push(".old");
    PathBuf::from(os)
}

/// Parse a semver string like "v0.4.0", "0.4.1-beta.1", "1.2.3+build".
pub fn parse_semver(s: &str) -> Option<(u64, u64, u64)> {
    let trimmed = s.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

/// Returns true if latest is strictly newer than current.
pub fn is_newer_version(current: &str, latest: &str) -> bool {
    let Some(cur) = parse_semver(current) else {
        return false;
    };
    let Some(lat) = parse_semver(latest) else {
        return false;
    };
    if lat != cur {
        return lat > cur;
    }
    let cur_pre = current.trim().trim_start_matches(['v', 'V']).contains('-');
    let lat_pre = latest.trim().trim_start_matches(['v', 'V']).contains('-');
    cur_pre && !lat_pre
}

/// Select the Windows exe asset (preferring linklink-vX.Y.Z.exe, falling back to linklink.exe)
/// and the SHA256SUMS.txt asset.
pub fn select_release_assets(assets: &[GitHubAsset]) -> (Option<GitHubAsset>, Option<GitHubAsset>) {
    let versioned_exe = assets
        .iter()
        .find(|a| {
            let lower = a.name.to_ascii_lowercase();
            lower.starts_with("linklink-v") && lower.ends_with(".exe")
        })
        .cloned();
    let fallback_exe = assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("linklink.exe"))
        .cloned();
    let exe = versioned_exe.or(fallback_exe);

    let sha = assets
        .iter()
        .find(|a| {
            let lower = a.name.to_ascii_lowercase();
            lower == "sha256sums.txt" || lower == "sha256sums"
        })
        .cloned();

    (exe, sha)
}

/// Extract the expected lowercase hex SHA-256 for asset_name from a SHA256SUMS.txt file.
pub fn parse_sha256_for_asset(sums_text: &str, asset_name: &str) -> Option<String> {
    let target = asset_name.trim().to_ascii_lowercase();
    let mut single_hash: Option<String> = None;
    let mut valid_lines = 0usize;

    for raw_line in sums_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let hash = match parts.next() {
            Some(h) if h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()) => {
                h.to_ascii_lowercase()
            }
            _ => continue,
        };
        valid_lines += 1;
        if let Some(file_part) = parts.next() {
            let file_clean = file_part
                .trim_start_matches('*')
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or(file_part)
                .to_ascii_lowercase();
            if file_clean == target {
                return Some(hash);
            }
        }
        single_hash = Some(hash);
    }

    if valid_lines == 1 {
        single_hash
    } else {
        None
    }
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{:02x}", b);
    }
    out
}

pub fn verify_sha256(bytes: &[u8], expected_hex: &str) -> bool {
    let expected = expected_hex.trim().to_ascii_lowercase();
    if expected.len() != 64 {
        return false;
    }
    sha256_hex(bytes) == expected
}

/// Before replacing a locally built exe (which may have internal LLM defaults baked in at
/// compile time) with a GitHub Release build (which does NOT have them), ensure the effective
/// LLM configuration is persisted to <data_dir>/config.toml so the user keeps working.
pub fn persist_compiled_llm_defaults_if_needed(
    data_dir: &Path,
    effective: &Config,
) -> Result<bool, String> {
    if !effective.is_llm_configured() {
        return Ok(false);
    }
    let config_path = data_dir.join("config.toml");
    let needs_write = match std::fs::read_to_string(&config_path) {
        Ok(text) => match toml::from_str::<Config>(&text) {
            Ok(on_disk) => {
                !text.contains(&effective.llm.base_url) || on_disk.llm.model != effective.llm.model
            }
            Err(_) => true,
        },
        Err(_) => true,
    };
    if needs_write {
        effective.save(data_dir)?;
        Ok(true)
    } else {
        Ok(false)
    }
}

fn update_api_url() -> String {
    std::env::var("LINKLINK_UPDATE_API_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_LATEST_API_URL.to_string())
}

pub async fn check_for_updates(
    update_state: Arc<RwLock<UpdateState>>,
    data_dir: PathBuf,
    force: bool,
) -> UpdateState {
    if !force {
        let state = update_state.read().unwrap().clone();
        if !state.auto_check {
            return state;
        }
        if let Some(last) = state.last_checked_at {
            if now_ms() - last < AUTO_CHECK_INTERVAL_MS {
                return state;
            }
        }
    }

    {
        let mut s = update_state.write().unwrap();
        if matches!(
            s.status,
            UpdateStatus::Downloading
                | UpdateStatus::Verifying
                | UpdateStatus::Applying
                | UpdateStatus::Restarting
        ) {
            return s.clone();
        }
        s.status = UpdateStatus::Checking;
        s.error = None;
    }

    let url = update_api_url();
    let dir = data_dir.clone();
    let built = tokio::task::spawn_blocking(move || crate::proxy::UpdaterClient::from_dir(&dir, 15))
        .await
        .unwrap_or_else(|_| Err(crate::proxy::NetError {
            category: "config".into(),
            message: "初始化更新连接失败".into(),
        }));
    let fail = |msg: String| -> UpdateState {
        let mut s = update_state.write().unwrap();
        s.status = UpdateStatus::Error;
        s.error = Some(msg);
        s.clone()
    };
    let client = match built {
        Ok(c) => c,
        Err(e) => {
            let msg = crate::proxy::ui_error("检查更新失败", &e);
            crate::lifecycle::log_event_in(&data_dir, &msg);
            return fail(msg);
        }
    };

    let resp = match client.get(&url, Some("application/vnd.github+json")).await {
        Ok(r) => r,
        Err(e) => {
            let msg = crate::proxy::ui_error("检查更新失败", &e);
            client.log_error("更新网络请求", &msg);
            return fail(msg);
        }
    };

    let body = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => {
            let msg = crate::proxy::ui_error("检查更新失败", &client.body_error(e));
            client.log_error("更新网络请求", &msg);
            return fail(msg);
        }
    };
    let release: GitHubRelease = match serde_json::from_slice(&body) {
        Ok(r) => r,
        Err(_) => {
            let e = crate::proxy::NetError {
                category: "response".into(),
                message: "GitHub 返回的内容不是有效的发布信息，可能被企业代理或登录页面拦截".into(),
            };
            let msg = crate::proxy::ui_error("解析发布信息失败", &e);
            client.log_error("更新网络请求", &msg);
            return fail(msg);
        }
    };

    let checked_at = now_ms();
    save_last_checked_at(&data_dir, checked_at);

    let current = env!("CARGO_PKG_VERSION").to_string();
    let latest_clean = release
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let (exe_asset, sha_asset) = select_release_assets(&release.assets);

    let mut s = update_state.write().unwrap();
    s.last_checked_at = Some(checked_at);
    s.latest_version = Some(latest_clean.clone());
    s.release_notes = release.body.filter(|b| !b.trim().is_empty());
    s.release_url = release.html_url;
    s.downloaded_bytes = 0;
    s.total_bytes = exe_asset.as_ref().and_then(|a| a.size);
    s.asset_name = exe_asset.as_ref().map(|a| a.name.clone());
    s.asset_url = exe_asset.as_ref().map(|a| a.browser_download_url.clone());
    s.sha256_url = sha_asset.as_ref().map(|a| a.browser_download_url.clone());
    s.error = None;

    if is_newer_version(&current, &release.tag_name) {
        if s.asset_url.is_some() {
            s.status = UpdateStatus::Available;
        } else {
            s.status = UpdateStatus::Error;
            s.error = Some(format!(
                "发现新版本 v{}，但未找到 Windows 安装包资产",
                latest_clean
            ));
        }
    } else {
        s.status = UpdateStatus::UpToDate;
    }

    s.clone()
}

pub async fn download_and_install_update(
    update_state: Arc<RwLock<UpdateState>>,
    config: Arc<RwLock<Config>>,
    data_dir: PathBuf,
) -> Result<(), String> {
    let (asset_name, asset_url, sha256_url) = {
        let mut s = update_state.write().unwrap();
        if matches!(
            s.status,
            UpdateStatus::Downloading
                | UpdateStatus::Verifying
                | UpdateStatus::Applying
                | UpdateStatus::Restarting
        ) {
            return Err("更新正在进行中".to_string());
        }
        let Some(url) = s.asset_url.clone() else {
            return Err("当前没有可下载的新版本".to_string());
        };
        let name = s
            .asset_name
            .clone()
            .unwrap_or_else(|| "linklink.exe".to_string());
        let sha = s.sha256_url.clone();
        s.status = UpdateStatus::Downloading;
        s.downloaded_bytes = 0;
        s.error = None;
        (name, url, sha)
    };

    let result = perform_install(
        update_state.clone(),
        config,
        data_dir,
        &asset_name,
        &asset_url,
        sha256_url.as_deref(),
    )
    .await;

    if let Err(ref msg) = result {
        let mut s = update_state.write().unwrap();
        s.status = UpdateStatus::Error;
        s.error = Some(msg.clone());
    }
    result
}

async fn perform_install(
    update_state: Arc<RwLock<UpdateState>>,
    config: Arc<RwLock<Config>>,
    data_dir: PathBuf,
    asset_name: &str,
    asset_url: &str,
    sha256_url: Option<&str>,
) -> Result<(), String> {
    use futures_util::StreamExt;

    let dir = data_dir.clone();
    let client = tokio::task::spawn_blocking(move || crate::proxy::UpdaterClient::from_dir(&dir, 300))
        .await
        .unwrap_or_else(|_| Err(crate::proxy::NetError {
            category: "config".into(),
            message: "初始化更新连接失败".into(),
        }))
        .map_err(|e| {
            let msg = crate::proxy::ui_error("下载更新包失败", &e);
            crate::lifecycle::log_event_in(&data_dir, &msg);
            msg
        })?;

    let resp = client
        .get(asset_url, None)
        .await
        .map_err(|e| {
            let msg = crate::proxy::ui_error("下载更新包失败", &e);
            client.log_error("更新网络请求", &msg);
            msg
        })?;

    let total = resp.content_length();
    {
        let mut s = update_state.write().unwrap();
        if total.is_some() {
            s.total_bytes = total;
        }
    }

    let mut bytes = Vec::with_capacity(total.unwrap_or(0) as usize);
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| {
            let msg = crate::proxy::ui_error("下载中断", &client.body_error(e));
            client.log_error("更新网络请求", &msg);
            msg
        })?;
        bytes.extend_from_slice(&chunk);
        let mut s = update_state.write().unwrap();
        s.downloaded_bytes = bytes.len() as u64;
    }

    if bytes.is_empty() {
        return Err("下载的文件为空".to_string());
    }

    {
        let mut s = update_state.write().unwrap();
        s.status = UpdateStatus::Verifying;
    }

    let sha_url = sha256_url
        .ok_or_else(|| "发布页缺少 SHA256SUMS.txt，已中止更新以保障安全".to_string())?;
    let sums_resp = client
        .get(sha_url, None)
        .await
        .map_err(|e| {
            let msg = crate::proxy::ui_error("下载校验文件失败", &e);
            client.log_error("更新网络请求", &msg);
            msg
        })?;
    let sums_text = sums_resp
        .text()
        .await
        .map_err(|e| {
            let msg = crate::proxy::ui_error("读取校验文件失败", &client.body_error(e));
            client.log_error("更新网络请求", &msg);
            msg
        })?;
    let expected = parse_sha256_for_asset(&sums_text, asset_name)
        .ok_or_else(|| format!("SHA256SUMS.txt 中未找到 {} 的校验值", asset_name))?;
    if !verify_sha256(&bytes, &expected) {
        return Err("SHA-256 校验失败，已拒绝替换可执行文件".to_string());
    }

    {
        let mut s = update_state.write().unwrap();
        s.status = UpdateStatus::Applying;
    }
    {
        let mut cfg = config.read().unwrap().clone();
        if let Ok(proxy) = crate::proxy::load_config(&data_dir) {
            cfg.proxy = proxy;
        }
        persist_compiled_llm_defaults_if_needed(&data_dir, &cfg)?;
    }

    let current_exe =
        std::env::current_exe().map_err(|e| format!("无法获取当前程序路径：{e}"))?;
    let parent = current_exe
        .parent()
        .ok_or_else(|| "无法获取当前程序所在目录".to_string())?;
    let staged_exe = parent.join(format!(".linklink-update-{}.tmp", std::process::id()));
    std::fs::write(&staged_exe, &bytes)
        .map_err(|e| format!("写入更新临时文件失败：{e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&staged_exe, std::fs::Permissions::from_mode(0o755));
    }

    let old_exe = old_exe_path(&current_exe);
    if old_exe.exists() {
        let _ = std::fs::remove_file(&old_exe);
    }
    std::fs::rename(&current_exe, &old_exe)
        .map_err(|e| format!("备份旧版本程序失败：{e}"))?;

    if let Err(e) = std::fs::rename(&staged_exe, &current_exe) {
        let _ = std::fs::rename(&old_exe, &current_exe);
        let _ = std::fs::remove_file(&staged_exe);
        return Err(format!("替换新版本程序失败：{e}"));
    }

    {
        let mut s = update_state.write().unwrap();
        s.status = UpdateStatus::Restarting;
    }

    // Hand-off: launch the new exe, which waits for THIS process to exit before it
    // touches the single-instance lock, the database or the port. Then exit
    // immediately so the window, tray icon, HTTP server, database lock and mutex
    // are all released by the OS. Never reload the old webview.
    let exe_for_restart = installed_exe_path(&current_exe);
    let mut args = crate::lifecycle::relaunch_args(std::env::args().skip(1));
    args.push(crate::lifecycle::AFTER_UPDATE_FLAG.to_string());
    args.push(crate::lifecycle::WAIT_PID_FLAG.to_string());
    args.push(std::process::id().to_string());
    crate::lifecycle::log_event(&format!(
        "更新文件替换完成，准备启动新版本 {} 参数={:?}",
        exe_for_restart.display(),
        args
    ));
    let mut cmd = std::process::Command::new(&exe_for_restart);
    cmd.args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS: no console; the child does not inherit our std handles.
        cmd.creation_flags(0x0000_0008);
    }
    match cmd.spawn() {
        Ok(child) => {
            crate::lifecycle::log_event(&format!(
                "已启动新版本进程 pid={}，旧进程立即退出",
                child.id()
            ));
            // Give the HTTP response a moment to reach the UI, then exit fully.
            std::thread::sleep(Duration::from_millis(300));
            std::process::exit(0);
        }
        Err(e) => {
            crate::lifecycle::log_event(&format!("启动新版本失败: {e}，尝试回滚"));
            let _ = std::fs::rename(&current_exe, &staged_exe);
            let _ = std::fs::rename(&old_exe, &current_exe);
            let _ = std::fs::remove_file(&staged_exe);
            return Err(format!(
                "新版本已下载，但无法启动新版本程序：{e}。请关闭连连看后重新打开。日志：{}",
                crate::lifecycle::log_path_display()
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_parsing_and_comparison() {
        assert_eq!(parse_semver("0.3.0"), Some((0, 3, 0)));
        assert_eq!(parse_semver("v0.4.1"), Some((0, 4, 1)));
        assert_eq!(parse_semver("V1.2.3-rc.1"), Some((1, 2, 3)));
        assert_eq!(parse_semver("not-a-version"), None);

        assert!(is_newer_version("0.3.0", "0.4.0"));
        assert!(is_newer_version("0.3.0", "v0.3.1"));
        assert!(is_newer_version("0.9.9", "1.0.0"));
        assert!(is_newer_version("0.4.0-beta.1", "0.4.0"));

        assert!(!is_newer_version("0.4.0", "0.4.0"));
        assert!(!is_newer_version("0.4.0", "v0.3.9"));
        assert!(!is_newer_version("0.4.0", "0.4.0-beta.1"));
        assert!(!is_newer_version("0.4.0", "invalid"));
    }

    #[test]
    fn asset_selection_prefers_versioned_exe_and_falls_back() {
        let assets = vec![
            GitHubAsset {
                name: "SHA256SUMS.txt".into(),
                browser_download_url: "https://example.com/SHA256SUMS.txt".into(),
                size: Some(78),
            },
            GitHubAsset {
                name: "linklink.exe".into(),
                browser_download_url: "https://example.com/linklink.exe".into(),
                size: Some(100),
            },
            GitHubAsset {
                name: "linklink-v0.4.0.exe".into(),
                browser_download_url: "https://example.com/linklink-v0.4.0.exe".into(),
                size: Some(120),
            },
        ];
        let (exe, sha) = select_release_assets(&assets);
        assert_eq!(exe.unwrap().name, "linklink-v0.4.0.exe");
        assert_eq!(sha.unwrap().name, "SHA256SUMS.txt");

        let legacy = vec![GitHubAsset {
            name: "linklink.exe".into(),
            browser_download_url: "https://example.com/linklink.exe".into(),
            size: Some(100),
        }];
        let (exe2, sha2) = select_release_assets(&legacy);
        assert_eq!(exe2.unwrap().name, "linklink.exe");
        assert!(sha2.is_none());
    }

    #[test]
    fn sha256_parsing_and_verification() {
        let payload = b"linklink binary payload";
        let expected = sha256_hex(payload);
        let sums = format!(
            "0000000000000000000000000000000000000000000000000000000000000000  other.exe\n\
             {}  linklink-v0.4.0.exe\n",
            expected
        );
        let parsed = parse_sha256_for_asset(&sums, "linklink-v0.4.0.exe").unwrap();
        assert_eq!(parsed, expected);
        assert!(verify_sha256(payload, &parsed));
        assert!(!verify_sha256(b"tampered", &parsed));

        let single = format!("{}  *linklink.exe\n", expected);
        assert_eq!(
            parse_sha256_for_asset(&single, "linklink-v0.4.0.exe"),
            Some(expected)
        );
    }

    #[test]
    fn persists_compiled_llm_defaults_before_update() {
        let tmp = tempfile::tempdir().unwrap();
        let mut cfg = Config::default();
        cfg.llm.base_url = "http://127.0.0.1:9999/v1".into();
        cfg.llm.model = "custom-local-model".into();
        cfg.llm.api_key = "not-needed".into();

        let wrote = persist_compiled_llm_defaults_if_needed(tmp.path(), &cfg).unwrap();
        assert!(wrote);
        let loaded = Config::load(tmp.path());
        assert_eq!(loaded.llm.base_url, "http://127.0.0.1:9999/v1");
        assert_eq!(loaded.llm.model, "custom-local-model");
        assert_eq!(loaded.llm.api_key, "not-needed");

        let wrote_again = persist_compiled_llm_defaults_if_needed(tmp.path(), &cfg).unwrap();
        assert!(!wrote_again);
    }
}
