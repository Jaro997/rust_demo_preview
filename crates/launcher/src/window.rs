//! Desktop window host for the launcher and for the viewer.
//!
//! The launcher window serves four embedded web files over one custom protocol.
//! Page requests arrive as JSON on the event loop. Each reply goes back through
//! `window.__launcherResolve`.
//!
//! The viewer window shows the page of the local viewer server. The program
//! ends with its last window.

use std::borrow::Cow;
use std::ffi::OsStr;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{Value, json};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::window::{Fullscreen, Icon, Theme, Window, WindowBuilder, WindowId};
use wry::http::header::{CACHE_CONTROL, CONTENT_TYPE, HeaderValue, X_CONTENT_TYPE_OPTIONS};
use wry::http::{Response, StatusCode};
use wry::{
    DragDropEvent, NewWindowResponse, PageLoadEvent, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows as _,
};

use crate::display::{display_script, refresh_rate};
use crate::paths;
use crate::rpc::{self, RpcAction};
use crate::state::{LauncherState, WATCHABLE, WatchTarget, watchable_name};

/// Window title.
const WINDOW_TITLE: &str = "Rust Demo Preview";

/// Window width in logical pixels.
const WINDOW_WIDTH: f64 = 1100.0;

/// Window height in logical pixels.
const WINDOW_HEIGHT: f64 = 760.0;

/// Smallest window width in logical pixels.
const MIN_WINDOW_WIDTH: f64 = 760.0;

/// Smallest window height in logical pixels.
const MIN_WINDOW_HEIGHT: f64 = 520.0;

/// Background color of the page area.
const BACKGROUND_COLOR: (u8, u8, u8, u8) = (12, 16, 22, 255);

/// Longest time that the launcher window waits for its page.
const SHOW_LIMIT: Duration = Duration::from_secs(2);

/// Name of the custom protocol that serves the page.
const PROTOCOL: &str = "launcher";

/// Page URL loaded at startup.
///
/// `WebView2` maps a custom protocol to the `http` form on Windows.
const INITIAL_URL: &str = "http://launcher.localhost/index.html";

/// Arguments of the browser behind both pages. They share one browser, so they
/// need the same ones.
///
/// The first line holds the defaults of `wry`, which this replaces. The rest lets
/// the viewer draw as many pictures as it can: with the limits of the browser, a
/// picture that is a little late waits for the next turn of the display. The
/// viewer has its own limit.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --autoplay-policy=no-user-gesture-required \
    --disable-frame-rate-limit --disable-gpu-vsync \
    --force-high-performance-gpu";

/// Smallest size of the viewer window in logical pixels.
const MIN_VIEWER_SIZE: (f64, f64) = (900.0, 560.0);

/// Page hook that asks whether the launcher may stop its job.
const CLOSE_WITH_JOB_SCRIPT: &str = "window.__launcherCloseRequested('job');";

/// Page hook that asks whether the launcher may end the viewer of the browser.
const CLOSE_WITH_BROWSER_SCRIPT: &str = "window.__launcherCloseRequested('browser');";

/// Page hook that starts to poll again after the window was hidden.
const SHOWN_SCRIPT: &str = "window.__launcherShown?.();";

/// Page hook that opens the settings of the launcher.
const SETTINGS_SCRIPT: &str = "window.__launcherSettings?.();";

/// Page hooks for a demo file over the page, and for one that goes away again.
const DRAG_SCRIPT: &str = "window.__launcherDrag?.(true);";
const DRAG_END_SCRIPT: &str = "window.__launcherDrag?.(false);";

/// Hook of the viewer page that stops the demo while somebody looks at the list.
const PAUSE_SCRIPT: &str = "window.__pauseDemo?.();";

/// Origin of the page served by the custom protocol.
const APP_ORIGIN: &str = "http://launcher.localhost";

/// External pages that the footer links open in the default browser.
const EXTERNAL_LINKS: [&str; 1] = ["https://github.com/jxtt-dev/rust_demo_preview"];

/// True when a URL is one of the external pages in the footer.
fn is_external_link(url: &str) -> bool {
    EXTERNAL_LINKS.contains(&url)
}

