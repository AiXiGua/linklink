//! Proxy selection, TLS trust and diagnostics for the self-updater only.
//! LLM and local HTTP clients do not use this module.
use base64::Engine;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::net::IpAddr;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

pub const PROXY_SUGGESTION: &str = "请打开「设置 → 版本与更新 → 代理」检查代理设置并点击「测试代理」。";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ProxyMode {
    #[default]
    System,
    Manual,
    None,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProxyConfig {
    #[serde(default)]
    pub mode: ProxyMode,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default = "default_true")]
    pub use_system_certs: bool,
}

fn default_true() -> bool {
    true
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            mode: ProxyMode::System,
            url: String::new(),
            username: String::new(),
            password: String::new(),
            use_system_certs: true,
        }
    }
}

impl fmt::Debug for ProxyConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProxyConfig")
            .field("mode", &self.mode)
            .field("url", &strip_url_credentials(&self.url))
            .field("username", &if self.username.is_empty() { "" } else { "***" })
            .field("password", &if self.password.is_empty() { "" } else { "***" })
            .field("use_system_certs", &self.use_system_certs)
            .finish()
    }
}

#[derive(Clone, PartialEq, Eq, Default)]
pub struct ProxyEndpoint {
    pub base: String,
    pub username: String,
    pub password: String,
}

impl fmt::Debug for ProxyEndpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.redacted())
    }
}

fn decode(s: &str) -> String {
    percent_encoding::percent_decode_str(s)
        .decode_utf8_lossy()
        .into_owned()
}

fn encode(s: &str) -> String {
    percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
}

impl ProxyEndpoint {
    pub fn has_auth(&self) -> bool {
        !self.username.is_empty() || !self.password.is_empty()
    }

    pub fn redacted(&self) -> String {
        if self.has_auth() {
            if let Some((scheme, rest)) = self.base.split_once("://") {
                return format!("{}://***@{}", scheme, rest);
            }
        }
        self.base.clone()
    }

    fn connection_url(&self) -> Url {
        let mut u = Url::parse(&self.base).expect("validated proxy URL");
        if self.has_auth() {
            let _ = u.set_username(&encode(&self.username));
            let _ = u.set_password(Some(&encode(&self.password)));
        }
        u
    }
}

/// Parse a proxy URL. Bare host:port is accepted only for system/environment settings.
pub fn parse_proxy(raw: &str, allow_bare: bool) -> Result<ProxyEndpoint, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("请填写代理地址，例如 http://proxy.example.com:8080".into());
    }
    if s.chars().any(|c| c.is_whitespace() || c.is_control()) || s.contains('\\') {
        return Err("代理地址包含无效字符（空格、控制字符或反斜杠）".into());
    }
    let full = if s.contains("://") {
        s.to_string()
    } else if allow_bare {
        format!("http://{}", s)
    } else {
        return Err("代理地址必须以 http://、https://、socks5:// 或 socks5h:// 开头".into());
    };
    let (scheme, rest) = full.split_once("://").unwrap();
    let scheme = scheme.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https" | "socks5" | "socks5h") {
        return Err("不支持的代理协议，请使用 http://、https://、socks5:// 或 socks5h://".into());
    }
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let tail = &rest[authority_end..];
    if !tail.is_empty() && tail != "/" {
        return Err("代理地址不能包含路径、查询参数或片段".into());
    }
    if authority.is_empty() {
        return Err("代理地址缺少主机名".into());
    }
    if authority.matches('@').count() > 1 {
        return Err("代理地址中的认证信息无效，特殊字符需要做 URL 编码".into());
    }
    let host_port = authority.rsplit('@').next().unwrap_or("");
    if host_port.is_empty() {
        return Err("代理地址缺少主机名".into());
    }
    let port_text = if host_port.starts_with('[') {
        let Some(end) = host_port.find(']') else {
            return Err("代理地址的 IPv6 格式无效".into());
        };
        let after = &host_port[end + 1..];
        if after.is_empty() {
            None
        } else if let Some(p) = after.strip_prefix(':') {
            Some(p)
        } else {
            return Err("代理地址的 IPv6 格式无效".into());
        }
    } else {
        match host_port.split_once(':') {
            Some((_, p)) => Some(p),
            None => None,
        }
    };
    if let Some(p) = port_text {
        match p.parse::<u16>() {
            Ok(n) if n > 0 && p.bytes().all(|b| b.is_ascii_digit()) => {}
            _ => return Err("代理端口无效，应为 1 到 65535 之间的数字".into()),
        }
    }

    let normalized = format!("{}://{}", scheme, rest);
    let u = Url::parse(&normalized).map_err(|e| {
        if matches!(e, url::ParseError::InvalidPort) {
            "代理端口无效，应为 1 到 65535 之间的数字".to_string()
        } else {
            "代理地址格式无效".to_string()
        }
    })?;
    let host = u
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "代理地址缺少主机名".to_string())?;
    let default_port = match scheme.as_str() {
        "https" => 443,
        "socks5" | "socks5h" => 1080,
        _ => 80,
    };
    let port = u.port().unwrap_or(default_port);
    let (username, password) = match authority.split_once('@') {
        Some((userinfo, _)) => {
            let (user, pass) = userinfo.split_once(':').unwrap_or((userinfo, ""));
            (decode(user), decode(pass))
        }
        None => (String::new(), String::new()),
    };
    Ok(ProxyEndpoint {
        base: format!("{}://{}:{}", scheme, host, port),
        username,
        password,
    })
}

fn manual_endpoint(cfg: &ProxyConfig) -> Result<ProxyEndpoint, String> {
    let mut ep = parse_proxy(&cfg.url, false)?;
    if !cfg.username.is_empty() || !cfg.password.is_empty() {
        // Separate fields take precedence over credentials embedded in the URL.
        if !cfg.username.is_empty() {
            if !ep.username.is_empty() && ep.username != cfg.username && cfg.password.is_empty() {
                ep.password.clear();
            }
            ep.username = cfg.username.clone();
        }
        if !cfg.password.is_empty() {
            ep.password = cfg.password.clone();
        }
    }
    Ok(ep)
}

/// Move embedded credentials into separate fields.
pub fn normalize_config(cfg: &ProxyConfig) -> Result<ProxyConfig, String> {
    let mut out = cfg.clone();
    out.url = out.url.trim().to_string();
    if out.username.contains(':') {
        return Err("代理用户名不能包含冒号".into());
    }
    if out.username.chars().any(char::is_control) || out.password.chars().any(|c| c == '\r' || c == '\n' || c == '\0') {
        return Err("代理用户名或密码包含无效控制字符".into());
    }
    if out.url.is_empty() {
        if out.mode == ProxyMode::Manual {
            return Err("请填写代理地址，例如 http://proxy.example.com:8080".into());
        }
        return Ok(out);
    }
    match manual_endpoint(&out) {
        Ok(ep) => {
            out.url = ep.base;
            out.username = ep.username;
            out.password = ep.password;
            Ok(out)
        }
        Err(e) => {
            if out.mode == ProxyMode::Manual {
                Err(e)
            } else {
                // Switching away from manual mode must still be possible.
                out.url.clear();
                out.username.clear();
                out.password.clear();
                Ok(out)
            }
        }
    }
}

#[derive(Clone, Default, Debug)]
pub struct WindowsProxy {
    pub enabled: bool,
    pub server: String,
    pub bypass: String,
}

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct WindowsProxyMap {
    pub http: Option<String>,
    pub https: Option<String>,
    pub all: Option<String>,
    pub socks: Option<String>,
}

