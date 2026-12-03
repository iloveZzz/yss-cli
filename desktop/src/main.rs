#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod connection;
#[cfg(target_os = "macos")]
mod macos_navigation;
#[cfg(target_os = "macos")]
mod menu_bar_panel;
mod terminal;
mod terminal_panel;
mod tools;
mod update;
mod window_placement;

use connection::{
    Connection, Connections, Session, config_file, connect, get, get_response, json_response, post,
    read_config, save_desktop_file, update_config,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{
    LogicalPosition, Manager, Webview, WebviewBuilder, WebviewUrl, Window, WindowEvent,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};
use tauri_plugin_notification::NotificationExt;
use url::Url;
const DESKTOP_CONTROL_PATH: &str = "/.yss-desktop/";
const DESKTOP_OVERVIEW_PATH: &str = "/api/desktop/overview";
static MAIN_VIEW: Mutex<()> = Mutex::new(());
static WORKBENCH_VIEW_ACTIVE: AtomicBool = AtomicBool::new(false);
static WORKBENCH_FROZEN: AtomicBool = AtomicBool::new(false);
static EXITING: AtomicBool = AtomicBool::new(false);
static EXIT_CONFIRMATION: AtomicBool = AtomicBool::new(false);
#[derive(Default)]
struct State {
    notifications: BTreeMap<i32, (String, String)>,
    update: Option<update::Release>,
    update_message: String,
    update_checking: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    revision: u64,
    connected: bool,
    connection_kind: Option<&'static str>,
    platform: &'static str,
    message: String,
    desktop_version: &'static str,
    service_version: Option<String>,
    data_dir: Option<PathBuf>,
    verification_pending: bool,
    verification_dir: Option<PathBuf>,
    progress: Option<connection::Progress>,
    autostart: bool,
    notifications: bool,
    update_message: String,
    update_available: bool,
    update_checking: bool,
}

fn random_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "无法生成安全随机标识".to_owned())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
fn show_settings(app: &tauri::AppHandle) -> Result<(), String> {
    open_desktop_settings(app, false)
}

fn main_window(app: &tauri::AppHandle) -> tauri::Result<Window> {
    if let Some(window) = app.get_window("workbench") {
        return Ok(window);
    }
    let window = Window::builder(app, "workbench")
        .title("YSS 工作台")
        .inner_size(
            window_placement::DEFAULT_SIZE.width,
            window_placement::DEFAULT_SIZE.height,
        )
        .min_inner_size(
            window_placement::MINIMUM_SIZE.width,
            window_placement::MINIMUM_SIZE.height,
        )
        .background_color(tauri::window::Color(237, 240, 248, 255))
        .visible(false)
        .build()?;
    let _ = window_placement::restore(&window);
    Ok(window)
}

fn show_main_view(window: &Window, view: &Webview) -> tauri::Result<()> {
    if view.label() == "workbench"
        && terminal_panel::requested(window.app_handle())
        && let Err(error) = terminal::attach(window)
    {
        let _ = terminal_panel::set_visible(window.app_handle(), false);
        window
            .app_handle()
            .dialog()
            .message(error.to_string())
            .title("无法恢复终端面板")
            .kind(MessageDialogKind::Error)
            .show(|_| {});
    }
    view.show()?;
    for sibling in window.webviews() {
        if sibling.label() != view.label() && !terminal::is_renderer(&sibling) {
            if sibling.label() == "settings" {
                let _ = sibling.eval("window.dispatchEvent(new Event('yss:settings-hidden'));");
            }
            sibling.hide()?;
        }
    }
    if matches!(window.is_visible(), Ok(false)) {
        let _ = window_placement::keep_on_screen(window);
    }
    WORKBENCH_VIEW_ACTIVE.store(view.label() == "workbench", Ordering::Release);
    let layout = terminal_panel::apply(window.app_handle(), window)?;
    window.show()?;
    if window.is_minimized()? {
        window.unminimize()?;
    }
    window.set_focus()?;
    if layout.is_maximized()
        && let Some(terminal) = terminal::webview(window.app_handle())
    {
        terminal.set_focus()?;
    } else {
        view.set_focus()?;
    }
    Ok(())
}

fn open_desktop_settings(app: &tauri::AppHandle, show_updates: bool) -> Result<(), String> {
    open_desktop_settings_section(app, show_updates, None)
}
fn open_desktop_settings_section(
    app: &tauri::AppHandle,
    show_updates: bool,
    tool: Option<&str>,
) -> Result<(), String> {
    const UPDATE_SECTION: &str = "window.__yssShowUpdateSettings = true; window.dispatchEvent(new Event('yss:settings-update'));";
    let tool_script = tool.map(|id| format!("window.__yssShowToolSettings = {}; window.dispatchEvent(new Event('yss:settings-tools'));", json!(id)));
    let _layout = MAIN_VIEW.lock().map_err(|_| "主窗口不可用")?;
    let window = main_window(app).map_err(|_| "无法创建主窗口")?;
    let settings = match app.get_webview("settings") {
        Some(view) => view,
        None => {
            let mut builder = WebviewBuilder::new("settings", WebviewUrl::App("index.html".into()))
                .auto_resize()
                .background_color(tauri::window::Color(237, 240, 248, 255))
                .on_navigation(|url| {
                    matches!(
                        (url.scheme(), url.host_str()),
                        ("tauri", Some("localhost")) | ("http", Some("tauri.localhost"))
                    ) && matches!(url.path(), "" | "/" | "/index.html")
                })
                .on_new_window(|_, _| NewWindowResponse::Deny);
            if show_updates {
                builder = builder.initialization_script(UPDATE_SECTION);
            }
            if let Some(script) = &tool_script {
                builder = builder.initialization_script(script);
            }
            window
                .add_child(
                    builder,
                    LogicalPosition::new(0, 0),
                    window.inner_size().map_err(|_| "无法读取主窗口尺寸")?,
                )
                .map_err(|_| "无法加载桌面设置")?
        }
    };
    show_main_view(&window, &settings).map_err(|_| "无法显示桌面设置")?;
    let _ = settings.eval("window.dispatchEvent(new Event('yss:settings-shown'));");
    if show_updates {
        let _ = settings.eval(UPDATE_SECTION);
    }
    if let Some(script) = tool_script {
        let _ = settings.eval(&script);
    }
    Ok(())
}
fn reopen_workbench(app: tauri::AppHandle) {
    thread::spawn(move || {
        let result = app
            .state::<Connections>()
            .with_current(|current| match current {
                Some(conn) => open_window(&app, conn, true),
                None => show_settings(&app),
            });
        if result.is_err() {
            let _ = show_settings(&app);
        }
    });
}
fn handle_desktop_control(app: &tauri::AppHandle, target: &Url, settings_url: &Url) -> bool {
    if target.origin() != settings_url.origin() || !target.path().starts_with(DESKTOP_CONTROL_PATH)
    {
        return false;
    }
    let selection = if target == settings_url {
        Some(None)
    } else if target.path() == settings_url.path() && target.fragment().is_none() {
        let pairs = target.query_pairs().collect::<Vec<_>>();
        if pairs.len() == 1
            && pairs[0].0 == "tools"
            && matches!(
                pairs[0].1.as_ref(),
                "git" | "gh" | "glab" | "pi" | "missing"
            )
        {
            Some(Some(pairs[0].1.to_string()))
        } else {
            None
        }
    } else {
        None
    };
    if let Some(selection) = selection.filter(|_| !WORKBENCH_FROZEN.load(Ordering::SeqCst)) {
        let app = app.clone();
        // Creating a WebView during a synchronous navigation callback may block the event loop.
        thread::spawn(move || {
            let _ = open_desktop_settings_section(&app, false, selection.as_deref());
        });
    }
    true
}

