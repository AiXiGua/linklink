//! Cross-platform helpers for locating other tools' data directories.
//!
//! On Windows `dirs::home_dir()` returns the profile known-folder and ignores a
//! redirected `%USERPROFILE%`, while Node-based tools (and Grok Build itself)
//! resolve the home directory from `%USERPROFILE%`. We therefore probe every
//! plausible home / data root instead of trusting a single resolver.

use std::path::{Path, PathBuf};

fn push_unique(out: &mut Vec<PathBuf>, p: PathBuf) {
    if p.as_os_str().is_empty() {
        return;
    }
    if !out.iter().any(|x| same_path(x, &p)) {
        out.push(p);
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.to_string_lossy().trim().is_empty())
        .map(PathBuf::from)
}

/// All plausible user home directories, most authoritative first.
pub fn home_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if cfg!(windows) {
        if let Some(p) = env_path("USERPROFILE") {
            push_unique(&mut out, p);
        }
        if let (Some(drive), Some(path)) = (env_path("HOMEDRIVE"), env_path("HOMEPATH")) {
            let mut s = drive.into_os_string();
            s.push(path.as_os_str());
            push_unique(&mut out, PathBuf::from(s));
        }
    }
    if let Some(p) = env_path("HOME") {
        push_unique(&mut out, p);
    }
    if let Some(p) = dirs::home_dir() {
        push_unique(&mut out, p);
    }
    out
}

pub fn env_dir(name: &str) -> Option<PathBuf> {
    env_path(name)
}

/// Home directories that live inside WSL distributions, reachable from a
/// native Windows process through `\\wsl$\<distro>\home\<user>` (or
/// `\\wsl.localhost\...`). Empty on non-Windows or when WSL is absent.
pub fn wsl_home_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if !cfg!(windows) {
        return out;
    }
    for prefix in [r"\\wsl$", r"\\wsl.localhost"] {
        let Ok(distros) = std::fs::read_dir(prefix) else {
            continue;
        };
        for distro in distros.flatten() {
            let home_root = distro.path().join("home");
            if let Ok(users) = std::fs::read_dir(&home_root) {
                for user in users.flatten() {
                    if user.path().is_dir() {
                        push_unique(&mut out, user.path());
                    }
                }
            }
            let root_home = distro.path().join("root");
            if root_home.is_dir() {
                push_unique(&mut out, root_home);
            }
        }
        if !out.is_empty() {
            break;
        }
    }
    out
}

pub fn display_list(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join("；")
}

/// Strip surrounding quotes a user may paste along with a path.
pub fn clean_user_path(raw: &str) -> PathBuf {
    let t = raw.trim().trim_matches(|c| c == '"' || c == '\'');
    let mut p = PathBuf::from(t);
    if let Some(rest) = t.strip_prefix("~/") {
        if let Some(home) = home_candidates().into_iter().next() {
            p = home.join(rest);
        }
    } else if t == "~" {
        if let Some(home) = home_candidates().into_iter().next() {
            p = home;
        }
    }
    p
}