pub fn parse_windows_proxy_server(server: &str) -> WindowsProxyMap {
    let mut map = WindowsProxyMap::default();
    for part in server
        .split([';', ','])
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        // Credentials may themselves contain '=', so only treat known protocol prefixes as keys.
        if let Some((key, value)) = part.split_once('=') {
            let key = key.trim().to_ascii_lowercase();
            let value = value.trim();
            if matches!(key.as_str(), "http" | "https" | "socks" | "socks5" | "ftp") {
                if value.is_empty() {
                    continue;
                }
                match key.as_str() {
                    "http" => map.http = Some(value.to_string()),
                    "https" => map.https = Some(value.to_string()),
                    "socks" | "socks5" => {
                        map.socks = Some(if value.contains("://") {
                            value.to_string()
                        } else {
                            format!("socks5://{}", value)
                        })
                    }
                    _ => {}
                }
                continue;
            }
        }
        map.all = Some(part.to_string());
    }
    map
}

#[cfg(windows)]
fn read_windows_registry() -> WindowsProxy {
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");

    let read = |name: &str, flags: u32| -> Option<Vec<u8>> {
        let name = wide(name);
        for _ in 0..3 {
            let mut size: u32 = 0;
            let rc = unsafe {
                RegGetValueW(
                    HKEY_CURRENT_USER,
                    key.as_ptr(),
                    name.as_ptr(),
                    flags,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut size,
                )
            };
            if rc != 0 || size == 0 || size > 1024 * 1024 {
                return None;
            }
            let mut buf = vec![0u8; size as usize + 2];
            let mut actual = buf.len() as u32;
            let rc = unsafe {
                RegGetValueW(
                    HKEY_CURRENT_USER,
                    key.as_ptr(),
                    name.as_ptr(),
                    flags,
                    std::ptr::null_mut(),
                    buf.as_mut_ptr() as *mut core::ffi::c_void,
                    &mut actual,
                )
            };
            if rc == 0 {
                buf.truncate(actual as usize);
                return Some(buf);
            }
            // Retry if the value grew between calls.
            if rc != 234 {
                return None;
            }
        }
        None
    };

    let enabled = read("ProxyEnable", RRF_RT_REG_DWORD)
        .filter(|b| b.len() >= 4)
        .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) != 0)
        .unwrap_or(false);
    if !enabled {
        return WindowsProxy::default();
    }
    let string = |name: &str| -> String {
        read(name, RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ)
            .map(|b| {
                let units: Vec<u16> = b
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .take_while(|c| *c != 0)
                    .collect();
                String::from_utf16_lossy(&units)
            })
            .unwrap_or_default()
    };
    WindowsProxy {
        enabled,
        server: string("ProxyServer"),
        bypass: string("ProxyOverride"),
    }
}

#[cfg(not(windows))]
fn read_windows_registry() -> WindowsProxy {
    WindowsProxy::default()
}

fn wildcard(pattern: &[char], text: &[char]) -> bool {
    let (mut p, mut t) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut mark = 0usize;
    while t < text.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == text[t]) {
            p += 1;
            t += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            p += 1;
            mark = t;
        } else if let Some(s) = star {
            p = s + 1;
            mark += 1;
            t = mark;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == '*' {
        p += 1;
    }
    p == pattern.len()
}

fn cidr_match(pattern: &str, host: &str) -> Option<bool> {
    let (net, bits) = pattern.rsplit_once('/')?;
    let net: IpAddr = net.trim_matches(['[', ']']).parse().ok()?;
    let bits: u32 = bits.parse().ok()?;
    let Ok(ip) = host.parse::<IpAddr>() else {
        return Some(false);
    };
    Some(match (net, ip) {
        (IpAddr::V4(n), IpAddr::V4(i)) if bits <= 32 => {
            let mask = if bits == 0 { 0 } else { u32::MAX << (32 - bits) };
            (u32::from(n) & mask) == (u32::from(i) & mask)
        }
        (IpAddr::V6(n), IpAddr::V6(i)) if bits <= 128 => {
            let mask = if bits == 0 { 0 } else { u128::MAX << (128 - bits) };
            (u128::from(n) & mask) == (u128::from(i) & mask)
        }
        _ => false,
    })
}

/// Match a destination against NO_PROXY or Windows ProxyOverride entries.
pub fn bypass_matches(list: &str, target: &Url, windows: bool) -> bool {
    let Some(raw_host) = target.host_str() else {
        return false;
    };
    let host = raw_host
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let port = target.port_or_known_default();
    let entries: Vec<&str> = if windows {
        list.split([';', ',', ' ', '\t', '\r', '\n']).collect()
    } else {
        list.split([',', ';', ' ', '\t', '\r', '\n']).collect()
    };

    for entry in entries {
        let mut e = entry.trim().to_ascii_lowercase();
        if e.is_empty() || e == "<-loopback>" {
            continue;
        }
        if e == "*" {
            return true;
        }
        if e == "<local>" {
            if !host.contains('.') && host.parse::<IpAddr>().is_err() {
                return true;
            }
            continue;
        }
        if let Some((scheme, rest)) = e.split_once("://") {
            if scheme != target.scheme() {
                continue;
            }
            e = rest.to_string();
        }

        if let Some(m) = cidr_match(&e, &host) {
            if m {
                return true;
            }
            continue;
        }
        // URLs with a trailing slash.
        while e.ends_with('/') && e.len() > 1 {
            e.pop();
        }

        let mut required_port: Option<u16> = None;
        if e.starts_with('[') {
            if let Some(end) = e.find(']') {
                let after = &e[end + 1..];
                if let Some(p) = after.strip_prefix(':') {
                    match p.parse::<u16>() {
                        Ok(p) => required_port = Some(p),
                        Err(_) => continue,
                    }
                }
                e = e[1..end].to_string();
            }
        } else if e.parse::<IpAddr>().is_err() && e.matches(':').count() == 1 {
            let (h, p) = e.rsplit_once(':').unwrap();
            match p.parse::<u16>() {
                Ok(p) => {
                    required_port = Some(p);
                    e = h.to_string();
                }
                Err(_) => continue,
            }
        }
        if required_port.is_some() && required_port != port {
            continue;
        }
        let e = e.trim_end_matches('.');
        if e.is_empty() {
            continue;
        }
        if let (Ok(a), Ok(b)) = (e.parse::<IpAddr>(), host.parse::<IpAddr>()) {
            if a == b {
                return true;
            }
            continue;
        }
        if e.contains('*') || e.contains('?') {
            let pat: Vec<char> = e.chars().collect();
            let txt: Vec<char> = host.chars().collect();
            if wildcard(&pat, &txt) {
                return true;
            }
            continue;
        }
        let domain = e.strip_prefix('.').unwrap_or(e);
        if host == domain || host.ends_with(&format!(".{}", domain)) {
            return true;
        }
    }
    false
}

#[derive(Clone, Debug)]
pub struct Decision {
    pub proxy: Option<ProxyEndpoint>,
    pub source: String,
}

impl Decision {
    fn direct(source: impl Into<String>) -> Self {
        Self { proxy: None, source: source.into() }
    }
    pub fn display(&self) -> String {
        match &self.proxy {
            Some(p) => p.redacted(),
            None => "直连（不使用代理）".to_string(),
        }
    }
    pub fn describe(&self) -> String {
        format!("{} · {}", self.display(), self.source)
    }
}

#[derive(Clone, Debug, Default)]
enum Source {
    #[default]
    Direct,
    Disabled,
    Manual(ProxyEndpoint),
    Env(EnvProxies),
    Windows(WindowsProxyMap, String),
}

#[derive(Clone, Debug, Default)]
struct NamedProxy {
    name: String,
    value: String,
}

#[derive(Clone, Debug, Default)]
struct EnvProxies {
    http: Option<NamedProxy>,
    https: Option<NamedProxy>,
    all: Option<NamedProxy>,
    no_proxy: String,
}

#[derive(Clone, Debug, Default)]
pub struct Resolver {
    source: Source,
}