enum TerminalControl<'a> {
    Project(&'a str),
    Open,
    RailWidth(u16),
}

fn terminal_control<'a>(target: &'a Url, control: &Url) -> Option<TerminalControl<'a>> {
    if target.origin() != control.origin()
        || target.path() != control.path()
        || target.fragment().is_some()
        || !target.username().is_empty()
        || target.password().is_some()
    {
        return None;
    }
    let query = target.query()?;
    if query == "action=open" {
        return Some(TerminalControl::Open);
    }
    if let Some(width) = query.strip_prefix("railWidth=") {
        return (width.len() <= 3 && width.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| width.parse::<u16>().ok())
            .flatten()
            .filter(|width| *width <= 512)
            .map(TerminalControl::RailWidth);
    }
    let id = query.strip_prefix("projectId=")?;
    (id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()))
    .then_some(TerminalControl::Project(id))
}

fn open_window(
    app: &tauri::AppHandle,
    connection: &Connection,
    visible: bool,
) -> Result<(), String> {
    open_window_at(app, connection, visible, None)
}

fn open_window_at(
    app: &tauri::AppHandle,
    connection: &Connection,
    visible: bool,
    spec_route: Option<&str>,
) -> Result<(), String> {
    let _layout = MAIN_VIEW.lock().map_err(|_| "主窗口不可用")?;
    let window = main_window(app).map_err(|_| "无法创建主窗口")?;
    if let Some(view) = app.get_webview("workbench") {
        if spec_route.is_some() {
            let service = Url::parse(&connection.session.origin).map_err(|_| "工作台地址无效")?;
            let target = view.url().map_err(|_| "工作台尚未就绪，请稍后重试")?;
            if target.origin() != service.origin() || target.path() != "/" {
                return Err("工作台尚未就绪，请稍后重试".into());
            }
        }
        if visible {
            show_main_view(&window, &view).map_err(|_| "无法显示工作台")?;
        }
        if let Some(route) = spec_route {
            view.eval(format!(
                "window.__YSS_DESKTOP_SPEC_ROUTE__ = {}; window.dispatchEvent(new Event('yss:desktop-spec-navigate'));",
                json!(route),
            ))
            .map_err(|_| "无法打开指定的 Spec，请重试")?;
        }
        return Ok(());
    }
    let mut url = Url::parse(&connection.session.origin).map_err(|_| "工作台地址无效")?;
    url.query_pairs_mut()
        .append_pair("desktopEditor", &connection.editor_id);
    if let Some(route) = spec_route {
        url.query_pairs_mut().append_pair("desktopSpecRoute", route);
    }
    url.set_fragment(Some(&format!("token={}", connection.session.token)));
    let allowed_origin = url.origin();
    let settings_url = url
        .join(&format!("{DESKTOP_CONTROL_PATH}settings/{}", random_id()?))
        .map_err(|_| "桌面设置地址无效")?;
    let terminal_url = url
        .join(&format!("{DESKTOP_CONTROL_PATH}terminal/{}", random_id()?))
        .map_err(|_| "桌面终端地址无效")?;
    // Control links belong to the workbench's top document.
    let init_control_links = format!(
        "if (window === window.top && location.origin === {} && location.pathname === '/') {{\
          Object.defineProperty(window, '__YSS_DESKTOP_SETTINGS_URL__', {{ value: {} }});\
          Object.defineProperty(window, '__YSS_DESKTOP_TERMINAL_URL__', {{ value: {} }});\
        }}",
        json!(allowed_origin.ascii_serialization()),
        json!(settings_url.as_str()),
        json!(terminal_url.as_str()),
    );
    let terminal_rail = terminal_panel::register_workbench_rail(app);
    let client_id = connection.client_id.clone();
    let navigation_app = app.clone();
    let navigation_settings_url = settings_url.clone();
    let new_window_app = app.clone();
    let builder = WebviewBuilder::new("workbench", WebviewUrl::External(url))
        .initialization_script(init_control_links)
        .on_navigation(move |target| {
            if let Some(control) = terminal_control(target, &terminal_url) {
                if !WORKBENCH_FROZEN.load(Ordering::SeqCst) && !EXITING.load(Ordering::Acquire) {
                    let app = navigation_app.clone();
                    let client_id = client_id.clone();
                    let project_id = match control {
                        TerminalControl::Project(id) => Some(id.to_owned()),
                        TerminalControl::Open => None,
                        TerminalControl::RailWidth(width) => {
                            terminal_panel::queue_rail_width(&app, &terminal_rail, width);
                            return false;
                        }
                    };
                    thread::spawn(move || {
                        if let Err(error) = terminal::show(&app, project_id, client_id) {
                            app.dialog()
                                .message(error)
                                .title("无法打开终端")
                                .kind(MessageDialogKind::Error)
                                .show(|_| {});
                        }
                    });
                }
                return false;
            }
            if handle_desktop_control(&navigation_app, target, &navigation_settings_url) {
                return false;
            }
            if WORKBENCH_FROZEN.load(Ordering::SeqCst) {
                return false;
            }
            if target.origin() == allowed_origin {
                return true;
            }
            if matches!(target.scheme(), "http" | "https") {
                let _ = webbrowser::open(target.as_str());
            }
            false
        })
        .on_new_window(move |target, _features| {
            if !handle_desktop_control(&new_window_app, &target, &settings_url)
                && !WORKBENCH_FROZEN.load(Ordering::SeqCst)
                && matches!(target.scheme(), "http" | "https")
            {
                let _ = webbrowser::open(target.as_str());
            }
            NewWindowResponse::Deny
        });
    let view = window
        .add_child(
            builder,
            LogicalPosition::new(0, 0),
            window.inner_size().map_err(|_| "无法读取主窗口尺寸")?,
        )
        .map_err(|_| "无法加载工作台")?;
    #[cfg(target_os = "macos")]
    macos_navigation::install(&view).map_err(|_| "无法设置工作台导航保护")?;
    if visible {
        show_main_view(&window, &view).map_err(|_| "无法显示工作台")?;
    }
    Ok(())
}
fn flush(app: &tauri::AppHandle, conn: &Connection) -> Result<(), String> {
    let window = app
        .get_webview("workbench")
        .ok_or("工作台尚未就绪，无法确认草稿；请重试")?;
    let request = random_id()?;
    window.eval(format!("window.dispatchEvent(new CustomEvent('yss:desktop-flush',{{detail:{{requestId:'{request}'}}}}))")).map_err(|_| "无法确认工作台草稿")?;
    let until = Instant::now() + Duration::from_secs(10);
    while Instant::now() < until {
        if let Ok(value) = get(&conn.session, &format!("/api/desktop/flush/{request}"))
            && value.get("found").and_then(Value::as_bool) == Some(true)
        {
            if value.get("editorId").and_then(Value::as_str) != Some(&conn.editor_id)
                || value.get("ok").and_then(Value::as_bool) != Some(true)
            {
                return Err("草稿未能保存，请回到工作台处理".into());
            }
            return Ok(());
        }
        thread::sleep(Duration::from_millis(200));
    }
    Err("等待草稿保存超时，请回到工作台重试".into())
}
struct FrozenWorkbench {
    window: Webview,
    request: String,
}
impl Drop for FrozenWorkbench {
    fn drop(&mut self) {
        let _ = self.window.eval(format!(
            r#"(() => {{
          const freeze = window.__yssDesktopFreeze;
          if (freeze && freeze.request === '{}') {{
            for (const type of freeze.events) window.removeEventListener(type, freeze.block, true);
            freeze.body.inert = freeze.wasInert;
            freeze.overlay.remove();
            delete window.__yssDesktopFreeze;
            if (freeze.focus && freeze.focus.isConnected) freeze.focus.focus();
          }}
        }})()"#,
            self.request
        ));
        WORKBENCH_FROZEN.store(false, Ordering::SeqCst);
    }
}