/// Open a footer link in the default browser.
///
/// A failure only means that the browser did not start.
fn open_link_in_browser(url: &str) {
    if is_external_link(url) {
        let _ = open::that(url);
    }
}

/// True when a URL belongs to the launcher page origin.
///
/// The scheme and the host name are case-insensitive.
fn is_app_url(url: &str) -> bool {
    let Some(prefix) = url.get(..APP_ORIGIN.len()) else {
        return false;
    };
    if !prefix.eq_ignore_ascii_case(APP_ORIGIN) {
        return false;
    }
    matches!(
        url[APP_ORIGIN.len()..].chars().next(),
        None | Some('/' | '?' | '#')
    )
}

/// Content type of the HTML page.
const HTML_TYPE: &str = "text/html; charset=utf-8";

/// Content type of the style sheet.
const CSS_TYPE: &str = "text/css; charset=utf-8";

/// Content type of the script.
const JS_TYPE: &str = "text/javascript; charset=utf-8";

/// Content type of the icon.
const ICON_TYPE: &str = "image/x-icon";

/// Content type of the not-found body.
const TEXT_TYPE: &str = "text/plain; charset=utf-8";

/// Cache policy of the embedded files. They change only with a new build.
const EMBEDDED_CACHE: &str = "no-cache";

/// Body of a missing-asset reply.
const NOT_FOUND_BODY: &[u8] = b"Not found";

/// HTML page.
const INDEX_HTML: &[u8] = include_bytes!("../web/index.html");

/// Style sheet.
const STYLES_CSS: &[u8] = include_bytes!("../web/styles.css");

/// Frontend script.
const APP_JS: &[u8] = include_bytes!("../web/app.js");

/// Trim timeline script.
const TRIM_JS: &[u8] = include_bytes!("../web/trim.js");

/// Embedded text and picture script.
const TEXT_JS: &[u8] = include_bytes!("../web/text.js");

/// Embedded details panel script.
const DETAILS_JS: &[u8] = include_bytes!("../web/details.js");

/// Window icon and favicon.
const FAVICON_ICO: &[u8] = include_bytes!("../assets/rust_demo_preview_icon.ico");

/// Start of the only other pages that the viewer opens: Steam profiles.
const STEAM_PROFILE: &str = "https://steamcommunity.com/profiles/";

/// Page of the author, linked in the viewer settings.
const AUTHOR_PAGE: &str = "https://github.com/jxtt-dev";

/// What the viewer page asks its window for. `docs/live-playback.md` lists the
/// requests, and `demo_viewer/src/state/host.ts` sends them.
#[derive(Debug, PartialEq, Eq)]
enum ViewerRequest<'a> {
    /// Full screen on or off.
    Fullscreen,
    /// Open a page in the default browser.
    Open(&'a str),
    /// Show the launcher, or its settings.
    Launcher { settings: bool },
    /// Put the arrow at a point of the page, in pixels of the display.
    Cursor(PhysicalPosition<u32>),
    /// The person is at this time of a demo, in milliseconds.
    At { ms: u64, name: &'a str },
    /// Keep a copy of a value that the page stores.
    Keep { key: &'a str, text: &'a str },
}

impl<'a> ViewerRequest<'a> {
    fn parse(request: &'a str) -> Option<Self> {
        let (name, value) = request
            .split_once(':')
            .map_or((request, None), |(name, value)| (name, Some(value)));
        match (name, value) {
            ("fullscreen", None) => Some(Self::Fullscreen),
            ("open", Some(url)) => is_viewer_link(url).then_some(Self::Open(url)),
            ("launcher", None) => Some(Self::Launcher { settings: false }),
            ("launcher", Some("settings")) => Some(Self::Launcher { settings: true }),
            ("cursor", Some(point)) => {
                let (x, y) = point.split_once(',')?;
                let point = PhysicalPosition::new(x.parse().ok()?, y.parse().ok()?);
                Some(Self::Cursor(point))
            }
            ("at", Some(place)) => {
                let (ms, name) = place.split_once(':')?;
                let ms = ms.parse().ok()?;
                Some(Self::At { ms, name })
            }
            ("keep", Some(value)) => {
                let (key, text) = value.split_once(':')?;
                Some(Self::Keep { key, text })
            }
            _ => None,
        }
    }
}

/// True when the viewer may open this page in the default browser.
fn is_viewer_link(url: &str) -> bool {
    url == AUTHOR_PAGE
        || url
            .strip_prefix(STEAM_PROFILE)
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()))
}

