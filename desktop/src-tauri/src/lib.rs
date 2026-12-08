pub mod bridge;
mod card_surface;
pub mod config;
mod desktop_backdrop;
pub mod realtime;
mod session;
pub mod tray;
pub mod window_mode;

use bridge::{ApiReply, ApiRequest, CookieUpdate};
use config::{ConnectionStatus, DesktopConfig, DesktopState, SessionStore, WindowMode};
use session::{Credentials, SessionEffects, SessionEvent, WindowsSession};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{watch, Mutex};
use window_mode::DisplayInteractionState;

pub(crate) struct RuntimeState {
    config: DesktopConfig,
    session: WindowsSession<SessionStore>,
    shortcut_error: Option<String>,
    display_interaction: DisplayInteractionState,
    ignore_cursor_events: bool,
}

impl RuntimeState {
    fn desktop_state(&self) -> DesktopState {
        DesktopState::from_config(
            &self.config,
            self.session.connection(),
            self.shortcut_error.as_deref(),
        )
    }
}

struct TauriSessionEffects<'a> {
    app: &'a AppHandle,
    reconnect: &'a watch::Sender<u64>,
}

impl SessionEffects for TauriSessionEffects<'_> {
    fn emit(&self, event: SessionEvent) {
        match event {
            SessionEvent::Connection(status) => {
                let _ = self.app.emit(
                    "daywheel://connection",
                    serde_json::json!({ "status": status }),
                );
            }
            SessionEvent::Reconnect => {
                self.reconnect
                    .send_modify(|version| *version = version.wrapping_add(1));
            }
            SessionEvent::Unauthorized => {
                let _ = self.app.emit("daywheel://unauthorized", ());
            }
        }
    }
}

pub struct AppState {
    inner: Mutex<RuntimeState>,
    config_dir: PathBuf,
    client: reqwest::Client,
    reconnect: watch::Sender<u64>,
    mode_changes: watch::Sender<u64>,
    card_surface: card_surface::CardSurface,
}

impl AppState {
    fn new(config_dir: PathBuf) -> Result<Self, String> {
        let config = DesktopConfig::load(&config_dir)?;
        let session = WindowsSession::load(&config.server_url, SessionStore::new(&config_dir))?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| "Could not initialize HTTP client")?;
        let (reconnect, _) = watch::channel(0);
        let (mode_changes, _) = watch::channel(0);
        let ignore_cursor_events = config.mode == WindowMode::Display;
        Ok(Self {
            inner: Mutex::new(RuntimeState {
                config,
                session,
                shortcut_error: None,
                display_interaction: DisplayInteractionState::default(),
                ignore_cursor_events,
            }),
            config_dir,
            client,
            reconnect,
            mode_changes,
            card_surface: card_surface::CardSurface::default(),
        })
    }

    async fn credentials(&self) -> Credentials {
        self.inner.lock().await.session.credentials()
    }

    fn session_effects<'a>(&'a self, app: &'a AppHandle) -> TauriSessionEffects<'a> {
        TauriSessionEffects {
            app,
            reconnect: &self.reconnect,
        }
    }

    fn request_reconnect(&self) {
        self.reconnect
            .send_modify(|version| *version = version.wrapping_add(1));
    }

    fn emit_desktop_state(&self, app: &AppHandle, current: &RuntimeState) {
        tray::sync_tray_checks(app, &current.config);
        let _ = app.emit("daywheel://state-changed", current.desktop_state());
    }

    async fn set_connection(
        &self,
        app: &AppHandle,
        credentials: &Credentials,
        status: ConnectionStatus,
    ) {
        self.inner.lock().await.session.set_connection(
            credentials,
            status,
            &self.session_effects(app),
        );
    }

    async fn apply_cookie_update(
        &self,
        app: &AppHandle,
        credentials: &Credentials,
        update: CookieUpdate,
    ) -> Result<(), String> {
        self.inner.lock().await.session.apply_cookie(
            credentials,
            update,
            &self.session_effects(app),
        )
    }

    async fn invalidate_session(
        &self,
        app: &AppHandle,
        credentials: &Credentials,
    ) -> Result<(), String> {
        self.inner
            .lock()
            .await
            .session
            .invalidate(credentials, &self.session_effects(app))
    }

    async fn with_current_session<T>(
        &self,
        credentials: &Credentials,
        action: impl FnOnce() -> T,
    ) -> Option<T> {
        // Keep the lock through delivery so a switch/logout cannot race an event.
        self.inner
            .lock()
            .await
            .session
            .with_current(credentials, action)
    }

    async fn was_connected(&self, credentials: &Credentials) -> bool {
        self.inner.lock().await.session.was_connected(credentials)
    }
}

fn main_window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "Main window is unavailable".into())
}

#[tauri::command]
async fn api_request(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    request: ApiRequest,
) -> Result<ApiReply, String> {
    bridge::execute_api_request(&app, state.inner(), request).await
}