fn freeze_and_flush(app: &tauri::AppHandle, conn: &Connection) -> Result<FrozenWorkbench, String> {
    let window = app
        .get_webview("workbench")
        .ok_or("工作台尚未就绪，无法确认草稿；请重试")?;
    if WORKBENCH_FROZEN
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("工作台正在进行其他协调操作，请稍后重试".into());
    }
    let request = match random_id() {
        Ok(request) => request,
        Err(error) => {
            WORKBENCH_FROZEN.store(false, Ordering::SeqCst);
            return Err(error);
        }
    };
    let guard = FrozenWorkbench { window, request };
    guard.window.eval(format!(r#"(() => {{
      if (!document.body || window.__yssDesktopFreeze || !('inert' in document.body)) return;
      const body = document.body, focus = document.activeElement;
      const overlay = document.createElement('div');
      overlay.textContent = '正在保存草稿并协调工作台，请稍候…';
      overlay.setAttribute('role', 'status');
      overlay.setAttribute('tabindex', '-1');
      Object.assign(overlay.style, {{position:'fixed',inset:'0',zIndex:'2147483647',display:'grid',placeItems:'center',background:'rgba(247,248,250,.8)',color:'#25272b',font:'500 14px system-ui'}});
      document.documentElement.appendChild(overlay);
      const events = ['keydown','keypress','keyup','beforeinput','compositionstart','paste','cut','drop'];
      const block = event => {{event.preventDefault(); event.stopImmediatePropagation();}};
      for (const type of events) window.addEventListener(type, block, true);
      window.__yssDesktopFreeze = {{request:'{0}',body,focus,overlay,events,block,wasInert:body.inert}};
      if (focus && typeof focus.blur === 'function') focus.blur();
      body.inert = true;
      overlay.focus();
      window.dispatchEvent(new CustomEvent('yss:desktop-flush',{{detail:{{requestId:'{0}'}}}}));
    }})()"#, guard.request)).map_err(|_| "无法冻结工作台并确认草稿")?;
    let until = Instant::now() + Duration::from_secs(10);
    while Instant::now() < until {
        if let Ok(value) = get(
            &conn.session,
            &format!("/api/desktop/flush/{}", guard.request),
        ) && value.get("found").and_then(Value::as_bool) == Some(true)
        {
            if value.get("editorId").and_then(Value::as_str) != Some(&conn.editor_id)
                || value.get("ok").and_then(Value::as_bool) != Some(true)
            {
                return Err("草稿未能保存，请回到工作台处理".into());
            }
            return Ok(guard);
        }
        thread::sleep(Duration::from_millis(200));
    }
    Err("等待草稿保存超时，请回到工作台重试".into())
}