/// Events sent from the webviews to the event loop.
enum UserEvent {
    /// Raw JSON request body from the launcher page.
    Ipc(String),
    /// Short request from the viewer page.
    Viewer(String),
    /// New title of the viewer page.
    ViewerTitle(String),
    /// A download of the viewer page ended here, or failed.
    ViewerSaved(Option<PathBuf>),
    /// Files are over the launcher page, dropped, or gone again.
    Drag(DragDropEvent),
    /// The launcher page is drawn, or it had its time.
    Show,
}

/// Window startup failure.
#[derive(Debug, thiserror::Error)]
pub(crate) enum StartupError {
    /// The window could not be created.
    #[error("cannot create the window: {source}")]
    Window {
        /// Cause.
        #[source]
        source: tao::error::OsError,
    },
    /// The data folder could not be created.
    #[error("cannot create the webview data folder: {source}")]
    DataDirectory {
        /// Cause.
        #[source]
        source: std::io::Error,
    },
    /// The webview could not be created.
    #[error("cannot create the page (WebView2): {source}")]
    WebView {
        /// Cause.
        #[source]
        source: wry::Error,
    },
}

/// Open viewer window. The webview goes before the window that holds it.
struct Viewer {
    webview: WebView,
    window: Window,
}

/// Both windows and the state behind them.
struct App {
    state: LauncherState,
    webview: WebView,
    window: Window,
    viewer: Option<Viewer>,
    /// Data folder that both webviews share.
    web_context: WebContext,
    proxy: EventLoopProxy<UserEvent>,
    /// The launcher window was shown once. It is white before its page is there.
    shown: bool,
}

impl App {
    /// Run one request of the launcher page and send its JSON reply. Returns
    /// true to end the program.
    fn handle_ipc(&mut self, raw: &str, target: &EventLoopWindowTarget<UserEvent>) -> bool {
        let (id, payload) = match rpc::dispatch(&mut self.state, raw) {
            RpcAction::Reply { id, payload } => (id, payload),
            RpcAction::BrowseFolder {
                id,
                kind,
                start_dir,
            } => {
                // The native folder dialog is modal, so blocking the event loop
                // here until the user answers is intended.
                let picked = rfd::FileDialog::new()
                    .set_directory(&start_dir)
                    .set_parent(&self.window)
                    .pick_folder();
                (id, self.state.apply_browsed_folder(kind, picked))
            }
            RpcAction::OpenFile { id } => {
                // Modal like the folder dialog.
                let picked = rfd::FileDialog::new()
                    .add_filter("Demos", &WATCHABLE)
                    .set_parent(&self.window)
                    .pick_file();
                let payload =
                    picked.map_or_else(rpc::cancelled, |path| self.open_file(&path, target));
                (id, payload)
            }
            RpcAction::Watch { id, target: demo } => (id, self.watch(&demo, target)),
            RpcAction::Close => return true,
        };
        // A download of the models stops the viewer.
        if self.viewer.is_some() && !self.state.viewer_window_open() {
            self.viewer = None;
        }
        send_reply(&self.webview, id, &payload);
        false
    }

    /// Show a demo in the viewer window, which opens when it is not there.
    fn watch(&mut self, demo: &WatchTarget, target: &EventLoopWindowTarget<UserEvent>) -> Value {
        if let Some(viewer) = &self.viewer {
            // A page that is still loading has no hook yet and starts again.
            let script = format!(
                "((name, start, again, url) => window.__openDemo ? window.__openDemo(name, start, again) : location.replace(url))(...{});",
                rpc::escape_js_json(
                    &json!([demo.name, demo.start_ms, demo.again, demo.url]).to_string()
                ),
            );
            let _ = viewer.webview.evaluate_script(&script);
            viewer.window.set_minimized(false);
            viewer.window.set_focus();
            return json!({ "ok": true });
        }
        let kept = self.state.kept_script();
        match open_viewer(demo, &kept, target, &mut self.web_context, &self.proxy) {
            Ok(viewer) => {
                self.viewer = Some(viewer);
                self.state.viewer_window_opened();
                json!({ "ok": true })
            }
            Err(error) => rpc::failure(format!("{error}.")),
        }
    }