/// Resolve configuration from injected environment and registry values (pure, for tests).
pub fn resolve_with(
    cfg: &ProxyConfig,
    env: &dyn Fn(&str) -> Option<String>,
    windows: &dyn Fn() -> WindowsProxy,
) -> Result<Resolver, String> {
    match cfg.mode {
        ProxyMode::None => Ok(Resolver { source: Source::Disabled }),
        ProxyMode::Manual => Ok(Resolver {
            source: Source::Manual(manual_endpoint(cfg)?),
        }),
        ProxyMode::System => {
            let get = |upper: &str| -> Option<NamedProxy> {
                for name in [upper.to_string(), upper.to_ascii_lowercase()] {
                    if let Some(v) = env(&name) {
                        let v = v.trim();
                        if !v.is_empty() {
                            return Some(NamedProxy { name, value: v.to_string() });
                        }
                    }
                }
                None
            };
            let https = get("HTTPS_PROXY");
            let http = get("HTTP_PROXY");
            let all = get("ALL_PROXY");
            if https.is_some() || http.is_some() || all.is_some() {
                let no_proxy = get("NO_PROXY").map(|v| v.value).unwrap_or_default();
                // Validate all selected environment values up front so an invalid
                // proxy never silently falls back to a direct connection.
                for p in [&https, &http, &all].into_iter().flatten() {
                    parse_proxy(&p.value, true)
                        .map_err(|e| format!("环境变量 {} 配置无效：{}", p.name, e))?;
                }
                return Ok(Resolver {
                    source: Source::Env(EnvProxies { http, https, all, no_proxy }),
                });
            }
            let w = windows();
            if w.enabled && !w.server.trim().is_empty() {
                let map = parse_windows_proxy_server(&w.server);
                for p in [&map.http, &map.https, &map.all, &map.socks].into_iter().flatten() {
                    parse_proxy(p, true).map_err(|e| format!("Windows 系统代理配置无效：{}", e))?;
                }
                return Ok(Resolver { source: Source::Windows(map, w.bypass) });
            }
            Ok(Resolver { source: Source::Direct })
        }
    }
}

pub fn resolve(cfg: &ProxyConfig) -> Result<Resolver, String> {
    resolve_with(
        cfg,
        &|name| std::env::var(name).ok(),
        &read_windows_registry,
    )
}

impl Resolver {
    pub fn decide(&self, target: &Url) -> Decision {
        let https = target.scheme() != "http";
        match &self.source {
            Source::Direct => Decision::direct("未检测到系统代理"),
            Source::Disabled => Decision::direct("设置：不使用代理"),
            Source::Manual(p) => Decision {
                proxy: Some(p.clone()),
                source: "手动设置".into(),
            },
            Source::Env(e) => {
                let chosen = if https {
                    e.https.as_ref().or(e.all.as_ref())
                } else {
                    e.http.as_ref().or(e.all.as_ref())
                };
                let Some(chosen) = chosen else {
                    return Decision::direct(format!(
                        "环境变量未设置 {} 对应的代理",
                        target.scheme().to_uppercase()
                    ));
                };
                if bypass_matches(&e.no_proxy, target, false) {
                    return Decision::direct("NO_PROXY 例外列表");
                }
                Decision {
                    proxy: parse_proxy(&chosen.value, true).ok(),
                    source: format!("环境变量 {}", chosen.name),
                }
            }
            Source::Windows(map, bypass) => {
                if bypass_matches(bypass, target, true) {
                    return Decision::direct("Windows 系统代理例外列表");
                }
                let chosen = if https {
                    map.https.as_ref().or(map.all.as_ref()).or(map.socks.as_ref())
                } else {
                    map.http.as_ref().or(map.all.as_ref()).or(map.socks.as_ref())
                };
                match chosen {
                    Some(p) => Decision {
                        proxy: parse_proxy(p, true).ok(),
                        source: "Windows 系统代理".into(),
                    },
                    None => Decision::direct(format!(
                        "Windows 系统代理未设置 {} 对应的代理",
                        target.scheme().to_uppercase()
                    )),
                }
            }
        }
    }

    fn secrets(&self) -> Vec<String> {
        let mut endpoints: Vec<ProxyEndpoint> = Vec::new();
        match &self.source {
            Source::Manual(p) => endpoints.push(p.clone()),
            Source::Env(e) => {
                for p in [&e.http, &e.https, &e.all].into_iter().flatten() {
                    if let Ok(ep) = parse_proxy(&p.value, true) {
                        endpoints.push(ep);
                    }
                }
            }
            Source::Windows(m, _) => {
                for p in [&m.http, &m.https, &m.all, &m.socks].into_iter().flatten() {
                    if let Ok(ep) = parse_proxy(p, true) {
                        endpoints.push(ep);
                    }
                }
            }
            _ => {}
        }
        let mut out = Vec::new();
        for e in endpoints {
            if !e.password.is_empty() {
                out.push(e.password.clone());
                out.push(encode(&e.password));
            }
            if e.has_auth() {
                out.push(
                    base64::engine::general_purpose::STANDARD
                        .encode(format!("{}:{}", e.username, e.password)),
                );
            }
        }
        out
    }
}

fn url_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?i)\b(?:https?|socks5h?|socks4a?|socks)://[^\s"'<>（），。]+"#).unwrap())
}

fn auth_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\b(proxy-authorization\s*[:=]\s*|basic\s+)(?:basic\s+)?[A-Za-z0-9+/=_-]{4,}").unwrap())
}

/// Remove user info and query strings (GitHub download URLs carry signed tokens).
pub fn sanitize_text(text: &str) -> String {
    let out = url_regex().replace_all(text, |caps: &regex::Captures| {
        let full = &caps[0];
        let (scheme, rest) = full.split_once("://").unwrap_or(("", full));
        let end = rest.find(['/', '?', '#', ')']).unwrap_or(rest.len());
        let authority = &rest[..end];
        let tail = &rest[end..];
        let auth = match authority.rfind('@') {
            Some(i) => format!("***@{}", &authority[i + 1..]),
            None => authority.to_string(),
        };
        let tail = match tail.find(['?', '#']) {
            Some(i) => &tail[..i],
            None => tail,
        };
        format!("{}://{}{}", scheme, auth, tail)
    });
    let out = out.into_owned();
    auth_regex()
        .replace_all(&out, |caps: &regex::Captures| format!("{}***", &caps[1]))
        .into_owned()
}

fn strip_url_credentials(s: &str) -> String {
    sanitize_text(s)
}