fn retire_workbench_views(app: &tauri::AppHandle) -> Result<(), String> {
    let _layout = MAIN_VIEW.lock().map_err(|_| "主窗口不可用")?;
    let terminal_retired = terminal::retire_renderer(app);
    if let Some(view) = app.get_webview("workbench") {
        view.close().map_err(|_| "无法关闭原工作台窗口")?;
    }
    WORKBENCH_VIEW_ACTIVE.store(false, Ordering::Release);
    terminal_retired
}

#[tauri::command]
async fn desktop_status(app: tauri::AppHandle) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let autostart = app.autolaunch().is_enabled().unwrap_or(false);
        let notifications = read_config().is_ok_and(|config| config.notifications);
        let current = app.state::<Connections>().snapshot()?;
        let state = app.state::<Mutex<State>>();
        let state = state.lock().map_err(|_| "桌面状态不可用")?;
        Ok(Status {
            revision: current.revision,
            connected: current.connection.is_some() && !current.verification_pending,
            connection_kind: current.connection.as_ref().map(Connection::kind),
            platform: std::env::consts::OS,
            message: if current.message.is_empty() {
                "尚未连接工作台".into()
            } else {
                current.message
            },
            desktop_version: env!("CARGO_PKG_VERSION"),
            service_version: current
                .connection
                .as_ref()
                .and_then(|conn| conn.service_version.clone()),
            data_dir: current.connection.map(|conn| conn.data_dir),
            verification_pending: current.verification_pending
                || current.verification_dir.is_some(),
            verification_dir: current.verification_dir,
            progress: current.progress,
            autostart,
            notifications,
            update_message: state.update_message.clone(),
            update_available: state.update.is_some(),
            update_checking: state.update_checking,
        })
    })
    .await
    .map_err(|_| "无法读取桌面状态")?
}

#[derive(Serialize, Deserialize)]
struct MenuBarProjectCounts {
    total: u64,
    active: u64,
    inactive: u64,
}

#[derive(Serialize, Deserialize)]
struct MenuBarMergeRequestCounts {
    github: u64,
    gitlab: u64,
}