    /// Watch a file of any folder. Returns the reply for the page.
    fn open_file(&mut self, path: &Path, target: &EventLoopWindowTarget<UserEvent>) -> Value {
        match rpc::for_window(self.state.open_file(path)) {
            Ok(demo) => self.watch(&demo, target),
            Err(payload) => payload,
        }
    }

    /// Files that somebody drags over the launcher page, and drops there.
    fn handle_drag(&mut self, event: DragDropEvent, target: &EventLoopWindowTarget<UserEvent>) {
        let watchable = |path: &PathBuf| watchable_name(path).is_some();
        match event {
            DragDropEvent::Enter { paths, .. } if paths.iter().any(watchable) => {
                let _ = self.webview.evaluate_script(DRAG_SCRIPT);
            }
            DragDropEvent::Drop { mut paths, .. } => {
                let index = paths.iter().position(watchable).unwrap_or(0);
                if paths.is_empty() {
                    return;
                }
                let payload = self.open_file(&paths.swap_remove(index), target);
                let payload = rpc::escape_js_json(&payload.to_string());
                let script = format!("window.__launcherDropped?.({payload});");
                let _ = self.webview.evaluate_script(&script);
            }
            DragDropEvent::Leave => {
                let _ = self.webview.evaluate_script(DRAG_END_SCRIPT);
            }
            _ => {}
        }
    }

    /// Run one request of the viewer page.
    fn handle_viewer(&mut self, request: &str) {
        let (Some(viewer), Some(request)) = (&self.viewer, ViewerRequest::parse(request)) else {
            return;
        };
        match request {
            ViewerRequest::Fullscreen => {
                let next = match viewer.window.fullscreen() {
                    Some(_) => None,
                    None => Some(Fullscreen::Borderless(None)),
                };
                viewer.window.set_fullscreen(next);
            }
            ViewerRequest::Open(url) => {
                // A failure only means that the browser did not start.
                let _ = open::that(url);
            }
            ViewerRequest::Launcher { settings } => {
                let _ = viewer.webview.evaluate_script(PAUSE_SCRIPT);
                self.show_launcher();
                if settings {
                    let _ = self.webview.evaluate_script(SETTINGS_SCRIPT);
                }
            }
            ViewerRequest::Cursor(point) => {
                let size = viewer.window.inner_size();
                if point.x < size.width && point.y < size.height {
                    let _ = viewer.window.set_cursor_position(point);
                }
            }
            ViewerRequest::At { ms, name } => self.state.set_place(name, ms),
            ViewerRequest::Keep { key, text } => self.state.keep_for_viewer(key, text),
        }
    }

    /// Bring the launcher window to the front, also when it was closed.
    fn show_launcher(&self) {
        self.window.set_visible(true);
        self.window.set_minimized(false);
        self.window.set_focus();
        let _ = self.webview.evaluate_script(SHOWN_SCRIPT);
    }

    /// Close one window. Returns true to end the program.
    fn close(&mut self, id: WindowId) -> bool {
        if self
            .viewer
            .as_ref()
            .is_some_and(|viewer| viewer.window.id() == id)
        {
            self.viewer = None;
            self.state.viewer_window_closed();
            if self.window.is_visible() {
                return false;
            }
            if self.state.has_running_child() || self.state.viewer_running() {
                // A job or a demo in the browser goes on, so a window must be there.
                self.window.set_visible(true);
                let _ = self.webview.evaluate_script(SHOWN_SCRIPT);
                return false;
            }
            return true;
        }
        if self.viewer.is_some() {
            // The viewer needs the server of this program.
            self.window.set_visible(false);
            return false;
        }
        // The page asks for confirmation before it calls `close_window`.
        let script = if self.state.has_running_child() {
            CLOSE_WITH_JOB_SCRIPT
        } else if self.state.viewer_running() {
            CLOSE_WITH_BROWSER_SCRIPT
        } else {
            return true;
        };
        let _ = self.webview.evaluate_script(script);
        false
    }
}

