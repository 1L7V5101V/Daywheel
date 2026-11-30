pub mod bridge;
pub mod config;
pub mod realtime;

use bridge::{ApiReply, ApiRequest, CookieUpdate};
use config::{ConnectionStatus, DesktopConfig, DesktopState, SessionStore, WindowMode};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{watch, Mutex};

pub(crate) struct RuntimeState {
    config: DesktopConfig,
    token: Option<String>,
    generation: u64,
    connection: ConnectionStatus,
}

// Never derive Debug for credentials or managed state.
pub(crate) struct Credentials {
    server_url: String,
    token: Option<String>,
    generation: u64,
}

impl Credentials {
    fn matches(&self, current: &RuntimeState) -> bool {
        self.server_url == current.config.server_url && self.generation == current.generation
    }
    fn can_connect(&self) -> bool {
        !self.server_url.is_empty() && self.token.is_some()
    }
}

pub struct AppState {
    inner: Mutex<RuntimeState>,
    config_dir: PathBuf,
    session_store: SessionStore,
    client: reqwest::Client,
    reconnect: watch::Sender<u64>,
}

impl AppState {
    fn new(config_dir: PathBuf) -> Result<Self, String> {
        let config = DesktopConfig::load(&config_dir)?;
        let session_store = SessionStore::new(&config_dir);
        let token = match session_store.load(&config.server_url) {
            Ok(token) => token,
            Err(_) => {
                session_store.clear()?;
                None
            }
        };
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| "Could not initialize HTTP client")?;
        let (reconnect, _) = watch::channel(0);
        Ok(Self {
            inner: Mutex::new(RuntimeState {
                config,
                token,
                generation: 0,
                connection: ConnectionStatus::Offline,
            }),
            config_dir,
            session_store,
            client,
            reconnect,
        })
    }

    async fn credentials(&self) -> Credentials {
        let current = self.inner.lock().await;
        Credentials {
            server_url: current.config.server_url.clone(),
            token: current.token.clone(),
            generation: current.generation,
        }
    }

    fn request_reconnect(&self) {
        self.reconnect
            .send_modify(|version| *version = version.wrapping_add(1));
    }

    async fn set_connection(
        &self,
        app: &AppHandle,
        credentials: &Credentials,
        status: ConnectionStatus,
    ) {
        let mut current = self.inner.lock().await;
        if credentials.matches(&current) && current.connection != status {
            current.connection = status;
            let _ = app.emit(
                "daywheel://connection",
                serde_json::json!({ "status": status }),
            );
        }
    }

    async fn apply_cookie_update(
        &self,
        app: &AppHandle,
        credentials: &Credentials,
        update: CookieUpdate,
    ) -> Result<(), String> {
        if matches!(update, CookieUpdate::NoChange) {
            return Ok(());
        }
        let mut current = self.inner.lock().await;
        if !credentials.matches(&current) {
            return Ok(());
        }
        let persistence = match update {
            CookieUpdate::Set(token) => {
                if current.token.as_deref() == Some(token.as_str()) {
                    return Ok(());
                }
                self.session_store
                    .save(&current.config.server_url, &token)?;
                current.token = Some(token);
                Ok(())
            }
            CookieUpdate::Clear => {
                current.token = None;
                self.session_store.clear()
            }
            CookieUpdate::NoChange => return Ok(()),
        };
        current.generation = current.generation.wrapping_add(1);
        current.connection = if current.token.is_some() {
            ConnectionStatus::Connecting
        } else {
            ConnectionStatus::Offline
        };
        let _ = app.emit(
            "daywheel://connection",
            serde_json::json!({ "status": current.connection }),
        );
        self.request_reconnect();
        persistence
    }

    async fn invalidate_session(
        &self,
        app: &AppHandle,
        credentials: &Credentials,
    ) -> Result<(), String> {
        let mut current = self.inner.lock().await;
        if !credentials.matches(&current) {
            return Ok(());
        }
        current.token = None;
        current.generation = current.generation.wrapping_add(1);
        current.connection = ConnectionStatus::Offline;
        let result = self.session_store.clear();
        self.request_reconnect();
        let _ = app.emit(
            "daywheel://connection",
            serde_json::json!({ "status": "offline" }),
        );
        let _ = app.emit("daywheel://unauthorized", ());
        result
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
    Ok(DesktopState::from_config(
        &current.config,
        current.connection,
    ))
}