#[derive(Serialize, Deserialize)]
struct MenuBarSpecOverview {
    verification: String,
    buckets: BTreeMap<String, MenuBarSpecBucket>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MenuBarSpecBucket {
    count: u64,
    #[serde(skip_serializing)]
    spec_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MenuBarSnapshot {
    connection: &'static str,
    service_version: Option<String>,
    specs: Option<MenuBarSpecOverview>,
    projects: Option<MenuBarProjectCounts>,
    merge_requests: Option<MenuBarMergeRequestCounts>,
    message: Option<String>,
}

fn get_menu_bar_overview(session: &Session) -> Result<Value, String> {
    let response = get_response(session, DESKTOP_OVERVIEW_PATH)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return get(session, "/api/desktop/activity");
    }
    json_response(response)
}

fn menu_bar_specs(payload: &Value) -> Option<MenuBarSpecOverview> {
    payload
        .get("specs")
        .and_then(|value| MenuBarSpecOverview::deserialize(value).ok())
}

#[tauri::command]
async fn menubar_snapshot(window: tauri::WebviewWindow) -> Result<MenuBarSnapshot, String> {
    if window.label() != "menu-bar" {
        return Err("菜单栏面板不可用".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let connections = app.state::<Connections>();
        let current = connections.snapshot()?;
        let confirmed = current
            .connection
            .as_ref()
            .filter(|_| !current.verification_pending);
        let Some(conn) = confirmed else {
            return Ok(MenuBarSnapshot {
                connection: "disconnected",
                service_version: None,
                specs: None,
                projects: None,
                merge_requests: None,
                message: Some(if current.message.is_empty() {
                    "在桌面设置中连接工作台。".into()
                } else {
                    current.message
                }),
            });
        };
        let payload = get_menu_bar_overview(&conn.session).unwrap_or_default();
        let specs = menu_bar_specs(&payload);
        let projects = payload
            .get("projects")
            .and_then(|value| MenuBarProjectCounts::deserialize(value).ok());
        let merge_requests = payload
            .get("mergeRequests")
            .and_then(|value| MenuBarMergeRequestCounts::deserialize(value).ok());
        if connections.published()?.revision != current.revision {
            return Err("工作台连接已变化，请刷新状态".into());
        }
        Ok(MenuBarSnapshot {
            connection: conn.kind(),
            service_version: conn.service_version.clone(),
            message: specs.is_none().then(|| "暂时无法读取 Spec 状态。".into()),
            specs,
            projects,
            merge_requests,
        })
    })
    .await
    .map_err(|_| "无法读取菜单栏状态")?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum MenuBarAction {
    Workbench,
    Settings,
    Exit,
    Dismiss,
    SpecOverview,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum MenuBarSpecScope {
    PendingConfirmation,
    PendingVerification,
    PendingHandling,
    Research,
    Analysis,
    Spec,
    Prototype,
    Handoff,
    Implementation,
    Verification,
    Delivery,
}

impl MenuBarSpecScope {
    fn key(self) -> &'static str {
        match self {
            Self::PendingConfirmation => "pendingConfirmation",
            Self::PendingVerification => "pendingVerification",
            Self::PendingHandling => "pendingHandling",
            Self::Research => "research",
            Self::Analysis => "analysis",
            Self::Spec => "spec",
            Self::Prototype => "prototype",
            Self::Handoff => "handoff",
            Self::Implementation => "implementation",
            Self::Verification => "verification",
            Self::Delivery => "delivery",
        }
    }

    fn route(self, bucket: &MenuBarSpecBucket) -> Result<String, String> {
        if bucket.count == 0 {
            return Err("这个范围目前没有 Spec，请刷新概览".into());
        }
        if bucket.count == 1 {
            let id = bucket
                .spec_id
                .as_deref()
                .filter(|id| {
                    id.len() == 32
                        && id
                            .bytes()
                            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
                })
                .ok_or("无法定位这份 Spec，请刷新概览")?;
            return Ok(match self {
                Self::PendingConfirmation => format!("/specs/{id}?tab=content&category=ready"),
                Self::PendingVerification => format!("/specs/{id}?tab=lifecycle"),
                Self::PendingHandling => format!("/specs/{id}"),
                stage => format!("/specs/{id}?tab=lifecycle&stage={}", stage.key()),
            });
        }
        Ok(match self {
            Self::PendingConfirmation => "/specs?reminder=ready&showClosed=true".into(),
            Self::PendingVerification => "/specs?attention=unverified&attention=needsReview&attention=awaitingConfirmation&showClosed=true".into(),
            Self::PendingHandling => "/specs?status=todo".into(),
            stage => format!("/specs?stage={}", stage.key()),
        })
    }
}

fn open_menu_bar_specs(app: &tauri::AppHandle, scope: MenuBarSpecScope) -> Result<(), String> {
    let connections = app.state::<Connections>();
    let snapshot = connections.snapshot()?;
    let connection = snapshot
        .connection
        .as_ref()
        .filter(|_| !snapshot.verification_pending)
        .ok_or("请先确认工作台连接")?;
    let payload = get(&connection.session, DESKTOP_OVERVIEW_PATH)
        .map_err(|_| "暂时无法读取 Spec 状态，请刷新重试")?;
    let overview = menu_bar_specs(&payload)
        .filter(|overview| overview.verification == "current")
        .ok_or("Spec 状态正在核实，请稍后重试")?;
    let bucket = overview.buckets.get(scope.key()).ok_or("Spec 状态不可用")?;
    let route = scope.route(bucket)?;
    connections.with_current(|current| {
        let current = current
            .filter(|current| current.client_id == connection.client_id)
            .ok_or("工作台连接已变化，请刷新概览")?;
        if connections.published()?.revision != snapshot.revision {
            return Err("工作台连接已变化，请刷新概览".into());
        }
        open_window_at(app, current, true, Some(&route))
    })
}

#[tauri::command]
async fn menubar_action(
    window: tauri::WebviewWindow,
    action: MenuBarAction,
    scope: Option<MenuBarSpecScope>,
) -> Result<(), String> {
    if window.label() != "menu-bar" {
        return Err("菜单栏面板不可用".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if matches!(action, MenuBarAction::SpecOverview) {
            open_menu_bar_specs(&app, scope.ok_or("未指定 Spec 统计范围")?)?;
        }
        #[cfg(target_os = "macos")]
        menu_bar_panel::hide(&app).map_err(|_| "无法收起菜单栏面板")?;
        match action {
            MenuBarAction::Workbench => {
                reopen_workbench(app);
                Ok(())
            }
            MenuBarAction::Settings => show_settings(&app),
            MenuBarAction::Exit => {
                request_desktop_exit(app);
                Ok(())
            }
            MenuBarAction::Dismiss | MenuBarAction::SpecOverview => Ok(()),
        }
    })
    .await
    .map_err(|_| "无法执行菜单栏操作")?
}

#[tauri::command]
async fn desktop_connect(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || connect(&app, None, true))
        .await
        .map_err(|_| "连接任务失败")?
}
#[tauri::command]
async fn desktop_select_directory(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app.dialog().file().blocking_pick_folder();
        let Some(selected) = selected else {
            return Ok(());
        };
        let path = selected.into_path().map_err(|_| "所选路径无效")?;
        connect(&app, Some(path), true)
    })
    .await
    .map_err(|_| "切换任务失败")?
}
#[tauri::command]
async fn desktop_pause_queues(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let connections = app.state::<Connections>();
        connections.with_current(|conn| {
            let conn = conn.ok_or("请先连接工作台")?;
            if connections.published()?.verification_pending {
                return Err("请先确认工作台连接".into());
            }
            let result = post(
                &conn.session,
                "/api/desktop/pause-queues",
                json!({"clientId": conn.client_id}),
            )?;
            let paused = result
                .get("paused")
                .and_then(Value::as_u64)
                .ok_or("工作台未返回有效的暂停结果")?;
            Ok(json!({"paused": paused}))
        })
    })
    .await
    .map_err(|_| "暂停排队任务失败")?
}
#[tauri::command]
async fn desktop_open_workbench(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Connections>()
            .with_current(|current| open_window(&app, current.ok_or("工作台尚未连接")?, true))
    })
    .await
    .map_err(|_| "无法打开工作台")?
}
#[tauri::command]
fn desktop_set_autostart(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let launcher = app.autolaunch();
    if enabled {
        launcher.enable()
    } else {
        launcher.disable()
    }
    .map_err(|_| "无法更改开机启动设置".to_owned())
}
#[tauri::command]
async fn desktop_set_notifications(enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        update_config(|config| config.notifications = enabled)
    })
    .await
    .map_err(|_| "无法保存通知设置")?
}
fn check_updates(app: &tauri::AppHandle) -> Result<(), String> {
    {
        let state = app.state::<Mutex<State>>();
        let mut state = state.lock().map_err(|_| "桌面状态不可用")?;
        if state.update_checking {
            return Err("更新检查或安装正在进行".into());
        }
        state.update_checking = true;
        state.update_message = "正在检查桌面更新…".into();
    }
    let result = update::check();
    let state = app.state::<Mutex<State>>();
    let mut state = state.lock().map_err(|_| "桌面状态不可用")?;
    state.update_checking = false;
    match result {
        Ok(Some(release)) => {
            state.update_message = format!("发现稳定版 {}，可由您选择安装", release.version);
            state.update = Some(release);
            drop(state);
            let _ = app
                .notification()
                .builder()
                .title("发现桌面新版")
                .body("可在桌面设置中查看和安装")
                .show();
            Ok(())
        }
        Ok(None) => {
            state.update = None;
            state.update_message = "已是最新稳定版".into();
            Ok(())
        }
        Err(error) => {
            state.update = None;
            state.update_message = format!("检查更新失败：{error}");
            Err(error)
        }
    }
}
#[tauri::command]
async fn desktop_check_updates(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || check_updates(&app))
        .await
        .map_err(|_| "更新检查任务失败")?
}
#[tauri::command]
async fn desktop_install_update(app: tauri::AppHandle) -> Result<(), String> {
    let snapshot = app.state::<Connections>().snapshot()?;
    let generation = snapshot
        .connection
        .filter(|_| !snapshot.verification_pending)
        .ok_or("请先确认工作台连接与活动作业，再安装更新")?
        .client_id;
    let release = {
        let state = app.state::<Mutex<State>>();
        let mut state = state.lock().map_err(|_| "桌面状态不可用")?;
        if state.update_checking {
            return Err("更新检查或安装正在进行".into());
        }
        let release = state.update.clone().ok_or("请先检查桌面更新")?;
        state.update_checking = true;
        state.update_message = "正在下载并验证桌面更新…".into();
        release
    };
    let ready = match update::prepare(&app, &release).await {
        Ok(ready) => ready,
        Err(error) => {
            if let Ok(mut state) = app.state::<Mutex<State>>().lock() {
                state.update_checking = false;
                state.update_message = format!("更新准备失败：{error}");
            }
            return Err(error);
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        let result = connection::install_update(&app, &generation, || ready.install());
        if let Err(error) = &result
            && let Ok(mut state) = app.state::<Mutex<State>>().lock()
        {
            state.update_checking = false;
            state.update_message = format!("暂不能安装更新：{error}");
        }
        result
    })
    .await
    .map_err(|_| "更新安装任务失败")?
}