/// Run the program until its last window closes.
///
/// Returns an error when the window or the webview cannot start.
pub(crate) fn run() -> Result<(), StartupError> {
    let mut builder = EventLoopBuilder::<UserEvent>::with_user_event();
    let event_loop = builder.build();
    let proxy = event_loop.create_proxy();
    let window = build_window(&event_loop)?;
    let data_dir = paths::webview_data_dir();
    fs::create_dir_all(&data_dir).map_err(|source| StartupError::DataDirectory { source })?;
    let mut web_context = WebContext::new(Some(data_dir));
    let webview = build_launcher_webview(&window, &mut web_context, &proxy)?;
    let mut app = App {
        state: LauncherState::new(
            &paths::project_root(),
            &paths::data_dir(),
            demo_parser_assets::installed_clients(),
        ),
        webview,
        window,
        viewer: None,
        web_context,
        proxy,
        shown: false,
    };
    let late = app.proxy.clone();
    std::thread::spawn(move || {
        // A page that never loads still needs a window to close.
        std::thread::sleep(SHOW_LIMIT);
        let _ = late.send_event(UserEvent::Show);
    });
    event_loop.run(move |event, target, control_flow| {
        // Tao defaults to `Poll`, which keeps the thread busy. Wait for the
        // next message instead; events still wake the loop.
        *control_flow = ControlFlow::Wait;
        let exit = match event {
            Event::UserEvent(UserEvent::Ipc(raw)) => app.handle_ipc(&raw, target),
            Event::UserEvent(UserEvent::Viewer(request)) => {
                app.handle_viewer(&request);
                false
            }
            Event::UserEvent(UserEvent::Show) => {
                if !app.shown {
                    app.shown = true;
                    app.window.set_visible(true);
                    app.window.set_focus();
                }
                false
            }
            Event::UserEvent(UserEvent::Drag(event)) => {
                app.handle_drag(event, target);
                false
            }
            Event::UserEvent(UserEvent::ViewerTitle(title)) => {
                if let Some(viewer) = &app.viewer {
                    viewer.window.set_title(&title);
                }
                false
            }
            Event::UserEvent(UserEvent::ViewerSaved(path)) => {
                if let Some(viewer) = &app.viewer {
                    let _ = viewer
                        .webview
                        .evaluate_script(&saved_script(path.as_deref()));
                }
                false
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => app.close(window_id),
            _ => false,
        };
        if exit {
            app.state.shutdown();
            *control_flow = ControlFlow::Exit;
        }
    });
}

/// Build the page of the launcher window.
fn build_launcher_webview(
    window: &Window,
    web_context: &mut WebContext,
    proxy: &EventLoopProxy<UserEvent>,
) -> Result<WebView, StartupError> {
    let proxy = proxy.clone();
    let loaded = proxy.clone();
    let drags = proxy.clone();
    WebViewBuilder::new_with_web_context(web_context)
        .with_additional_browser_args(BROWSER_ARGS)
        .with_background_color(BACKGROUND_COLOR)
        .with_on_page_load_handler(move |event, _url| {
            if matches!(event, PageLoadEvent::Finished) {
                let _ = loaded.send_event(UserEvent::Show);
            }
        })
        .with_browser_accelerator_keys(false)
        .with_drag_drop_handler(move |event| {
            if !matches!(event, DragDropEvent::Over { .. }) {
                let _ = drags.send_event(UserEvent::Drag(event));
            }
            true
        })
        .with_custom_protocol(PROTOCOL.to_owned(), |_id, request| {
            asset_response(request.uri().path())
        })
        // This handler is what blocks top-level navigation away from the page.
        .with_navigation_handler(|url| {
            if is_app_url(&url) {
                return true;
            }
            open_link_in_browser(&url);
            false
        })
        .with_new_window_req_handler(|url, _features| {
            open_link_in_browser(&url);
            NewWindowResponse::Deny
        })
        .with_ipc_handler(move |request| {
            // A send failure only means that the event loop has stopped.
            let _ = proxy.send_event(UserEvent::Ipc(request.into_body()));
        })
        .with_url(INITIAL_URL)
        .build(window)
        .map_err(|source| StartupError::WebView { source })
}

/// Open the viewer window. `kept` is a script with what the page remembers.
///
/// Call this from the event loop only: a webview cannot be built inside the
/// callback of another one.
fn open_viewer(
    demo: &WatchTarget,
    kept: &str,
    target: &EventLoopWindowTarget<UserEvent>,
    web_context: &mut WebContext,
    proxy: &EventLoopProxy<UserEvent>,
) -> Result<Viewer, StartupError> {
    let (width, height) = MIN_VIEWER_SIZE;
    let window = WindowBuilder::new()
        .with_title(WINDOW_TITLE)
        .with_inner_size(LogicalSize::new(WINDOW_WIDTH, WINDOW_HEIGHT))
        .with_min_inner_size(LogicalSize::new(width, height))
        .with_maximized(true)
        .with_theme(Some(Theme::Dark))
        .with_window_icon(decode_window_icon(FAVICON_ICO))
        .build(target)
        .map_err(|source| StartupError::Window { source })?;
    let origin = demo.url.split('?').next().unwrap_or_default().to_owned();
    let page = origin.clone();
    let titles = proxy.clone();
    let downloads = proxy.clone();
    let proxy = proxy.clone();
    let webview = WebViewBuilder::new_with_web_context(web_context)
        .with_additional_browser_args(BROWSER_ARGS)
        .with_initialization_script(display_script(refresh_rate(&window)))
        .with_initialization_script(kept)
        .with_background_color(BACKGROUND_COLOR)
        // Ctrl+W, F5, and the like belong to a browser. Ctrl and W fly here.
        .with_browser_accelerator_keys(false)
        .with_navigation_handler(move |url| url.starts_with(&page))
        .with_new_window_req_handler(|_url, _features| NewWindowResponse::Deny)
        .with_document_title_changed_handler(move |title| {
            let _ = titles.send_event(UserEvent::ViewerTitle(title));
        })
        .with_download_completed_handler(move |_url, path, _success| {
            let _ = downloads.send_event(UserEvent::ViewerSaved(path));
        })
        .with_ipc_handler(move |request| {
            if request.uri().to_string().starts_with(&origin) {
                let _ = proxy.send_event(UserEvent::Viewer(request.into_body()));
            }
        })
        .with_url(&demo.url)
        .with_focused(true)
        .build(&window)
        .map_err(|source| StartupError::WebView { source })?;
    Ok(Viewer { webview, window })
}

/// Script that tells the viewer page the name and the folder of a saved file.
fn saved_script(path: Option<&Path>) -> String {
    let name = path.and_then(Path::file_name).map(OsStr::to_string_lossy);
    let folder = path
        .and_then(Path::parent)
        .and_then(Path::file_name)
        .map_or_default(OsStr::to_string_lossy);
    format!(
        "window.__fileSaved?.({}, {});",
        rpc::escape_js_json(&json!(name).to_string()),
        rpc::escape_js_json(&json!(folder).to_string())
    )
}

/// Build the window with the launcher size, title, and icon.
fn build_window(event_loop: &EventLoopWindowTarget<UserEvent>) -> Result<Window, StartupError> {
    WindowBuilder::new()
        .with_title(WINDOW_TITLE)
        .with_inner_size(LogicalSize::new(WINDOW_WIDTH, WINDOW_HEIGHT))
        .with_min_inner_size(LogicalSize::new(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT))
        .with_visible(false)
        .with_theme(Some(Theme::Dark))
        .with_window_icon(decode_window_icon(FAVICON_ICO))
        .build(event_loop)
        .map_err(|source| StartupError::Window { source })
}

/// Send one reply to the waiting JavaScript promise.
fn send_reply(webview: &WebView, id: u64, payload: &Value) {
    let json = rpc::escape_js_json(&payload.to_string());
    let script = format!("window.__launcherResolve({id}, {json});");
    // A failed call only means that the page is gone; the reply is then unused.
    let _ = webview.evaluate_script(&script);
}

/// Build the HTTP reply for one asset path.
fn asset_response(path: &str) -> Response<Cow<'static, [u8]>> {
    let Some((bytes, content_type)) = embedded_asset(path) else {
        return not_found_response();
    };
    let mut response = Response::new(Cow::Borrowed(bytes));
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(EMBEDDED_CACHE));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

