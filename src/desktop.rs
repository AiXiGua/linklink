#![cfg(windows)]

use crate::config::Config;
use std::path::PathBuf;
use std::time::Duration;
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use tray_icon::menu::{Menu, MenuEvent, MenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
use windows_sys::Win32::System::Threading::{
    CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE,
    INFINITE,
};
use wry::{WebContext, WebViewBuilder};

const MUTEX_NAME: &str = "Local\\LinkLinkDesktopWindowMutex\0";
const FOCUS_EVENT_NAME: &str = "Local\\LinkLinkFocusWindowEvent\0";

#[derive(Debug)]
enum UserEvent {
    FocusWindow,
    TrayOpen,
    TrayQuit,
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn acquire_window_singleton() -> Option<isize> {
    unsafe {
        let name = to_wide(MUTEX_NAME);
        let handle = CreateMutexW(std::ptr::null(), 1, name.as_ptr());
        if handle.is_null() {
            return Some(0);
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let ev_name = to_wide(FOCUS_EVENT_NAME);
            let ev = OpenEventW(EVENT_MODIFY_STATE, 0, ev_name.as_ptr());
            if !ev.is_null() {
                SetEvent(ev);
                CloseHandle(ev);
            }
            CloseHandle(handle);
            return None;
        }
        Some(handle as isize)
    }
}

fn create_tray_icon_rgba() -> Icon {
    if let Some((rgba, w, h)) = crate::app_icon::icon_rgba(32) {
        if let Ok(icon) = Icon::from_rgba(rgba, w, h) {
            return icon;
        }
    }
    fallback_tray_icon_rgba()
}

fn fallback_tray_icon_rgba() -> Icon {
    let size = 32usize;
    let mut rgba = vec![0u8; size * size * 4];
    for y in 0..size {
        for x in 0..size {
            let idx = (y * size + x) * 4;
            let fx = x as f32 + 0.5;
            let fy = y as f32 + 0.5;

            let dx = (fx - 16.0).abs() - 10.0;
            let dy = (fy - 16.0).abs() - 10.0;
            let outside = (dx.max(0.0).hypot(dy.max(0.0))) - 5.0;
            if outside <= 0.0 {
                let t = (fx + fy) / 64.0;
                rgba[idx] = (238.0 * (1.0 - t) + 224.0 * t) as u8;
                rgba[idx + 1] = (242.0 * (1.0 - t) + 242.0 * t) as u8;
                rgba[idx + 2] = 255;
                rgba[idx + 3] = 255;
            }

            let lx = 22.0 - 10.0;
            let ly = 11.0 - 21.0;
            let proj =
                (((fx - 10.0) * lx + (fy - 21.0) * ly) / (lx * lx + ly * ly)).clamp(0.0, 1.0);
            let px = 10.0 + proj * lx;
            let py = 21.0 + proj * ly;
            if (fx - px).hypot(fy - py) <= 1.7 {
                rgba[idx] = 99;
                rgba[idx + 1] = 102;
                rgba[idx + 2] = 241;
                rgba[idx + 3] = 255;
            }

            if (fx - 10.0).hypot(fy - 21.0) <= 4.4 {
                rgba[idx] = 79;
                rgba[idx + 1] = 70;
                rgba[idx + 2] = 229;
                rgba[idx + 3] = 255;
            }
            if (fx - 22.0).hypot(fy - 11.0) <= 4.4 {
                rgba[idx] = 13;
                rgba[idx + 1] = 148;
                rgba[idx + 2] = 136;
                rgba[idx + 3] = 255;
            }
            if (fx - 22.0).hypot(fy - 22.0) <= 3.0 {
                rgba[idx] = 217;
                rgba[idx + 1] = 119;
                rgba[idx + 2] = 6;
                rgba[idx + 3] = 255;
            }
        }
    }
    Icon::from_rgba(rgba, size as u32, size as u32).expect("valid tray icon")
}

fn is_server_alive(base_url: &str) -> bool {
    let url = format!("{}/api/health", base_url);
    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(_) => return false,
    };
    rt.block_on(async {
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(450))
            .build()
            .ok()?;
        let resp = client.get(&url).send().await.ok()?;
        if resp.status().is_success() {
            Some(())
        } else {
            None
        }
    })
    .is_some()
}