fn notify_job(app: &tauri::AppHandle, generation: &str, id: &str, title: &str, message: &str) {
    let foreground = WORKBENCH_VIEW_ACTIVE.load(Ordering::Relaxed)
        && app.get_window("workbench").is_some_and(|window| {
            window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
        });
    if foreground || !read_config().is_ok_and(|config| config.notifications) {
        return;
    }
    let mut bytes = [0u8; 4];
    if getrandom::fill(&mut bytes).is_err() {
        return;
    }
    let notification_id = (u32::from_le_bytes(bytes) & 0x7fff_ffff) as i32;
    let shown_title: String = title
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    let connections = app.state::<Connections>();
    let _ = connections.with_current(|conn| {
        if !conn.is_some_and(|conn| conn.client_id == generation)
            || connections.published()?.verification_pending
        {
            return Ok(());
        }
        {
            let state = app.state::<Mutex<State>>();
            let mut state = state.lock().map_err(|_| "桌面状态不可用")?;
            state
                .notifications
                .insert(notification_id, (generation.to_owned(), id.to_owned()));
            while state.notifications.len() > 200 {
                if let Some(first) = state.notifications.keys().next().copied() {
                    state.notifications.remove(&first);
                }
            }
        }
        let _ = app
            .notification()
            .builder()
            .id(notification_id)
            .title(shown_title)
            .body(message)
            .show();
        Ok(())
    });
}
fn monitor_jobs(app: tauri::AppHandle) {
    let mut generation = String::new();
    let mut cursor: Option<u64> = None;
    let mut seen = BTreeSet::<(String, String)>::new();
    loop {
        thread::sleep(Duration::from_secs(3));
        let Ok(snapshot) = app.state::<Connections>().snapshot() else {
            continue;
        };
        let Some(current) = snapshot.connection else {
            generation.clear();
            cursor = None;
            seen.clear();
            continue;
        };
        if snapshot.verification_pending {
            continue;
        }
        let session = current.session;
        if generation != current.client_id {
            generation = current.client_id;
            cursor = None;
            seen.clear();
        }
        if cursor.is_none() {
            let Ok(base) = get(&session, "/api/desktop/notification-baseline") else {
                continue;
            };
            let Some(base_cursor) = base.get("cursor").and_then(Value::as_u64) else {
                continue;
            };
            let Some(event_count) = base.get("eventCount").and_then(Value::as_u64) else {
                continue;
            };
            let mut after = 0u64;
            let mut complete = false;
            for _ in 0..1000 {
                let Ok(page) = get(
                    &session,
                    &format!(
                        "/api/desktop/notification-pending-page?baseline={base_cursor}&eventCount={event_count}&after={after}"
                    ),
                ) else {
                    break;
                };
                let Some(items) = page.get("items").and_then(Value::as_array) else {
                    break;
                };
                let Some(next) = page.get("nextAfter").and_then(Value::as_u64) else {
                    break;
                };
                let mut valid = true;
                for item in items {
                    let Some(id) = item.get("jobId").and_then(Value::as_str) else {
                        valid = false;
                        break;
                    };
                    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                        valid = false;
                        break;
                    }
                    let Some(request) = item
                        .get("requestId")
                        .and_then(Value::as_str)
                        .filter(|value| !value.is_empty())
                    else {
                        continue;
                    };
                    let key = (id.to_owned(), format!("input:{request}"));
                    if !seen.contains(&key) {
                        let Ok(pending) = get(&session, &format!("/api/desktop/jobs/{id}/pending"))
                        else {
                            valid = false;
                            break;
                        };
                        let Some(current) = pending.get("items").and_then(Value::as_array) else {
                            valid = false;
                            break;
                        };
                        if current.iter().any(|entry| {
                            entry.get("requestId").and_then(Value::as_str) == Some(request)
                        }) {
                            notify_job(
                                &app,
                                &generation,
                                id,
                                item.get("title")
                                    .and_then(Value::as_str)
                                    .unwrap_or("工作台作业"),
                                "需要处理",
                            );
                        }
                        seen.insert(key);
                    }
                }
                if !valid || next < after {
                    break;
                }
                if page.get("hasMore").and_then(Value::as_bool) != Some(true) {
                    complete = true;
                    break;
                }
                if next == after {
                    break;
                }
                after = next;
            }
            if complete {
                cursor = Some(base_cursor);
            }
            continue;
        }
        for _ in 0..20 {
            let current_cursor = cursor.unwrap_or(0);
            let Ok(page) = get(
                &session,
                &format!("/api/desktop/notification-events?after={current_cursor}"),
            ) else {
                break;
            };
            let Some(events) = page.get("items").and_then(Value::as_array) else {
                break;
            };
            let Some(next) = page.get("nextAfter").and_then(Value::as_u64) else {
                break;
            };
            let mut retry = false;
            for event in events {
                let Some(event_id) = event.get("id").and_then(Value::as_u64) else {
                    retry = true;
                    break;
                };
                let Some(id) = event.get("jobId").and_then(Value::as_str) else {
                    retry = true;
                    break;
                };
                if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                    retry = true;
                    break;
                }
                let title = event
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("工作台作业");
                match event.get("kind").and_then(Value::as_str) {
                    Some("inputRequested") => {
                        let Some(request) = event
                            .get("requestId")
                            .and_then(Value::as_str)
                            .filter(|value| !value.is_empty())
                        else {
                            cursor = Some(event_id);
                            continue;
                        };
                        let key = (id.to_owned(), format!("input:{request}"));
                        if !seen.contains(&key) {
                            let Ok(pending) =
                                get(&session, &format!("/api/desktop/jobs/{id}/pending"))
                            else {
                                retry = true;
                                break;
                            };
                            let Some(items) = pending.get("items").and_then(Value::as_array) else {
                                retry = true;
                                break;
                            };
                            if items.iter().any(|item| {
                                item.get("requestId").and_then(Value::as_str) == Some(request)
                            }) {
                                notify_job(&app, &generation, id, title, "需要处理");
                            }
                            seen.insert(key);
                        }
                    }
                    Some("finished") => {
                        let key = (id.to_owned(), format!("finished:{event_id}"));
                        if seen.insert(key) {
                            match event.get("status").and_then(Value::as_str) {
                                Some("completed") => {
                                    notify_job(&app, &generation, id, title, "已完成")
                                }
                                Some("failed" | "recoveryRequired") => {
                                    notify_job(&app, &generation, id, title, "执行失败，请查看")
                                }
                                _ => {}
                            }
                        }
                    }
                    _ => {}
                }
                cursor = Some(event_id);
            }
            if retry {
                break;
            }
            if next < cursor.unwrap_or(0) {
                break;
            }
            cursor = Some(next);
            if page.get("hasMore").and_then(Value::as_bool) != Some(true) {
                break;
            }
        }
    }
}
#[tauri::command]
async fn desktop_exit(app: tauri::AppHandle, stop_jobs: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || connection::exit(&app, stop_jobs))
        .await
        .map_err(|_| "退出任务失败")?
}