#[tauri::command(rename_all = "camelCase")]
async fn set_server_url(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    server_url: String,
) -> Result<DesktopState, String> {
    let server_url = bridge::normalize_server_url(&server_url)?;
    let mut current = state.inner.lock().await;
    if current.config.server_url != server_url {
        let mut config = current.config.clone();
        config.server_url = server_url;
        // Clear memory even if saving fails; no in-flight response can restore it.
        current.token = None;
        current.generation = current.generation.wrapping_add(1);
        current.connection = ConnectionStatus::Offline;
        state.request_reconnect();
        let _ = app.emit(
            "daywheel://connection",
            serde_json::json!({ "status": "offline" }),
        );
        state.session_store.clear()?;
        config.save(&state.config_dir)?;
        current.config = config;
    }
    Ok(DesktopState::from_config(
        &current.config,
        current.connection,
    ))
}

#[tauri::command]
async fn set_window_mode(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    mode: WindowMode,
) -> Result<DesktopState, String> {
    let mut current = state.inner.lock().await;
    let mut config = current.config.clone();
    config.mode = mode;
    let window = main_window(&app)?;
    window
        .set_ignore_cursor_events(mode == WindowMode::Display)
        .map_err(|_| "Could not change window mode")?;
    if let Err(error) = config.save(&state.config_dir) {
        let _ = window.set_ignore_cursor_events(current.config.mode == WindowMode::Display);
        return Err(error);
    }
    current.config = config;
    let _ = app.emit(
        "daywheel://mode-changed",
        serde_json::json!({ "mode": mode }),
    );
    Ok(DesktopState::from_config(
        &current.config,
        current.connection,
    ))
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
    Ok(DesktopState::from_config(
        &current.config,
        current.connection,
    ))
}

#[tauri::command(rename_all = "camelCase")]
async fn set_always_on_top(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    always_on_top: bool,
) -> Result<DesktopState, String> {
    let mut current = state.inner.lock().await;
    let mut config = current.config.clone();
    config.always_on_top = always_on_top;
    let window = main_window(&app)?;
    window
        .set_always_on_top(always_on_top)
        .map_err(|_| "Could not change window stacking")?;
    if let Err(error) = config.save(&state.config_dir) {
        let _ = window.set_always_on_top(current.config.always_on_top);
        return Err(error);
    }
    current.config = config;
    Ok(DesktopState::from_config(
        &current.config,
        current.connection,
    ))
}

#[tauri::command]
async fn set_autostart(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    autostart: bool,
) -> Result<DesktopState, String> {
    let mut current = state.inner.lock().await;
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
        return Err(error);
    }
    current.config = config;
    Ok(DesktopState::from_config(
        &current.config,
        current.connection,
    ))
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
    let mut current = state.inner.lock().await;
    current.token = None;
    current.generation = current.generation.wrapping_add(1);
    current.connection = ConnectionStatus::Offline;
    let result = state.session_store.clear();
    state.request_reconnect();
    let _ = app.emit(
        "daywheel://connection",
        serde_json::json!({ "status": "offline" }),
    );
    result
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
            ws_reconnect,
            notify_reminder,
            clear_session
        ])
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let state = Arc::new(AppState::new(config_dir).map_err(std::io::Error::other)?);
            let config = state.inner.blocking_lock().config.clone();
            let window = app
                .get_webview_window("main")
                .ok_or("Main window is unavailable")?;
            window.set_size(tauri::LogicalSize::new(
                config.window_width,
                config.window_height,
            ))?;
            if let (Some(x), Some(y)) = (config.window_x, config.window_y) {
                window.set_position(tauri::PhysicalPosition::new(x, y))?;
            }
            window.set_always_on_top(config.always_on_top)?;
            window.set_ignore_cursor_events(config.mode == WindowMode::Display)?;
            let geometry_state = state.clone();
            let geometry_window = window.clone();
            window.on_window_event(move |event| {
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
    fn stale_credentials_cannot_restore_an_old_session() {
        let mut current = RuntimeState {
            config: DesktopConfig::default(),
            token: None,
            generation: 2,
            connection: ConnectionStatus::Offline,
        };
        let credentials = Credentials {
            server_url: String::new(),
            token: None,
            generation: 2,
        };
        assert!(credentials.matches(&current));
        current.generation += 1;
        assert!(!credentials.matches(&current));
        current.generation = 2;
        current.config.server_url = "https://other.example".into();
        assert!(!credentials.matches(&current));
    }
}
