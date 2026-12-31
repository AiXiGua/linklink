//! Startup / self-update lifecycle helpers: launch flags, waiting for the old
//! process, single-instance hand-off decisions and file logging.
//!
//! Everything here is platform independent except the Windows process probe,
//! so the logic can be unit- and integration-tested on Linux.

use std::io::Write;
#[cfg(target_os = "linux")]
use std::path::Path;
use std::path::PathBuf;
use std::time::{Duration, Instant};

pub const AFTER_UPDATE_FLAG: &str = "--after-update";
pub const WAIT_PID_FLAG: &str = "--wait-pid";

/// How long a process launched by the updater waits for the old one to exit.
pub const AFTER_UPDATE_WAIT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LaunchFlags {
    /// Started by the previous version's updater.
    pub after_update: bool,
    /// PID of the previous version's process (only meaningful with after_update).
    pub wait_pid: Option<u32>,
}

/// Parse `--after-update` and `--wait-pid <pid>` / `--wait-pid=<pid>` from the
/// raw argument list (including argv[0]). Unknown arguments are ignored.
pub fn parse_launch_flags<I, S>(args: I) -> LaunchFlags
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut flags = LaunchFlags::default();
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        let arg = arg.as_ref();
        if arg == AFTER_UPDATE_FLAG {
            flags.after_update = true;
        } else if let Some(v) = arg.strip_prefix("--wait-pid=") {
            flags.wait_pid = v.trim().parse::<u32>().ok().filter(|p| *p != 0);
        } else if arg == WAIT_PID_FLAG {
            if let Some(v) = iter.next() {
                flags.wait_pid = v.as_ref().trim().parse::<u32>().ok().filter(|p| *p != 0);
            }
        }
    }
    if flags.wait_pid.is_some() {
        // A wait-pid only ever comes from the updater.
        flags.after_update = true;
    }
    flags
}

/// Arguments to forward to the relaunched process, with any stale update flags removed.
pub fn relaunch_args<I, S>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out = Vec::new();
    let mut skip_next = false;
    for arg in args {
        let a = arg.as_ref();
        if skip_next {
            skip_next = false;
            continue;
        }
        if a == AFTER_UPDATE_FLAG || a.starts_with("--wait-pid=") {
            continue;
        }
        if a == WAIT_PID_FLAG {
            skip_next = true;
            continue;
        }
        out.push(a.to_string());
    }
    out
}

/// Whether a process with this PID is still running.
pub fn pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
            PROCESS_SYNCHRONIZE,
        };
        unsafe {
            let h = OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                // ERROR_INVALID_PARAMETER => no such process. Access denied => assume alive.
                return windows_sys::Win32::Foundation::GetLastError()
                    != windows_sys::Win32::Foundation::ERROR_INVALID_PARAMETER;
            }
            let waited = WaitForSingleObject(h, 0);
            let mut code: u32 = 0;
            let got_code = GetExitCodeProcess(h, &mut code) != 0;
            CloseHandle(h);
            if waited != WAIT_TIMEOUT {
                return false;
            }
            !(got_code && code != 259)
        }
    }
    #[cfg(target_os = "linux")]
    {
        match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
            Ok(stat) => {
                // state char follows the ")" of comm
                let state = stat
                    .rsplit_once(')')
                    .and_then(|(_, rest)| rest.trim_start().chars().next());
                !matches!(state, Some('Z') | Some('X'))
            }
            Err(_) => Path::new(&format!("/proc/{pid}")).exists(),
        }
    }
    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

/// Poll until `pid` exits or `timeout` elapses. Returns true if it exited.
pub fn wait_for_pid_exit(pid: u32, timeout: Duration, poll: Duration) -> bool {
    let start = Instant::now();
    loop {
        if !pid_alive(pid) {
            return true;
        }
        if start.elapsed() >= timeout {
            return false;
        }
        std::thread::sleep(poll);
    }
}