fn request_desktop_exit(app: tauri::AppHandle) {
    if EXITING.load(Ordering::Acquire) || EXIT_CONFIRMATION.swap(true, Ordering::AcqRel) {
        return;
    }
    thread::spawn(move || {
        let visible_parent = || {
            app.get_window("workbench").filter(|window| {
                window.is_visible().unwrap_or(false)
                    && !window.is_minimized().unwrap_or(true)
                    && window.set_focus().is_ok()
            })
        };
        let dialog = app
            .dialog()
            .message(
                "退出前会保存工作台草稿。由桌面启动的服务有活动作业或排队任务时，应用会保持运行。",
            )
            .title("退出 YSS 工作台？")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "退出".into(),
                "取消".into(),
            ));
        let dialog = match visible_parent() {
            Some(window) => dialog.parent(&window),
            None => dialog,
        };
        let confirmed = dialog.blocking_show_with_result();
        if confirmed == MessageDialogResult::Custom("退出".into())
            && let Err(error) = connection::exit(&app, false)
        {
            let dialog = app
                .dialog()
                .message(error)
                .title("无法退出 YSS 工作台")
                .kind(MessageDialogKind::Error);
            match visible_parent() {
                Some(window) => dialog.parent(&window).blocking_show(),
                None => dialog.blocking_show(),
            };
        }
        EXIT_CONFIRMATION.store(false, Ordering::Release);
    });
}
fn main() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|view| {
        if terminal::is_renderer(view) {
            terminal::renderer_crashed(view);
        } else {
            let _ = view.reload();
        }
    });
    builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            reopen_workbench(app.clone());
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .plugin(tauri_plugin_notification::init())
        .manage(Mutex::new(State::default()))
        .manage(Connections::default())
        .manage(terminal::TerminalState::default())
        .manage(terminal_panel::PanelState::default())
        .invoke_handler(tauri::generate_handler![
            desktop_status,
            desktop_connect,
            desktop_select_directory,
            desktop_pause_queues,
            desktop_open_workbench,
            desktop_set_autostart,
            desktop_set_notifications,
            desktop_check_updates,
            desktop_install_update,
            tools::desktop_tools_status,
            tools::desktop_install_tool,
            tools::desktop_acknowledge_tool,
            tools::desktop_refresh_tools,
            tools::updates::desktop_check_tool_updates,
            tools::updates::desktop_open_tool_release,
            tools::updates::desktop_update_tool,
            desktop_exit,
            menubar_snapshot,
            menubar_action,
            terminal::terminal_context,
            terminal::terminal_start,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_ack,
            terminal::terminal_close,
            terminal::terminal_ready,
            terminal_panel::terminal_panel_layout
        ])
        .on_window_event(|window, event| {
            if window.label() == "workbench" {
                match event {
                    WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                        terminal_panel::resized(window.app_handle());
                    }
                    WindowEvent::Destroyed => {
                        terminal::window_destroyed(window.app_handle());
                    }
                    _ => {}
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                #[cfg(target_os = "macos")]
                if window.label() == "menu-bar" {
                    let _ = menu_bar_panel::hide(window.app_handle());
                    return;
                }
                if window.label() == "workbench" {
                    window_placement::save(window);
                }
                let _ = window.hide();
            }
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                use tauri::menu::{AboutMetadata, PredefinedMenuItem, Submenu};
                let about = PredefinedMenuItem::about(app, Some("关于 YSS 工作台"), Some(AboutMetadata {
                    name: Some("YSS 工作台".into()),
                    version: Some(env!("CARGO_PKG_VERSION").into()),
                    ..Default::default()
                }))?;
                let settings = MenuItem::with_id(app, "app-settings", "桌面设置…", true, Some("CmdOrCtrl+,"))?;
                let updates = MenuItem::with_id(app, "app-updates", "检查更新…", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "app-quit", "退出 YSS 工作台…", true, Some("CmdOrCtrl+Q"))?;
                let app_menu = Submenu::with_items(app, "YSS 工作台", true, &[
                    &about,
                    &PredefinedMenuItem::separator(app)?,
                    &settings,
                    &updates,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, Some("隐藏 YSS 工作台"))?,
                    &PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?,
                    &PredefinedMenuItem::show_all(app, Some("显示全部"))?,
                    &PredefinedMenuItem::separator(app)?,
                    &quit,
                ])?;
                let open = MenuItem::with_id(app, "app-open-workbench", "打开工作台", true, Some("CmdOrCtrl+O"))?;
                let file_menu = Submenu::with_items(app, "文件", true, &[
                    &open,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::close_window(app, Some("关闭窗口"))?,
                ])?;
                let edit_menu = Submenu::with_items(app, "编辑", true, &[
                    &PredefinedMenuItem::undo(app, Some("撤销"))?,
                    &PredefinedMenuItem::redo(app, Some("重做"))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, Some("剪切"))?,
                    &PredefinedMenuItem::copy(app, Some("拷贝"))?,
                    &PredefinedMenuItem::paste(app, Some("粘贴"))?,
                    &PredefinedMenuItem::select_all(app, Some("全选"))?,
                ])?;
                let overview = MenuItem::with_id(app, "app-menu-bar-overview", "菜单栏概览", true, None::<&str>)?;
                let window_menu = Submenu::with_items(app, "窗口", true, &[
                    &PredefinedMenuItem::minimize(app, Some("最小化"))?,
                    &PredefinedMenuItem::fullscreen(app, Some("切换全屏"))?,
                    &PredefinedMenuItem::separator(app)?,
                    &overview,
                ])?;
                app.set_menu(Menu::with_items(app, &[&app_menu, &file_menu, &edit_menu, &window_menu])?)?;
                app.on_menu_event(|app, event| match event.id().as_ref() {
                    "app-open-workbench" => reopen_workbench(app.clone()),
                    "app-menu-bar-overview" => menu_bar_panel::open_from_menu(app.clone()),
                    "app-quit" => request_desktop_exit(app.clone()),
                    "app-settings" | "app-updates" => {
                        let app = app.clone();
                        let check = event.id().as_ref() == "app-updates";
                        thread::spawn(move || {
                            let _ = open_desktop_settings(&app, check);
                            if check {
                                let _ = check_updates(&app);
                            }
                        });
                    }
                    _ => (),
                });
            }
            let action_app = app.handle().clone();
            app.notification().on_action(move |action| {
                if action.action_id() != "tap" {
                    return;
                }
                let Some(notification) = action.notification() else {
                    reopen_workbench(action_app.clone());
                    return;
                };
                let app = action_app.clone();
                let notification_id = notification.id();
                thread::spawn(move || {
                    let notification = app.state::<Mutex<State>>().lock().ok()
                        .and_then(|state| state.notifications.get(&notification_id).cloned());
                    let connections = app.state::<Connections>();
                    let result = connections.with_current(|current| {
                        let (generation, job_id) = notification.ok_or("找不到原作业通知")?;
                        let conn = current.filter(|conn| conn.client_id == generation)
                            .ok_or("工作台连接已变化")?;
                        if connections.published()?.verification_pending
                            || !job_id.bytes().all(|b| b.is_ascii_hexdigit())
                        {
                            return Err("原作业通知已失效".into());
                        }
                        get(&conn.session, &format!("/api/jobs/{job_id}"))?;
                        open_window(&app, conn, true)?;
                        flush(&app, conn)?;
                        if let Some(window) = app.get_webview("workbench") {
                            let _ = window.eval(format!("if (window.confirm('即将前往作业，请确认当前页面的输入已保存。')) window.location.hash='#/jobs/{job_id}'"));
                        }
                        Ok(())
                    });
                    if result.is_err() {
                        let _ = show_settings(&app);
                    }
                });
            })?;
            let show = MenuItem::with_id(app, "show", "打开工作台", true, None::<&str>)?;
            let settings = MenuItem::with_id(app, "settings", "桌面设置", true, None::<&str>)?;
            let exit = MenuItem::with_id(app, "exit", "退出…", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &settings, &exit])?;
            #[cfg(target_os = "macos")]
            let tray = TrayIconBuilder::with_id(menu_bar_panel::TRAY_ID).icon(menu_bar_panel::icon())
                .icon_as_template(true)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(menu_bar_panel::on_tray_event);
            #[cfg(not(target_os = "macos"))]
            let tray = {
                let builder = TrayIconBuilder::new();
                if let Some(icon) = app.default_window_icon() { builder.icon(icon.clone()) } else { builder }
            };
            tray
                .tooltip("YSS 工作台")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => {
                        reopen_workbench(app.clone());
                    }
                    "exit" => request_desktop_exit(app.clone()),
                    "settings" => {
                        let app = app.clone();
                        thread::spawn(move || { let _ = show_settings(&app); });
                    }
                    _ => {}
                })
                .build(app)?;
            #[cfg(target_os = "macos")]
            let _ = menu_bar_panel::prepare(app.handle());
            let start_hidden = std::env::args_os().any(|arg| arg == "--autostart");
            match update::register(app.handle()) {
                Ok(()) => {
                    let updates = app.handle().clone();
                    thread::spawn(move || {
                        let _ = check_updates(&updates);
                    });
                }
                Err(error) => {
                    if let Ok(mut state) = app.state::<Mutex<State>>().lock() {
                        state.update_message = error;
                    }
                }
            }
            let boot_app = app.handle().clone();
            thread::spawn(move || {
                if connect(&boot_app, None, !start_hidden).is_err() && !start_hidden {
                    let _ = show_settings(&boot_app);
                }
            });
            let heartbeat = app.handle().clone();
            thread::spawn(move || connection::heartbeat(heartbeat));
            let notifications = app.handle().clone();
            thread::spawn(move || monitor_jobs(notifications));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("桌面应用构建失败")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = &event {
                reopen_workbench(app.clone());
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !EXITING.load(Ordering::Acquire) {
                    api.prevent_exit();
                    request_desktop_exit(app.clone());
                }
            }
        });
}