/// Reply for an unknown asset path.
fn not_found_response() -> Response<Cow<'static, [u8]>> {
    let mut response = Response::new(Cow::Borrowed(NOT_FOUND_BODY));
    *response.status_mut() = StatusCode::NOT_FOUND;
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(TEXT_TYPE));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

/// Bytes and content type of one embedded asset path.
fn embedded_asset(path: &str) -> Option<(&'static [u8], &'static str)> {
    match path {
        "/" | "/index.html" => Some((INDEX_HTML, HTML_TYPE)),
        "/styles.css" => Some((STYLES_CSS, CSS_TYPE)),
        "/app.js" => Some((APP_JS, JS_TYPE)),
        "/trim.js" => Some((TRIM_JS, JS_TYPE)),
        "/text.js" => Some((TEXT_JS, JS_TYPE)),
        "/details.js" => Some((DETAILS_JS, JS_TYPE)),
        "/favicon.ico" => Some((FAVICON_ICO, ICON_TYPE)),
        _ => None,
    }
}

/// RGBA pixels of one decoded icon image.
struct RgbaImage {
    /// Pixel bytes in RGBA order.
    rgba: Vec<u8>,
    /// Pixel width.
    width: u32,
    /// Pixel height.
    height: u32,
}

/// Largest icon image that decodes from `.ico` bytes.
fn decode_largest_image(bytes: &[u8]) -> Option<RgbaImage> {
    let directory = ico::IconDir::read(Cursor::new(bytes)).ok()?;
    let mut entries: Vec<&ico::IconDirEntry> = directory.entries().iter().collect();
    entries.sort_by_key(|entry| {
        std::cmp::Reverse(u64::from(entry.width()) * u64::from(entry.height()))
    });
    entries.iter().find_map(|entry| {
        let image = entry.decode().ok()?;
        Some(RgbaImage {
            rgba: image.rgba_data().to_vec(),
            width: image.width(),
            height: image.height(),
        })
    })
}