/// Result of trying to become the single desktop instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum InstanceDecision {
    /// We own the lock; continue starting.
    Acquired,
    /// Another live instance owns the lock and answered the focus request; exit quietly.
    OtherInstanceAlive,
    /// The lock is held but nobody answers; keep waiting.
    KeepWaiting,
    /// The lock stayed held by an unresponsive owner past the deadline; start anyway.
    TakeOver,
}

/// Decide what to do on one attempt of the single-instance acquisition loop.
///
/// * `lock_acquired`: this attempt got the lock.
/// * `owner_responded`: the existing instance answered `/api/health`.
/// * `elapsed`/`deadline`: time spent waiting so far and the give-up deadline.
/// * `unresponsive_grace`: in a normal launch, a lock holder that does not answer
///   health is given this long (it may still be starting up) before we take over.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn decide_instance(
    lock_acquired: bool,
    owner_responded: bool,
    elapsed: Duration,
    deadline: Duration,
    unresponsive_grace: Duration,
    after_update: bool,
) -> InstanceDecision {
    if lock_acquired {
        return InstanceDecision::Acquired;
    }
    if owner_responded && !after_update {
        return InstanceDecision::OtherInstanceAlive;
    }
    let limit = if after_update {
        deadline
    } else {
        deadline.min(unresponsive_grace.max(Duration::from_millis(1)))
    };
    if elapsed >= limit || elapsed >= deadline {
        InstanceDecision::TakeOver
    } else {
        InstanceDecision::KeepWaiting
    }
}

pub fn log_path() -> PathBuf {
    crate::config::Config::data_dir().join("logs").join("linklink.log")
}

/// Append one line to ~/.linklink/logs/linklink.log (best effort, rotates at ~2 MB).
pub fn log_event(msg: &str) {
    log_event_in(&crate::config::Config::data_dir(), msg)
}

pub fn log_event_in(data_dir: &std::path::Path, msg: &str) {
    let path = data_dir.join("logs").join("linklink.log");
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if std::fs::metadata(&path).map(|m| m.len() > 2 * 1024 * 1024).unwrap_or(false) {
        let old = path.with_extension("log.1");
        let _ = std::fs::rename(&path, &old);
    }
    let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{ts} [pid {}] {msg}", std::process::id());
    }
}