#[tauri::command]
async fn get_desktop_state(state: State<'_, Arc<AppState>>) -> Result<DesktopState, String> {
    let current = state.inner.lock().await;
    Ok(current.desktop_state())
}

#[tauri::command(rename_all = "camelCase")]
async fn set_server_url(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    server_url: String,
) -> Result<DesktopState, String> {
    let mut current = state.inner.lock().await;
    let mut config = current.config.clone();
    current.session.switch_server(
        &server_url,
        |normalized| {
            config.server_url = normalized.to_owned();
            config.save(&state.config_dir)
        },
        &state.session_effects(&app),
    )?;
    current.config = config;
    Ok(current.desktop_state())
}

#[tauri::command]
async fn set_window_mode(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    mode: WindowMode,
) -> Result<DesktopState, String> {
    window_mode::apply_window_mode(&app, &state, mode).await
}

#[tauri::command]
async fn set_opacity(
    state: State<'_, Arc<AppState>>,
    opacity: f64,
) -> Result<DesktopState, String> {
    if !opacity.is_finite() {
        return Err("Opacity must be finite".into());
    }
    let mut current = state.inner.lock().await;
    let mut config = current.config.clone();
    config.opacity = opacity.clamp(0.35, 1.0);
    config.save(&state.config_dir)?;
    current.config = config;
    // DesktopApp renders --desktop-opacity from the returned state.
    Ok(current.desktop_state())
}

#[tauri::command(rename_all = "camelCase")]
async fn set_always_on_top(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    always_on_top: bool,
) -> Result<DesktopState, String> {
    update_always_on_top(&app, &state, Some(always_on_top)).await
}

// None toggles under the same lock used by explicit command updates.
async fn update_always_on_top(
    app: &AppHandle,
    state: &AppState,
    value: Option<bool>,
) -> Result<DesktopState, String> {
    let mut current = state.inner.lock().await;
    let always_on_top = value.unwrap_or(!current.config.always_on_top);
    let mut config = current.config.clone();
    config.always_on_top = always_on_top;
    let window = main_window(app)?;
    window
        .set_always_on_top(always_on_top)
        .map_err(|_| "Could not change window stacking")?;
    if let Err(error) = config.save(&state.config_dir) {
        let _ = window.set_always_on_top(current.config.always_on_top);
        tray::sync_tray_checks(app, &current.config);
        return Err(error);
    }
    current.config = config;
    state.emit_desktop_state(app, &current);
    Ok(current.desktop_state())
}

#[tauri::command]
async fn set_autostart(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    autostart: bool,
) -> Result<DesktopState, String> {
    update_autostart(&app, &state, Some(autostart)).await
}

async fn update_autostart(
    app: &AppHandle,
    state: &AppState,
    value: Option<bool>,
) -> Result<DesktopState, String> {
    let mut current = state.inner.lock().await;
    let autostart = value.unwrap_or(!current.config.autostart);
    let mut config = current.config.clone();
    config.autostart = autostart;
    let manager = app.autolaunch();
    let previous = manager
        .is_enabled()
        .map_err(|_| "Could not read autostart registration")?;
    if autostart {
        manager.enable()
    } else {
        manager.disable()
    }
    .map_err(|_| "Could not change autostart registration")?;
    if let Err(error) = config.save(&state.config_dir) {
        let _ = if previous {
            manager.enable()
        } else {
            manager.disable()
        };
        tray::sync_tray_checks(app, &current.config);
        return Err(error);
    }
    current.config = config;
    state.emit_desktop_state(app, &current);
    Ok(current.desktop_state())
}