fn open_in_browser(url: &str) {
    let _ = std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn();
}

pub fn run_desktop_app(port_override: Option<u16>) {
    let Some(_singleton_guard) = acquire_window_singleton() else {
        return;
    };

    let data_dir = Config::data_dir();
    let _ = Config::ensure_default_config_file(&data_dir);
    let mut config = Config::load(&data_dir);
    if let Some(p) = port_override {
        config.port = p;
    }
    let base_url = config.base_url();

    if !is_server_alive(&base_url) {
        let p_override = port_override;
        std::thread::spawn(move || {
            let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
            rt.block_on(async move {
                crate::run_serve_internal(p_override, false).await;
            });
        });

        for _ in 0..40 {
            if is_server_alive(&base_url) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy_focus = event_loop.create_proxy();

    std::thread::spawn(move || unsafe {
        let ev_name = to_wide(FOCUS_EVENT_NAME);
        let ev = CreateEventW(std::ptr::null(), 0, 0, ev_name.as_ptr());
        if ev.is_null() {
            return;
        }
        loop {
            WaitForSingleObject(ev, INFINITE);
            let _ = proxy_focus.send_event(UserEvent::FocusWindow);
        }
    });

    let tray_menu = Menu::new();
    let open_item = MenuItem::new("打开", true, None);
    let quit_item = MenuItem::new("退出", true, None);
    let open_id = open_item.id().clone();
    let quit_id = quit_item.id().clone();
    let _ = tray_menu.append(&open_item);
    let _ = tray_menu.append(&quit_item);

    let _tray = TrayIconBuilder::new()
        .with_menu(Box::new(tray_menu))
        .with_tooltip("连连看 (linklink) — 本地 Agent 记忆图谱")
        .with_icon(create_tray_icon_rgba())
        .build()
        .ok();

    let proxy_menu = event_loop.create_proxy();
    MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
        if event.id == open_id {
            let _ = proxy_menu.send_event(UserEvent::TrayOpen);
        } else if event.id == quit_id {
            let _ = proxy_menu.send_event(UserEvent::TrayQuit);
        }
    }));

    let proxy_tray = event_loop.create_proxy();
    TrayIconEvent::set_event_handler(Some(move |event: TrayIconEvent| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            let _ = proxy_tray.send_event(UserEvent::TrayOpen);
        }
    }));

    let mut window_builder = WindowBuilder::new()
        .with_title("连连看 · linklink")
        .with_inner_size(tao::dpi::LogicalSize::new(1280.0, 820.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(900.0, 620.0))
        .with_visible(true);
    if let Some((rgba, w, h)) = crate::app_icon::icon_rgba(128) {
        if let Ok(icon) = tao::window::Icon::from_rgba(rgba, w, h) {
            window_builder = window_builder.with_window_icon(Some(icon));
        }
    }
    let window = window_builder
        .build(&event_loop)
        .expect("failed to build desktop window");

    let webview_data_dir: PathBuf = data_dir.join("webview2");
    let _ = std::fs::create_dir_all(&webview_data_dir);
    let mut web_context = WebContext::new(Some(webview_data_dir));

    let webview = WebViewBuilder::with_web_context(&mut web_context)
        .with_url(&base_url)
        .with_devtools(cfg!(debug_assertions))
        .build(&window);

    let _webview_guard = match webview {
        Ok(wv) => Some(wv),
        Err(err) => {
            tracing::warn!("WebView2 初始化失败（{}），降级使用系统浏览器打开", err);
            window.set_visible(false);
            open_in_browser(&base_url);
            None
        }
    };

    let url_for_fallback = base_url.clone();
    let has_webview = _webview_guard.is_some();

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::NewEvents(StartCause::Init) => {}
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                window.set_visible(false);
            }
            Event::UserEvent(UserEvent::FocusWindow) | Event::UserEvent(UserEvent::TrayOpen) => {
                if has_webview {
                    window.set_visible(true);
                    window.set_minimized(false);
                    window.set_focus();
                } else {
                    open_in_browser(&url_for_fallback);
                }
            }
            Event::UserEvent(UserEvent::TrayQuit) => {
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}