/// Window icon from `.ico` bytes, or `None` when no entry decodes.
fn decode_window_icon(bytes: &[u8]) -> Option<Icon> {
    let image = decode_largest_image(bytes)?;
    Icon::from_rgba(image.rgba, image.width, image.height).ok()
}

#[cfg(test)]
mod tests {
    use super::{
        AUTHOR_PAGE, EXTERNAL_LINKS, PhysicalPosition, ViewerRequest, decode_largest_image,
        embedded_asset, is_app_url, is_external_link, is_viewer_link, saved_script,
    };
    use std::path::Path;

    #[test]
    fn the_viewer_learns_where_a_file_was_saved() {
        let path = Path::new("D:/files/Downloads/raid_17-50.png");
        assert_eq!(
            saved_script(Some(path)),
            r#"window.__fileSaved?.("raid_17-50.png", "Downloads");"#
        );
        assert_eq!(saved_script(None), r#"window.__fileSaved?.(null, "");"#);
    }

    #[test]
    fn the_viewer_asks_for_known_things_only() {
        let link = format!("open:{AUTHOR_PAGE}");
        for (request, expected) in [
            ("fullscreen", ViewerRequest::Fullscreen),
            (&link, ViewerRequest::Open(AUTHOR_PAGE)),
            ("launcher", ViewerRequest::Launcher { settings: false }),
            (
                "launcher:settings",
                ViewerRequest::Launcher { settings: true },
            ),
            (
                "cursor:1200,35",
                ViewerRequest::Cursor(PhysicalPosition::new(1200, 35)),
            ),
            (
                "at:754000:a b.dem",
                ViewerRequest::At {
                    ms: 754_000,
                    name: "a b.dem",
                },
            ),
            (
                "keep:rust-demo-preview.clans:{\"savedAt\":1}",
                ViewerRequest::Keep {
                    key: "rust-demo-preview.clans",
                    text: "{\"savedAt\":1}",
                },
            ),
        ] {
            assert_eq!(ViewerRequest::parse(request), Some(expected), "{request}");
        }
        for request in [
            "",
            "fullscreen:1",
            "open",
            "open:file:///C:/Windows/notepad.exe",
            "launcher:other",
            "cursor",
            "cursor:1",
            "cursor:-1,5",
            "cursor:1.5,5",
            "cursor:1,5,9",
            "at:754000",
            "at:-1:a.dem",
            "keep:rust-demo-preview.clans",
        ] {
            assert_eq!(ViewerRequest::parse(request), None, "{request}");
        }
    }

    #[test]
    fn app_urls_match_case_insensitively() {
        for url in [
            "http://launcher.localhost",
            "http://launcher.localhost/index.html",
            "HTTP://LAUNCHER.LOCALHOST/index.html",
            "http://launcher.localhost?x=1",
            "http://launcher.localhost#view",
        ] {
            assert!(is_app_url(url), "{url}");
        }
        for url in [
            "",
            "https://launcher.localhost/index.html",
            "http://launcher.localhost.evil/index.html",
            "http://launcher.localhostx/",
            "launcher://localhost/index.html",
        ] {
            assert!(!is_app_url(url), "{url}");
        }
    }

    #[test]
    fn only_the_footer_links_are_external() {
        for url in EXTERNAL_LINKS {
            assert!(is_external_link(url), "{url}");
        }
        for url in [
            "",
            "https://github.com/jxtt-dev",
            "https://github.com/jxtt-dev/rust_demo_preview/",
            "http://github.com/jxtt-dev/rust_demo_preview",
            "https://github.com/jxtt-dev/rust_demo_preview/blob/main/README.md",
            "http://launcher.localhost/index.html",
        ] {
            assert!(!is_external_link(url), "{url}");
        }
    }

    #[test]
    fn the_viewer_opens_steam_profiles_only() {
        for url in [
            AUTHOR_PAGE,
            "https://steamcommunity.com/profiles/76561190000000001",
        ] {
            assert!(is_viewer_link(url), "{url}");
        }
        for url in [
            "",
            "https://steamcommunity.com/profiles/",
            "https://steamcommunity.com/profiles/1/../../login",
            "https://steamcommunity.com.evil/profiles/1",
            "file:///C:/Windows/notepad.exe",
        ] {
            assert!(!is_viewer_link(url), "{url}");
        }
    }

    #[test]
    fn embedded_assets_cover_only_the_served_paths() {
        for path in [
            "/",
            "/index.html",
            "/styles.css",
            "/app.js",
            "/trim.js",
            "/text.js",
            "/details.js",
            "/favicon.ico",
        ] {
            assert!(embedded_asset(path).is_some(), "{path}");
        }
        for path in ["", "/../app.js", "/app.js?x=1", "/launcher"] {
            assert!(embedded_asset(path).is_none(), "{path}");
        }
    }

    #[test]
    fn largest_icon_entry_decodes() {
        let mut directory = ico::IconDir::new(ico::ResourceType::Icon);
        for (size, color) in [(1_u32, [255_u8, 0, 0, 255]), (2, [0, 255, 0, 255])] {
            let pixels = color.repeat(usize::try_from(size * size).expect("small square"));
            let image = ico::IconImage::from_rgba_data(size, size, pixels);
            directory.add_entry(ico::IconDirEntry::encode(&image).expect("encode icon"));
        }
        let mut bytes = Vec::new();
        directory.write(&mut bytes).expect("write icon");
        let largest = decode_largest_image(&bytes).expect("decode icon");
        assert_eq!((largest.width, largest.height), (2, 2));
        assert_eq!(largest.rgba.len(), 16);
    }
}