pub fn load_config(data_dir: &Path) -> Result<ProxyConfig, String> {
    let path = data_dir.join("config.toml");
    match std::fs::read_to_string(&path) {
        Ok(text) => {
            #[derive(Deserialize)]
            struct OnlyProxy {
                #[serde(default)]
                proxy: ProxyConfig,
            }
            toml::from_str::<OnlyProxy>(&text)
                .map(|c| c.proxy)
                .map_err(|_| "读取代理配置失败：config.toml 格式无效".to_string())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(ProxyConfig::default()),
        Err(e) => Err(format!("读取代理配置失败：{}", e.kind())),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NetError {
    pub category: String,
    pub message: String,
}

impl NetError {
    fn new(category: &str, message: impl Into<String>) -> Self {
        Self { category: category.into(), message: message.into() }
    }
}

pub fn categorize(chain: &str, timeout: bool, decision: &Decision) -> NetError {
    let l = chain.to_ascii_lowercase();
    let proxied = decision.proxy.is_some();
    if l.contains("proxy authorization required")
        || l.contains("proxy authentication required")
        || l.contains("407")
            && (l.contains("proxy") || l.contains("tunnel"))
    {
        return NetError::new(
            "proxy_auth",
            "代理需要认证 (407)：请填写或检查代理用户名和密码",
        );
    }
    if timeout
        || l.contains("timed out")
        || l.contains("timeout")
        || l.contains("deadline has elapsed")
    {
        return NetError::new(
            "timeout",
            if proxied {
                "超时：通过代理连接 GitHub 超时，请检查代理地址和网络"
            } else {
                "超时：连接 GitHub 超时，当前为直连，内网环境可能需要配置代理"
            },
        );
    }
    if [
        "certificate",
        "cert_",
        "unknownissuer",
        "unknown issuer",
        "invalid peer",
        "tls handshake",
        "tls alert",
        "handshake failure",
        "received fatal alert",
        "corrupt message",
        "invalidcertificate",
    ]
    .iter()
    .any(|s| l.contains(s))
    {
        return NetError::new(
            "tls",
            "TLS 证书错误：无法验证服务器证书。企业网络若进行 HTTPS 解密，请启用「使用系统证书库」，并确认公司根证书已安装到 Windows",
        );
    }
    if [
        "dns error",
        "failed to lookup address",
        "name or service not known",
        "nodename nor servname",
        "no such host",
        "temporary failure in name resolution",
        "error resolving",
        "不知道这样的主机",
    ]
    .iter()
    .any(|s| l.contains(s))
    {
        return NetError::new(
            "dns",
            if proxied {
                "DNS 失败：无法解析代理服务器或目标主机的域名"
            } else {
                "DNS 失败：无法解析 GitHub 域名，当前为直连"
            },
        );
    }
    if proxied {
        if l.contains("tunnel error: unsuccessful") {
            return NetError::new(
                "proxy_connect",
                "无法通过代理建立连接：代理服务器拒绝了到 GitHub 的连接",
            );
        }
        return NetError::new(
            "proxy_connect",
            "无法连接代理：请检查代理地址、端口以及代理服务是否运行",
        );
    }
    NetError::new(
        "network",
        "无法连接 GitHub：当前为直连，请检查网络或配置代理",
    )
}

fn error_chain(e: &(dyn std::error::Error + 'static)) -> String {
    let mut parts = vec![e.to_string()];
    let mut cur = e.source();
    while let Some(c) = cur {
        let s = c.to_string();
        if !parts.contains(&s) {
            parts.push(s);
        }
        cur = c.source();
    }
    parts.join("：")
}

#[derive(Clone)]
pub struct UpdaterClient {
    client: reqwest::Client,
    resolver: Arc<Resolver>,
    secrets: Arc<Vec<String>>,
    data_dir: Option<std::path::PathBuf>,
    last: Arc<Mutex<Option<Decision>>>,
    routes: Arc<Mutex<Vec<String>>>,
}

impl UpdaterClient {
    pub fn new(cfg: &ProxyConfig, timeout_secs: u64, data_dir: Option<&Path>) -> Result<Self, NetError> {
        let resolver = resolve(cfg).map_err(|e| NetError::new("config", e))?;
        Self::with_resolver(resolver, cfg.use_system_certs, timeout_secs, data_dir, Vec::new())
    }

    pub fn with_resolver(
        resolver: Resolver,
        use_system_certs: bool,
        timeout_secs: u64,
        data_dir: Option<&Path>,
        extra_roots: Vec<rustls::pki_types::CertificateDer<'static>>,
    ) -> Result<Self, NetError> {
        let resolver = Arc::new(resolver);
        let r = resolver.clone();
        let proxy = reqwest::Proxy::custom(move |url| {
            r.decide(url).proxy.map(|p| p.connection_url())
        });
        // Only the updater has a system trust toggle. Keep its bundled roots in both modes.
        let mut roots = rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        if use_system_certs {
            roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
        }
        for cert in extra_roots {
            roots.add(cert).map_err(|e| NetError::new("config", e.to_string()))?;
        }
        // Use the same ring provider as reqwest's rustls-tls-native-roots feature.
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let tls = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| NetError::new("config", e.to_string()))?
            .with_root_certificates(roots)
            .with_no_client_auth();
        let client = reqwest::Client::builder()
            .use_preconfigured_tls(tls)
            .user_agent(format!("linklink/{}", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(timeout_secs))
            .connect_timeout(Duration::from_secs(timeout_secs.min(15)))
            .redirect(reqwest::redirect::Policy::none())
            .proxy(proxy)
            .build()
            .map_err(|e| NetError::new("config", format!("初始化 HTTP 客户端失败：{}", sanitize_text(&e.to_string()))))?;
        let secrets = Arc::new(resolver.secrets());
        Ok(Self {
            client,
            resolver,
            secrets,
            data_dir: data_dir.map(Path::to_path_buf),
            last: Arc::new(Mutex::new(None)),
            routes: Arc::new(Mutex::new(Vec::new())),
        })
    }

    pub fn from_dir(data_dir: &Path, timeout_secs: u64) -> Result<Self, NetError> {
        let cfg = load_config(data_dir).map_err(|e| NetError::new("config", e))?;
        Self::new(&cfg, timeout_secs, Some(data_dir))
    }

    pub fn redact(&self, text: &str) -> String {
        let mut out = sanitize_text(text);
        let mut secrets = (*self.secrets).clone();
        secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
        for s in secrets {
            if !s.is_empty() {
                out = out.replace(&s, "***");
            }
        }
        out
    }

    fn log(&self, msg: &str) {
        let msg = self.redact(msg);
        match &self.data_dir {
            Some(dir) => crate::lifecycle::log_event_in(dir, &msg),
            None => crate::lifecycle::log_event(&msg),
        }
    }

    pub fn current(&self) -> Option<Decision> {
        self.last.lock().unwrap().clone()
    }

    pub fn routes(&self) -> Vec<String> {
        self.routes.lock().unwrap().clone()
    }

    pub fn request_error(&self, e: reqwest::Error) -> NetError {
        let timeout = e.is_timeout();
        let chain = error_chain(&e);
        let decision = self.current().unwrap_or_else(|| Decision::direct(""));
        let mut err = categorize(&sanitize_text(&chain), timeout, &decision);
        let detail = self.redact(&chain);
        err.message = format!(
            "{}。当前代理：{}。详情：{}",
            err.message,
            decision.describe(),
            detail
        );
        err.message = self.redact(&err.message);
        err
    }

    pub async fn status_error(&self, resp: reqwest::Response) -> NetError {
        let status = resp.status();
        let headers = resp.headers().clone();
        let current = self.current().unwrap_or_else(|| Decision::direct(""));
        let remaining_zero = headers
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.trim() == "0")
            .unwrap_or(false);
        let retry_after = headers.contains_key("retry-after");
        let mut err = match status.as_u16() {
            407 => NetError::new(
                "proxy_auth",
                "代理需要认证 (407)：请填写或检查代理用户名和密码",
            ),
            429 => NetError::new("rate_limit", "GitHub 限流：访问频率受限，请稍后再试"),
            403 if remaining_zero || retry_after => {
                NetError::new("rate_limit", "GitHub 限流：访问频率受限，请稍后再试")
            }
            403 => {
                let body = resp.text().await.unwrap_or_default().to_ascii_lowercase();
                if body.contains("rate limit") || body.contains("abuse detection") {
                    NetError::new("rate_limit", "GitHub 限流：访问频率受限，请稍后再试")
                } else {
                    NetError::new(
                        "forbidden",
                        "访问被拒绝 (HTTP 403)：可能被企业代理或 GitHub 拦截",
                    )
                }
            }
            408 | 504 => NetError::new("timeout", format!("超时：服务器或代理返回 HTTP {}", status.as_u16())),
            502 | 503 if current.proxy.is_some() => NetError::new(
                "proxy_connect",
                format!("代理无法连接到 GitHub (HTTP {})", status.as_u16()),
            ),
            code => NetError::new("http", format!("服务器返回 HTTP {}", code)),
        };
        err.message = self.redact(&format!("{}。当前代理：{}", err.message, current.describe()));
        err
    }

    /// GET following redirects manually so every hop re-evaluates and logs its proxy.
    pub async fn get(&self, url: &str, accept: Option<&str>) -> Result<reqwest::Response, NetError> {
        let mut current = Url::parse(url)
            .map_err(|_| NetError::new("config", "更新地址无效"))?;
        for hop in 0..=10 {
            if !matches!(current.scheme(), "http" | "https") {
                return Err(NetError::new("config", "更新地址或重定向使用了不支持的协议"));
            }
            let decision = self.resolver.decide(&current);
            *self.last.lock().unwrap() = Some(decision.clone());
            let host = current.host_str().unwrap_or("").to_string();
            self.log(&format!(
                "更新代理决策：目标={} 代理={} 来源={} 重定向={}",
                host,
                decision.display(),
                decision.source,
                hop
            ));
            {
                let route = decision.describe();
                let mut routes = self.routes.lock().unwrap();
                if !routes.contains(&route) {
                    routes.push(route);
                }
            }
            let mut req = self.client.get(current.clone());
            if let Some(a) = accept {
                req = req.header("Accept", a);
            }
            let resp = req.send().await.map_err(|e| self.request_error(e))?;
            let status = resp.status();
            if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
                if let Some(loc) = resp.headers().get(reqwest::header::LOCATION) {
                    if hop == 10 {
                        return Err(NetError::new("redirect", "重定向次数过多"));
                    }
                    let loc = loc
                        .to_str()
                        .map_err(|_| NetError::new("redirect", "重定向地址无效"))?;
                    let next = current
                        .join(loc)
                        .map_err(|_| NetError::new("redirect", "重定向地址无效"))?;
                    if current.scheme() == "https" && next.scheme() != "https" {
                        return Err(NetError::new("redirect", "已拒绝从 HTTPS 降级到非加密地址的重定向"));
                    }
                    current = next;
                    continue;
                }
            }
            if !status.is_success() {
                return Err(self.status_error(resp).await);
            }
            return Ok(resp);
        }
        Err(NetError::new("redirect", "重定向次数过多"))
    }

    pub fn body_error(&self, e: reqwest::Error) -> NetError {
        self.request_error(e)
    }

    pub fn log_error(&self, context: &str, message: &str) {
        self.log(&format!("{}：{}", context, message));
    }
}

pub fn ui_error(prefix: &str, err: &NetError) -> String {
    let msg = err.message.trim_end_matches('。');
    if prefix.is_empty() {
        format!("{}。{}", msg, PROXY_SUGGESTION)
    } else {
        format!("{}：{}。{}", prefix, msg, PROXY_SUGGESTION)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProxyTestResult {
    pub ok: bool,
    pub effective_proxy: String,
    pub source: String,
    pub category: Option<String>,
    pub message: String,
    pub status: Option<u16>,
    pub elapsed_ms: u64,
}

pub async fn test_connection(cfg: &ProxyConfig, data_dir: &Path) -> ProxyTestResult {
    test_connection_url(cfg, data_dir, crate::updater::LATEST_RELEASE_API, 15).await
}

pub async fn test_connection_url(
    cfg: &ProxyConfig,
    data_dir: &Path,
    url: &str,
    timeout_secs: u64,
) -> ProxyTestResult {
    let started = Instant::now();
    let cfg_owned = cfg.clone();
    let dir = data_dir.to_path_buf();
    let built = tokio::task::spawn_blocking(move || UpdaterClient::new(&cfg_owned, timeout_secs, Some(&dir)))
        .await
        .unwrap_or_else(|_| Err(NetError::new("config", "初始化代理测试失败")));
    let client = match built {
        Ok(c) => c,
        Err(e) => {
            crate::lifecycle::log_event_in(
                data_dir,
                &format!("代理测试失败：{}", sanitize_text(&e.message)),
            );
            return ProxyTestResult {
                ok: false,
                effective_proxy: "无法确定".into(),
                source: String::new(),
                category: Some(e.category),
                message: e.message,
                status: None,
                elapsed_ms: started.elapsed().as_millis() as u64,
            };
        }
    };
    test_with_client(&client, url, timeout_secs).await
}

pub async fn test_with_client(client: &UpdaterClient, url: &str, timeout_secs: u64) -> ProxyTestResult {
    let started = Instant::now();
    let run = async {
        let resp = client.get(url, Some("application/vnd.github+json")).await?;
        let status = resp.status().as_u16();
        let body = resp.bytes().await.map_err(|e| client.body_error(e))?;
        let v: serde_json::Value = serde_json::from_slice(&body).map_err(|_| {
            NetError::new(
                "response",
                "GitHub 返回的内容不是有效的发布信息，可能被企业代理或登录页面拦截",
            )
        })?;
        match v.get("tag_name").and_then(|t| t.as_str()) {
            Some(tag) => Ok((status, tag.to_string())),
            None => Err(NetError::new(
                "response",
                "GitHub 返回的内容缺少版本信息，可能被企业代理拦截",
            )),
        }
    };
    let result = match tokio::time::timeout(Duration::from_secs(timeout_secs), run).await {
        Ok(r) => r,
        Err(_) => {
            let d = client.current().unwrap_or_else(|| Decision::direct(""));
            Err(categorize("timed out", true, &d))
        }
    };
    let decision = client.current().unwrap_or_else(|| {
        Url::parse(url)
            .map(|u| client.resolver.decide(&u))
            .unwrap_or_else(|_| Decision::direct(""))
    });
    let (ok, category, message, status) = match result {
        Ok((status, tag)) => (
            true,
            None,
            format!("连接成功，GitHub 最新版本：{}", tag),
            Some(status),
        ),
        Err(e) => (false, Some(e.category), e.message, None),
    };
    let message = client.redact(&message);
    client.log(&format!(
        "代理测试：代理={} 来源={} 结果={}",
        decision.display(),
        decision.source,
        message
    ));
    ProxyTestResult {
        ok,
        effective_proxy: if client.routes().len() > 1 {
            client.routes().join("；")
        } else {
            decision.display()
        },
        source: decision.source,
        category,
        message,
        status,
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

/// Public view: never send the saved password back to the browser.
pub fn public_view(cfg: &ProxyConfig) -> serde_json::Value {
    let normalized = normalize_config(cfg);
    let view = normalized.as_ref().unwrap_or(cfg);
    let url = match parse_proxy(&view.url, false) {
        Ok(ep) => ep.base,
        Err(_) => String::new(),
    };
    let latest = Url::parse(crate::updater::LATEST_RELEASE_API).unwrap();
    let (effective, source, error) = match resolve(cfg) {
        Ok(r) => {
            let d = r.decide(&latest);
            (d.display(), d.source, None)
        }
        Err(e) => ("无法确定".to_string(), String::new(), Some(sanitize_text(&e))),
    };
    serde_json::json!({
        "mode": cfg.mode,
        "url": url,
        "username": view.username,
        "password_set": !view.password.is_empty(),
        "use_system_certs": cfg.use_system_certs,
        "effective_proxy": effective,
        "source": source,
        "error": error,
        "windows": cfg!(windows),
    })
}

#[derive(Deserialize)]
pub struct ProxyRequest {
    pub mode: ProxyMode,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub username: String,
    /// None keeps the saved password for the same proxy and user.
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: bool,
    #[serde(default = "default_true")]
    pub use_system_certs: bool,
}

pub fn merge_request(saved: &ProxyConfig, req: ProxyRequest) -> Result<ProxyConfig, String> {
    let mut next = ProxyConfig {
        mode: req.mode,
        url: req.url,
        username: req.username,
        password: String::new(),
        use_system_certs: req.use_system_certs,
    };
    let saved_n = normalize_config(saved).unwrap_or_else(|_| saved.clone());
    let embedded = parse_proxy(&next.url, false).ok();

    // Saved URLs never contain credentials in the UI, so credentials entered in
    // the URL are new and replace the separate fields.
    if let Some(ep) = embedded.as_ref().filter(|ep| ep.has_auth()) {
        next.username = ep.username.clone();
        next.password = ep.password.clone();
        next.url = ep.base.clone();
        return normalize_config(&next);
    }

    if let Some(p) = req.password.filter(|p| !p.is_empty()) {
        next.password = p;
    } else if req.clear_password {
        next.password.clear();
    } else if let Some(ep) = embedded {
        if !ep.password.is_empty() {
            // Use the password supplied in the URL.
        } else {
            let user = if !next.username.is_empty() {
                next.username.clone()
            } else if !ep.username.is_empty() {
                ep.username.clone()
            } else {
                String::new()
            };
            if ep.base == saved_n.url && user == saved_n.username {
                next.password = saved_n.password.clone();
            }
        }
    }
    normalize_config(&next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    fn resolve_env(cfg: &ProxyConfig, pairs: &[(&str, &str)], win: WindowsProxy) -> Result<Resolver, String> {
        let map: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        resolve_with(cfg, &|k| map.get(k).cloned(), &|| win.clone())
    }

    fn win(server: &str, bypass: &str) -> WindowsProxy {
        WindowsProxy { enabled: true, server: server.into(), bypass: bypass.into() }
    }

    fn base(r: &Resolver, target: &str) -> Option<String> {
        r.decide(&u(target)).proxy.map(|p| p.base)
    }

    #[test]
    fn parses_windows_registry_proxy_forms() {
        let single = parse_windows_proxy_server("  proxy.example.com:8080 ");
        assert_eq!(single.all.as_deref(), Some("proxy.example.com:8080"));

        let per = parse_windows_proxy_server("http=one.example:80; HTTPS=two.example:8081;ftp=unused:21;socks=three.example:1080;");
        assert_eq!(per.http.as_deref(), Some("one.example:80"));
        assert_eq!(per.https.as_deref(), Some("two.example:8081"));
        assert_eq!(per.socks.as_deref(), Some("socks5://three.example:1080"));

        let cfg = ProxyConfig::default();
        let r = resolve_env(&cfg, &[], win("proxy.example.com:8080", "")).unwrap();
        assert_eq!(base(&r, "https://api.github.com").as_deref(), Some("http://proxy.example.com:8080"));

        let r = resolve_env(&cfg, &[], win("http=one.example:81;https=two.example:82", "")).unwrap();
        assert_eq!(base(&r, "http://github.com").as_deref(), Some("http://one.example:81"));
        assert_eq!(base(&r, "https://github.com").as_deref(), Some("http://two.example:82"));

        let r = resolve_env(&cfg, &[], win("socks=three.example:1080", "")).unwrap();
        assert_eq!(base(&r, "https://github.com").as_deref(), Some("socks5://three.example:1080"));

        let mut disabled = win("proxy.example.com:8080", "");
        disabled.enabled = false;
        let r = resolve_env(&cfg, &[], disabled).unwrap();
        assert_eq!(base(&r, "https://github.com"), None);
    }

    #[test]
    fn matches_bypass_lists() {
        let w = "localhost;*.corp.example;<local>;10.*;192.168.0.0/16;skip.example:8443";
        for yes in [
            "http://localhost/",
            "https://a.corp.example/",
            "http://intranet/",
            "http://10.2.3.4/",
            "http://192.168.4.5/",
            "https://skip.example:8443/",
        ] {
            assert!(bypass_matches(w, &u(yes), true), "{yes}");
        }
        for no in [
            "https://api.github.com/",
            "https://objects.githubusercontent.com/",
            "https://evilcorp.example/",
            "http://11.2.3.4/",
            "https://skip.example/",
        ] {
            assert!(!bypass_matches(w, &u(no), true), "{no}");
        }
        assert!(!bypass_matches("<local>", &u("http://10.0.0.1"), true));

        let n = "github.com, .example.org, 127.0.0.0/8, [::1], [2001:db8::1]:443";
        assert!(bypass_matches(n, &u("https://github.com"), false));
        assert!(bypass_matches(n, &u("https://API.github.com."), false));
        assert!(!bypass_matches(n, &u("https://notgithub.com"), false));
        assert!(bypass_matches(n, &u("https://a.example.org"), false));
        assert!(bypass_matches(n, &u("http://127.0.0.2:9"), false));
        assert!(bypass_matches(n, &u("http://[::1]:8"), false));
        assert!(bypass_matches(n, &u("https://[2001:db8::1]"), false));
        assert!(!bypass_matches(n, &u("http://[2001:db8::1]"), false));
        assert!(bypass_matches("*", &u("https://github.com"), false));
        assert!(!bypass_matches("", &u("https://github.com"), false));
    }

    #[test]
    fn environment_precedes_windows_and_respects_modes() {
        let cfg = ProxyConfig::default();
        let w = win("win.example:1", "");
        let r = resolve_env(&cfg, &[
            ("HTTPS_PROXY", "http://upper:1"),
            ("https_proxy", "http://lower:2"),
            ("http_proxy", "plain:3"),
            ("ALL_PROXY", "http://all:4"),
            ("NO_PROXY", "release-assets.githubusercontent.com"),
        ], w.clone()).unwrap();
        assert_eq!(base(&r, "https://api.github.com").as_deref(), Some("http://upper:1"));
        assert_eq!(base(&r, "http://github.com").as_deref(), Some("http://plain:3"));
        assert_eq!(base(&r, "https://release-assets.githubusercontent.com"), None);

        let r = resolve_env(&cfg, &[("https_proxy", "http://lower:2"), ("all_proxy", "socks5://all:4")], w.clone()).unwrap();
        assert_eq!(base(&r, "https://api.github.com").as_deref(), Some("http://lower:2"));
        assert_eq!(base(&r, "http://github.com").as_deref(), Some("socks5://all:4"));

        let r = resolve_env(&cfg, &[("HTTPS_PROXY", "  "), ("ALL_PROXY", "http://all:4")], w.clone()).unwrap();
        assert_eq!(base(&r, "https://api.github.com").as_deref(), Some("http://all:4"));

        let r = resolve_env(&cfg, &[("NO_PROXY", "*")], w.clone()).unwrap();
        assert_eq!(base(&r, "https://api.github.com").as_deref(), Some("http://win.example:1"));

        let mut manual = ProxyConfig { mode: ProxyMode::Manual, url: "http://manual:5".into(), ..Default::default() };
        let r = resolve_env(&manual, &[("HTTPS_PROXY", "http://upper:1")], w.clone()).unwrap();
        assert_eq!(base(&r, "https://api.github.com").as_deref(), Some("http://manual:5"));

        manual.mode = ProxyMode::None;
        let r = resolve_env(&manual, &[("HTTPS_PROXY", "http://upper:1")], w.clone()).unwrap();
        assert_eq!(base(&r, "https://api.github.com"), None);

        let err = resolve_env(&cfg, &[("HTTPS_PROXY", "ftp://user:secret@bad:1")], w).unwrap_err();
        assert!(err.contains("HTTPS_PROXY"));
        assert!(!err.contains("secret"));
    }

    #[test]
    fn validates_proxy_urls() {
        assert_eq!(parse_proxy("http://proxy.example:8080", false).unwrap().base, "http://proxy.example:8080");
        assert_eq!(parse_proxy("https://proxy.example", false).unwrap().base, "https://proxy.example:443");
        assert_eq!(parse_proxy("socks5h://[::1]", false).unwrap().base, "socks5h://[::1]:1080");
        assert_eq!(parse_proxy("HTTP://Proxy.Example:80/", false).unwrap().base, "http://proxy.example:80");
        assert!(parse_proxy("proxy.example:8080", false).is_err());
        assert!(parse_proxy("proxy.example:8080", true).is_ok());
        for bad in [
            "", "http://", "ftp://host:21", "http://host:0", "http://host:65536",
            "http://host:abc", "http://host:", "http://host/path", "http://host?x=1",
            "http://host#x", "http://ho st:1", "http://user:secret@", "http://[::1",
        ] {
            let e = parse_proxy(bad, false).expect_err(bad);
            assert!(!e.contains("secret"), "{bad}: {e}");
        }
    }

    #[test]
    fn supports_and_redacts_credentials() {
        let cfg = ProxyConfig {
            mode: ProxyMode::Manual,
            url: "http://alice:p%40ss%3Aword@proxy.example:8080".into(),
            ..Default::default()
        };
        let n = normalize_config(&cfg).unwrap();
        assert_eq!(n.url, "http://proxy.example:8080");
        assert_eq!(n.username, "alice");
        assert_eq!(n.password, "p@ss:word");

        let sep = ProxyConfig {
            mode: ProxyMode::Manual,
            url: "https://proxy.example:443".into(),
            username: "bob".into(),
            password: "separate-secret".into(),
            ..Default::default()
        };
        let r = resolve(&sep).unwrap();
        let d = r.decide(&u("https://api.github.com"));
        assert_eq!(d.display(), "https://***@proxy.example:443");

        let client = UpdaterClient::with_resolver(resolve(&cfg).unwrap(), false, 5, None, vec![]).unwrap();
        let basic = base64::engine::general_purpose::STANDARD.encode("alice:p@ss:word");
        let text = format!(
            "http://alice:p%40ss%3Aword@proxy.example:8080 p@ss:word Proxy-Authorization: Basic {} https://release-assets.githubusercontent.com/a?sig=signedtoken",
            basic
        );
        let red = client.redact(&text);
        for secret in ["alice", "p@ss:word", "p%40ss", basic.as_str(), "signedtoken"] {
            assert!(!red.contains(secret), "{secret} leaked in {red}");
        }
        let dbg = format!("{:?}", cfg);
        assert!(!dbg.contains("alice") && !dbg.contains("p%40ss"));
        let view = public_view(&cfg).to_string();
        assert!(!view.contains("p@ss") && !view.contains("p%40ss"));
        assert!(public_view(&cfg)["password_set"].as_bool().unwrap());

        let tmp = tempfile::tempdir().unwrap();
        let mut full = crate::config::Config::default();
        full.proxy = n.clone();
        full.proxy.password = "quote\"slash\\unicode密码".into();
        full.save(tmp.path()).unwrap();
        assert_eq!(load_config(tmp.path()).unwrap(), full.proxy);
    }

    #[test]
    fn retains_password_only_for_same_proxy() {
        let saved = ProxyConfig {
            mode: ProxyMode::Manual,
            url: "http://proxy.example:8080".into(),
            username: "alice".into(),
            password: "saved-secret".into(),
            use_system_certs: true,
        };
        let req = |url: &str, password: Option<&str>, clear: bool| ProxyRequest {
            mode: ProxyMode::Manual,
            url: url.into(),
            username: "alice".into(),
            password: password.map(str::to_string),
            clear_password: clear,
            use_system_certs: true,
        };
        assert_eq!(merge_request(&saved, req("http://proxy.example:8080", None, false)).unwrap().password, "saved-secret");
        assert_eq!(merge_request(&saved, req("http://other.example:8080", None, false)).unwrap().password, "");
        assert_eq!(merge_request(&saved, req("http://proxy.example:8080", None, true)).unwrap().password, "");
        assert_eq!(merge_request(&saved, req("http://proxy.example:8080", Some("new"), false)).unwrap().password, "new");

        let old: crate::config::Config = toml::from_str("host = \"127.0.0.1\"\n").unwrap();
        assert_eq!(old.proxy, ProxyConfig::default());
        assert!(old.proxy.use_system_certs);
    }

    #[test]
    fn categorizes_network_errors() {
        let d = Decision {
            proxy: Some(parse_proxy("http://proxy:8080", false).unwrap()),
            source: "test".into(),
        };
        assert_eq!(categorize("tunnel error: proxy authorization required", false, &d).category, "proxy_auth");
        assert_eq!(categorize("invalid peer certificate: UnknownIssuer", false, &d).category, "tls");
        assert_eq!(categorize("dns error: failed to lookup address information", false, &d).category, "dns");
        assert_eq!(categorize("operation timed out", true, &d).category, "timeout");
        assert_eq!(categorize("Connection refused", false, &d).category, "proxy_connect");
    }
}

#[cfg(test)]
mod integration_tests {
    use super::*;
    use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    const CA: &[u8] = include_bytes!("testdata/proxy-test-ca.der");
    const CERT: &[u8] = include_bytes!("testdata/proxy-test-cert.der");
    const KEY: &[u8] = include_bytes!("testdata/proxy-test-key.der");

    async fn read_head<S: AsyncRead + Unpin>(s: &mut S) -> Option<String> {
        let mut buf = Vec::new();
        let mut b = [0u8; 1];
        while !buf.ends_with(b"\r\n\r\n") {
            match s.read(&mut b).await {
                Ok(1) => buf.push(b[0]),
                _ => return None,
            }
            if buf.len() > 32768 {
                return None;
            }
        }
        String::from_utf8(buf).ok()
    }

    async fn respond<S: AsyncWriteExt + Unpin>(s: &mut S, status: &str, extra: &str, body: &str) {
        let msg = format!(
            "HTTP/1.1 {}\r\nContent-Length: {}\r\nConnection: close\r\n{}\r\n{}",
            status,
            body.len(),
            extra,
            body
        );
        let _ = s.write_all(msg.as_bytes()).await;
        let _ = s.shutdown().await;
    }

    struct Fixture {
        proxy_port: u16,
        records: Arc<Mutex<Vec<String>>>,
        origin_records: Arc<Mutex<Vec<String>>>,
        direct_port: u16,
        tasks: Vec<tokio::task::JoinHandle<()>>,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            for t in &self.tasks {
                t.abort();
            }
        }
    }

    async fn fixture(auth: Option<(&'static str, &'static str)>) -> Fixture {
        #[allow(deprecated)]
        let server_cfg = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![rustls::pki_types::CertificateDer::from(CERT.to_vec())],
                rustls::pki_types::PrivateKeyDer::Pkcs8(KEY.to_vec().into()),
            )
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(server_cfg));

        let origin = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin_addr = origin.local_addr().unwrap();
        let origin_records = Arc::new(Mutex::new(Vec::new()));
        let orec = origin_records.clone();
        let origin_task = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = origin.accept().await else { break };
                let acceptor = acceptor.clone();
                let orec = orec.clone();
                tokio::spawn(async move {
                    let Ok(mut tls) = acceptor.accept(stream).await else { return };
                    let Some(req) = read_head(&mut tls).await else { return };
                    orec.lock().unwrap().push(req.clone());
                    let path = req.split_whitespace().nth(1).unwrap_or("/");
                    match path {
                        "/asset" => respond(&mut tls, "302 Found", "Location: https://release-assets.githubusercontent.com/blob?sig=secret-signature\r\n", "").await,
                        "/sums" => respond(&mut tls, "302 Found", "Location: https://objects.githubusercontent.com/SHA256SUMS.txt?sig=secret-signature\r\n", "").await,
                        "/blob?sig=secret-signature" => respond(&mut tls, "200 OK", "", "binary").await,
                        "/SHA256SUMS.txt?sig=secret-signature" => respond(&mut tls, "200 OK", "", "checksums").await,
                        "/limited" => respond(&mut tls, "403 Forbidden", "X-RateLimit-Remaining: 0\r\n", "rate limited").await,
                        "/too-many" => respond(&mut tls, "429 Too Many Requests", "", "").await,
                        "/loop" => respond(&mut tls, "302 Found", "Location: /loop\r\n", "").await,
                        _ => respond(&mut tls, "200 OK", "Content-Type: application/json\r\n", r#"{"tag_name":"v9.9.9","assets":[]}"#).await,
                    }
                });
            }
        });

        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = proxy.local_addr().unwrap().port();
        let records = Arc::new(Mutex::new(Vec::new()));
        let rec = records.clone();
        let proxy_task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = proxy.accept().await else { break };
                let rec = rec.clone();
                tokio::spawn(async move {
                    let Some(req) = read_head(&mut stream).await else { return };
                    rec.lock().unwrap().push(req.clone());
                    if let Some((user, pass)) = auth {
                        let expected = format!(
                            "basic {}",
                            base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", user, pass))
                        );
                        let got = req.lines().find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            if k.eq_ignore_ascii_case("proxy-authorization") {
                                Some(v.trim().to_string())
                            } else {
                                None
                            }
                        });
                        let ok = got.map(|g| {
                            let (scheme, value) = g.split_once(' ').unwrap_or(("", ""));
                            format!("{} {}", scheme.to_ascii_lowercase(), value) == expected
                        }).unwrap_or(false);
                        if !ok {
                            respond(&mut stream, "407 Proxy Authentication Required", "Proxy-Authenticate: Basic realm=\"test\"\r\n", "").await;
                            return;
                        }
                    }
                    if req.starts_with("CONNECT ") {
                        let Ok(mut upstream) = TcpStream::connect(origin_addr).await else { return };
                        let _ = stream.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await;
                        let _ = tokio::io::copy_bidirectional(&mut stream, &mut upstream).await;
                    } else {
                        respond(&mut stream, "407 Proxy Authentication Required", "Proxy-Authenticate: Basic realm=\"test\"\r\n", "").await;
                    }
                });
            }
        });

        let direct = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let direct_port = direct.local_addr().unwrap().port();
        let direct_task = tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = direct.accept().await else { break };
                tokio::spawn(async move {
                    if read_head(&mut s).await.is_some() {
                        respond(&mut s, "200 OK", "", "direct").await;
                    }
                });
            }
        });

        Fixture { proxy_port, records, origin_records, direct_port, tasks: vec![origin_task, proxy_task, direct_task] }
    }

    fn client(cfg: &ProxyConfig, dir: &Path, trust: bool, timeout: u64) -> UpdaterClient {
        let roots = if trust {
            vec![rustls::pki_types::CertificateDer::from(CA)]
        } else {
            vec![]
        };
        UpdaterClient::with_resolver(resolve(cfg).unwrap(), false, timeout, Some(dir), roots).unwrap()
    }

    fn manual(port: u16) -> ProxyConfig {
        ProxyConfig {
            mode: ProxyMode::Manual,
            url: format!("http://127.0.0.1:{}", port),
            use_system_certs: false,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn connect_proxy_without_auth_follows_redirects() {
        let f = fixture(None).await;
        let tmp = tempfile::tempdir().unwrap();
        let c = client(&manual(f.proxy_port), tmp.path(), true, 10);

        let t = test_with_client(&c, "https://github.test/releases/latest", 10).await;
        assert!(t.ok, "{:?}", t);
        assert!(t.message.contains("v9.9.9"));
        assert_eq!(t.effective_proxy, format!("http://127.0.0.1:{}", f.proxy_port));

        let asset = c.get("https://github.test/asset", None).await.unwrap();
        assert_eq!(asset.text().await.unwrap(), "binary");
        let sums = c.get("https://github.test/sums", None).await.unwrap();
        assert_eq!(sums.text().await.unwrap(), "checksums");

        let records = f.records.lock().unwrap().clone();
        for host in ["github.test", "release-assets.githubusercontent.com", "objects.githubusercontent.com"] {
            assert!(records.iter().any(|r| r.starts_with(&format!("CONNECT {}:443 ", host))), "{host}: {records:?}");
        }
        assert!(records.iter().all(|r| !r.to_ascii_lowercase().contains("proxy-authorization")));
        let log = std::fs::read_to_string(tmp.path().join("logs/linklink.log")).unwrap();
        assert!(log.contains("release-assets.githubusercontent.com"));
        assert!(!log.contains("secret-signature"));

        let limited = c.get("https://github.test/limited", None).await.unwrap_err();
        assert_eq!(limited.category, "rate_limit");
        let limited = c.get("https://github.test/too-many", None).await.unwrap_err();
        assert_eq!(limited.category, "rate_limit");
        let looped = c.get("https://github.test/loop", None).await.unwrap_err();
        assert_eq!(looped.category, "redirect");
    }

    #[tokio::test]
    async fn connect_proxy_with_basic_auth() {
        let f = fixture(Some(("alice", "p@ss:word"))).await;
        let tmp = tempfile::tempdir().unwrap();

        let missing = client(&manual(f.proxy_port), tmp.path(), true, 10);
        let t = test_with_client(&missing, "https://github.test/latest", 10).await;
        assert!(!t.ok);
        assert_eq!(t.category.as_deref(), Some("proxy_auth"), "{:?}", t);
        assert!(t.message.contains("407"));

        let mut wrong = manual(f.proxy_port);
        wrong.username = "alice".into();
        wrong.password = "wrong-password".into();
        let t = test_with_client(&client(&wrong, tmp.path(), true, 10), "https://github.test/latest", 10).await;
        assert_eq!(t.category.as_deref(), Some("proxy_auth"), "{:?}", t);
        assert!(!t.message.contains("wrong-password"));

        let mut separate = manual(f.proxy_port);
        separate.username = "alice".into();
        separate.password = "p@ss:word".into();
        let c = client(&separate, tmp.path(), true, 10);
        let t = test_with_client(&c, "https://github.test/latest", 10).await;
        assert!(t.ok, "{:?}", t);
        assert_eq!(t.effective_proxy, format!("http://***@127.0.0.1:{}", f.proxy_port));

        let mut embedded = manual(f.proxy_port);
        embedded.url = format!("http://alice:p%40ss%3Aword@127.0.0.1:{}", f.proxy_port);
        let c = client(&embedded, tmp.path(), true, 10);
        let asset = c.get("https://github.test/asset", None).await.unwrap();
        assert_eq!(asset.text().await.unwrap(), "binary");

        // Proxy credentials must not be forwarded to the destination server.
        assert!(f.origin_records.lock().unwrap().iter().all(|r| !r.to_ascii_lowercase().contains("authorization")));

        let plain = c.get("http://github.test/plain", None).await.unwrap_err();
        assert_eq!(plain.category, "proxy_auth");

        let log = std::fs::read_to_string(tmp.path().join("logs/linklink.log")).unwrap();
        for secret in ["p@ss:word", "p%40ss", "wrong-password", "alice"] {
            assert!(!log.contains(secret), "{secret} leaked: {log}");
        }
    }

    #[tokio::test]
    async fn reports_tls_connection_dns_and_timeout_errors() {
        let f = fixture(None).await;
        let tmp = tempfile::tempdir().unwrap();

        let untrusted = client(&manual(f.proxy_port), tmp.path(), false, 10);
        let t = test_with_client(&untrusted, "https://github.test/latest", 10).await;
        assert_eq!(t.category.as_deref(), Some("tls"), "{:?}", t);

        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed = l.local_addr().unwrap().port();
        drop(l);
        let refused = client(&manual(closed), tmp.path(), true, 10);
        let t = test_with_client(&refused, "https://github.test/latest", 10).await;
        assert_eq!(t.category.as_deref(), Some("proxy_connect"), "{:?}", t);

        let hang = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let hang_port = hang.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((s, _)) = hang.accept().await {
                held.push(s);
            }
        });
        let t = test_with_client(&client(&manual(hang_port), tmp.path(), true, 1), "https://github.test/latest", 1).await;
        assert_eq!(t.category.as_deref(), Some("timeout"), "{:?}", t);
        task.abort();
    }

    #[tokio::test]
    async fn direct_mode_and_system_bypass_do_not_use_proxy() {
        let f = fixture(None).await;
        let tmp = tempfile::tempdir().unwrap();
        let url = format!("http://127.0.0.1:{}/", f.direct_port);

        let cfg = ProxyConfig { mode: ProxyMode::None, ..Default::default() };
        let c = client(&cfg, tmp.path(), true, 5);
        assert_eq!(c.get(&url, None).await.unwrap().text().await.unwrap(), "direct");

        let proxy = format!("http://127.0.0.1:{}", f.proxy_port);
        let resolver = resolve_with(
            &ProxyConfig::default(),
            &|k| match k {
                "HTTP_PROXY" => Some(proxy.clone()),
                "NO_PROXY" => Some("127.0.0.1".into()),
                _ => None,
            },
            &WindowsProxy::default,
        ).unwrap();
        let c = UpdaterClient::with_resolver(resolver, false, 5, Some(tmp.path()), vec![]).unwrap();
        assert_eq!(c.get(&url, None).await.unwrap().text().await.unwrap(), "direct");
        assert!(f.records.lock().unwrap().is_empty());
    }
}