#[tauri::command]
async fn open_web_url(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<(), String> {
    bridge::validate_api_path(&path)?;
    let current = state.inner.lock().await;
    if current.config.server_url.is_empty() {
        return Err("Configure a server URL first".into());
    }
    app.opener()
        .open_url(
            format!("{}{}", current.config.server_url, path),
            None::<&str>,
        )
        .map_err(|_| "Could not open web URL".into())
}

#[tauri::command]
async fn start_dragging(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    if state.inner.lock().await.config.mode == WindowMode::Display {
        return Ok(());
    }
    main_window(&app)?
        .start_dragging()
        .map_err(|_| "Could not start window drag".into())
}

#[tauri::command]
fn ws_reconnect(state: State<'_, Arc<AppState>>) {
    state.request_reconnect();
}

#[tauri::command]
fn notify_reminder(app: AppHandle, reminder: serde_json::Value) -> Result<(), String> {
    let text = serde_json::to_string(&reminder).map_err(|_| "Invalid reminder")?;
    match realtime::parse_realtime_message(&text) {
        Some(realtime::RealtimeMessage::Reminder { title, body, .. }) => {
            realtime::show_reminder(&app, &title, &body)
        }
        _ => Err("Invalid reminder".into()),
    }
}

#[tauri::command]
async fn clear_session(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    state
        .inner
        .lock()
        .await
        .session
        .clear(&state.session_effects(&app))
}

fn register_mode_shortcut(app: &AppHandle, shortcut: &str) -> Result<(), String> {
    let shortcut = shortcut
        .parse::<Shortcut>()
        .map_err(|error| error.to_string())?;
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            let app = app.clone();
            let state = app.state::<Arc<AppState>>().inner().clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = window_mode::toggle_window_mode(&app, &state).await {
                    tray::report_action_error(&app, error);
                }
            });
        })
        .map_err(|error| error.to_string())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            api_request,
            get_desktop_state,
            set_server_url,
            set_window_mode,
            set_opacity,
            set_always_on_top,
            set_autostart,
            open_web_url,
            start_dragging,
            card_surface::initialize_card_surface,
            card_surface::refresh_card_viewport,
            card_surface::set_card_regions,
            desktop_backdrop::capture_card_backdrop,
            card_surface::save_card_position,
            ws_reconnect,
            notify_reminder,
            clear_session
        ])
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let state = Arc::new(AppState::new(config_dir).map_err(std::io::Error::other)?);
            let mut config = state.inner.blocking_lock().config.clone();
            let window = app
                .get_webview_window("main")
                .ok_or("Main window is unavailable")?;
            window.set_size(tauri::LogicalSize::new(
                config.window_width,
                config.window_height,
            ))?;
            if let (Some(x), Some(y)) = (config.window_x, config.window_y) {
                let (x, y) = window_mode::clamp_to_available_monitors(&window, x, y)
                    .map_err(std::io::Error::other)?;
                window.set_position(tauri::PhysicalPosition::new(x, y))?;
                if (Some(x), Some(y)) != (config.window_x, config.window_y) {
                    config.window_x = Some(x);
                    config.window_y = Some(y);
                    config
                        .save(&state.config_dir)
                        .map_err(std::io::Error::other)?;
                    state.inner.blocking_lock().config = config.clone();
                }
            }
            window.set_always_on_top(config.always_on_top)?;
            window.set_ignore_cursor_events(config.mode == WindowMode::Display)?;
            let geometry_state = state.clone();
            let geometry_window = window.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if geometry_window.hide().is_err() {
                        tray::report_action_error(
                            geometry_window.app_handle(),
                            "Could not hide window".into(),
                        );
                    }
                    return;
                }
                if geometry_window.is_minimized().unwrap_or(false) {
                    return;
                }
                if geometry_state
                    .card_surface
                    .active
                    .load(std::sync::atomic::Ordering::SeqCst)
                {
                    return;
                }
                let position = match event {
                    tauri::WindowEvent::Moved(position) => Some(*position),
                    _ => None,
                };
                let size = match event {
                    tauri::WindowEvent::Resized(size) if size.width > 0 && size.height > 0 => {
                        geometry_window
                            .scale_factor()
                            .ok()
                            .map(|scale| size.to_logical::<f64>(scale))
                    }
                    _ => None,
                };
                if position.is_none() && size.is_none() {
                    return;
                }
                let state = geometry_state.clone();
                tauri::async_runtime::spawn(async move {
                    let mut current = state.inner.lock().await;
                    let mut config = current.config.clone();
                    if let Some(position) = position {
                        config.window_x = Some(position.x);
                        config.window_y = Some(position.y);
                    }
                    if let Some(size) = size {
                        config.window_width = size.width.max(300.0);
                        config.window_height = size.height.max(420.0);
                    }
                    if config.save(&state.config_dir).is_ok() {
                        current.config = config;
                    }
                });
            });
            let reconnect = state.reconnect.subscribe();
            app.manage(state.clone());
            tray::setup(app.handle(), &config)?;
            if let Err(error) = register_mode_shortcut(app.handle(), &config.shortcut) {
                let mut current = state.inner.blocking_lock();
                current.shortcut_error = Some(error);
                state.emit_desktop_state(app.handle(), &current);
            }
            #[cfg(windows)]
            tauri::async_runtime::spawn(window_mode::run_display_poller(
                app.handle().clone(),
                state.clone(),
                state.mode_changes.subscribe(),
            ));
            tauri::async_runtime::spawn(realtime::run(app.handle().clone(), state, reconnect));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Could not run Daywheel desktop shell");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_registration_failure_is_in_every_runtime_snapshot() {
        let dir = config::tests::TestDir::new();
        let error = "Shortcut is already registered";
        let current = RuntimeState {
            config: DesktopConfig::default(),
            session: WindowsSession::load("", SessionStore::new(&dir.0)).unwrap(),
            shortcut_error: Some(error.into()),
            display_interaction: DisplayInteractionState::default(),
            ignore_cursor_events: false,
        };
        let state = current.desktop_state();
        assert_eq!(state.shortcut_error.as_deref(), Some(error));
        assert_eq!(serde_json::to_value(state).unwrap()["shortcutError"], error);
        assert!("not-a-shortcut".parse::<Shortcut>().is_err());
        assert!(current.config.shortcut.parse::<Shortcut>().is_ok());
    }
}