/// Human readable log location for error messages.
pub fn log_path_display() -> String {
    let p = log_path();
    let s = p.display().to_string();
    if let Some(home) = dirs::home_dir() {
        if let Ok(rest) = p.strip_prefix(&home) {
            return format!("~/{}", rest.display());
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_after_update_flags() {
        let f = parse_launch_flags(["linklink.exe", "--after-update", "--wait-pid", "4321"]);
        assert_eq!(f, LaunchFlags { after_update: true, wait_pid: Some(4321) });
        let f = parse_launch_flags(["linklink.exe", "--wait-pid=77"]);
        assert_eq!(f, LaunchFlags { after_update: true, wait_pid: Some(77) });
        let f = parse_launch_flags(["linklink.exe"]);
        assert_eq!(f, LaunchFlags::default());
        let f = parse_launch_flags(["linklink.exe", "--after-update", "--wait-pid", "abc"]);
        assert_eq!(f, LaunchFlags { after_update: true, wait_pid: None });
        let f = parse_launch_flags(["linklink.exe", "--wait-pid"]);
        assert_eq!(f.wait_pid, None);
    }

    #[test]
    fn relaunch_args_strip_stale_update_flags() {
        let a = relaunch_args(["--after-update", "--wait-pid", "12", "serve", "--port", "4000"]);
        assert_eq!(a, vec!["serve", "--port", "4000"]);
        let a = relaunch_args(["--wait-pid=9", "serve"]);
        assert_eq!(a, vec!["serve"]);
    }

    #[test]
    fn waits_for_child_exit_and_times_out_for_live_process() {
        #[cfg(windows)]
        let mut child = std::process::Command::new("python")
            .args(["-c", "import time; time.sleep(0.6)"]).spawn().unwrap();
        #[cfg(not(windows))]
        let mut child = std::process::Command::new("sleep").arg("0.6").spawn().unwrap();
        let pid = child.id();
        assert!(pid_alive(pid));
        assert!(!wait_for_pid_exit(pid, Duration::from_millis(150), Duration::from_millis(20)));
        assert!(wait_for_pid_exit(pid, Duration::from_secs(5), Duration::from_millis(20)));
        let _ = child.wait();
        assert!(!pid_alive(pid));
        assert!(!pid_alive(0));
    }

    #[test]
    fn instance_decisions() {
        let d = Duration::from_secs;
        assert_eq!(decide_instance(true, false, d(0), d(15), d(6), false), InstanceDecision::Acquired);
        // normal launch, live other instance -> focus it and quit
        assert_eq!(decide_instance(false, true, d(0), d(15), d(6), false), InstanceDecision::OtherInstanceAlive);
        // normal launch, unresponsive holder -> wait, then take over
        assert_eq!(decide_instance(false, false, d(1), d(15), d(6), false), InstanceDecision::KeepWaiting);
        assert_eq!(decide_instance(false, false, d(6), d(15), d(6), false), InstanceDecision::TakeOver);
        // after update: even a responding holder is the dying old process -> wait
        assert_eq!(decide_instance(false, true, d(2), d(15), d(6), true), InstanceDecision::KeepWaiting);
        assert_eq!(decide_instance(false, true, d(15), d(15), d(6), true), InstanceDecision::TakeOver);
    }

    /// Integration: simulates the updater hand-off. The "old" process holds an
    /// exclusive file lock (stand-in for the Windows named mutex / redb lock) and a
    /// listening port, then exits. The "new" process waits for the old pid and
    /// retries until both are free.
    #[cfg(target_os = "linux")]
    #[test]
    fn handoff_waits_for_old_process_then_takes_lock_and_port() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("instance.lock");
        let port_file = dir.path().join("port");
        // Old process: a child that locks the file, binds a port, writes the port, sleeps, exits.
        let script = format!(
            "import fcntl,socket,time,sys\nf=open({lock:?},'w')\nfcntl.flock(f,fcntl.LOCK_EX)\ns=socket.socket()\ns.bind(('127.0.0.1',0))\ns.listen()\nopen({pf:?},'w').write(str(s.getsockname()[1]))\ntime.sleep(1.2)\n",
            lock = lock_path.to_string_lossy(),
            pf = port_file.to_string_lossy()
        );
        let mut old = std::process::Command::new("python3").args(["-c", &script]).spawn().unwrap();
        let start = Instant::now();
        while !port_file.exists() || std::fs::read_to_string(&port_file).unwrap_or_default().is_empty() {
            assert!(start.elapsed() < Duration::from_secs(10), "old process did not start");
            std::thread::sleep(Duration::from_millis(20));
        }
        let port: u16 = std::fs::read_to_string(&port_file).unwrap().trim().parse().unwrap();

        // While old is alive, lock and port are busy.
        let probe = std::fs::OpenOptions::new().write(true).open(&lock_path).unwrap();
        assert!(probe.try_lock().is_err());
        assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_err());
        drop(probe);

        // New process behaviour: wait for old pid (flags parsed like the real CLI).
        let flags = parse_launch_flags(["linklink", "--after-update", "--wait-pid", &old.id().to_string()]);
        assert!(flags.after_update);
        assert!(wait_for_pid_exit(flags.wait_pid.unwrap(), AFTER_UPDATE_WAIT, Duration::from_millis(50)));
        let _ = old.wait();

        // Retry lock + bind with backoff.
        let mut acquired = false;
        for _ in 0..50 {
            let f = std::fs::OpenOptions::new().write(true).open(&lock_path).unwrap();
            if f.try_lock().is_ok() && std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
                acquired = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(acquired, "lock/port not handed off after old process exit");
    }
}

/// Desktop watchdog decision: declare the backend offline only after repeated
/// failed probes that span at least min_span. A single slow response must not
/// replace the UI.
#[derive(Debug, Clone)]
pub struct OfflineDetector {
    down: bool,
    misses: u32,
    first_fail: Option<Instant>,
    min_misses: u32,
    min_span: Duration,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HealthTransition {
    None,
    WentDown,
    Recovered,
}

impl OfflineDetector {
    pub fn new(min_misses: u32, min_span: Duration) -> Self {
        Self {
            down: false,
            misses: 0,
            first_fail: None,
            min_misses: min_misses.max(1),
            min_span,
        }
    }

    pub fn is_down(&self) -> bool {
        self.down
    }

    pub fn observe(&mut self, ok: bool, now: Instant) -> HealthTransition {
        if ok {
            self.misses = 0;
            self.first_fail = None;
            if self.down {
                self.down = false;
                return HealthTransition::Recovered;
            }
            return HealthTransition::None;
        }
        self.misses = self.misses.saturating_add(1);
        let since = *self.first_fail.get_or_insert(now);
        if !self.down
            && self.misses >= self.min_misses
            && now.saturating_duration_since(since) >= self.min_span
        {
            self.down = true;
            return HealthTransition::WentDown;
        }
        HealthTransition::None
    }
}

/// Show the empty-library import prompt only after the graph has loaded
/// successfully and is actually empty. Unknown or still-loading stats must not
/// open it, and a reload must not treat the initial empty graph as no data.
pub fn should_show_empty_import_prompt(
    graph_loaded: bool,
    node_count: usize,
    demo: bool,
    filtered: bool,
) -> bool {
    graph_loaded && node_count == 0 && !demo && !filtered
}

#[cfg(test)]
mod offline_tests {
    use super::*;

    #[test]
    fn offline_requires_repeated_failures_over_span() {
        let start = Instant::now();
        let mut short = OfflineDetector::new(3, Duration::from_secs(9));
        assert_eq!(short.observe(false, start), HealthTransition::None);
        assert_eq!(short.observe(false, start + Duration::from_secs(1)), HealthTransition::None);
        assert_eq!(short.observe(false, start + Duration::from_secs(2)), HealthTransition::None);
        assert!(!short.is_down());
        assert_eq!(
            short.observe(false, start + Duration::from_secs(9)),
            HealthTransition::WentDown
        );
        assert!(short.is_down());
        assert_eq!(
            short.observe(true, start + Duration::from_secs(10)),
            HealthTransition::Recovered
        );
        assert!(!short.is_down());
    }

    #[test]
    fn success_resets_failure_streak() {
        let start = Instant::now();
        let mut d = OfflineDetector::new(3, Duration::from_secs(9));
        assert_eq!(d.observe(false, start), HealthTransition::None);
        assert_eq!(d.observe(false, start + Duration::from_secs(5)), HealthTransition::None);
        assert_eq!(d.observe(true, start + Duration::from_secs(6)), HealthTransition::None);
        assert_eq!(d.observe(false, start + Duration::from_secs(12)), HealthTransition::None);
        assert_eq!(d.observe(false, start + Duration::from_secs(16)), HealthTransition::None);
        assert!(!d.is_down());
        assert_eq!(
            d.observe(false, start + Duration::from_secs(21)),
            HealthTransition::WentDown
        );
    }

    #[test]
    fn empty_import_prompt_waits_for_loaded_graph() {
        assert!(!should_show_empty_import_prompt(false, 0, false, false));
        assert!(should_show_empty_import_prompt(true, 0, false, false));
        assert!(!should_show_empty_import_prompt(true, 3, false, false));
        assert!(!should_show_empty_import_prompt(true, 0, true, false));
        assert!(!should_show_empty_import_prompt(true, 0, false, true));
    }
}
