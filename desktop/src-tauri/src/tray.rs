use crate::{
    config::{DesktopConfig, WindowMode},
    main_window, update_always_on_top, update_autostart, window_mode, AppState,
};
use std::sync::Arc;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_opener::OpenerExt;

pub(crate) struct TrayHandles {
    toggle_mode: CheckMenuItem<tauri::Wry>,
    always_on_top: CheckMenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
    // Keep both the native icon and check items alive for the application lifetime.
    _icon: TrayIcon,
}

pub(crate) fn sync_tray_checks(app: &AppHandle, config: &DesktopConfig) {
    if let Some(tray) = app.try_state::<TrayHandles>() {
        let _ = tray
            .toggle_mode
            .set_checked(config.mode == WindowMode::Display);
        let _ = tray.always_on_top.set_checked(config.always_on_top);
        let _ = tray.autostart.set_checked(config.autostart);
    }
}

pub(crate) fn report_action_error(app: &AppHandle, message: String) {
    let _ = app.emit(
        "daywheel://native-error",
        serde_json::json!({ "message": message }),
    );
}

fn show_main_window(app: &AppHandle) -> Result<(), String> {
    let window = main_window(app)?;
    window
        .unminimize()
        .map_err(|_| "Could not restore window")?;
    let position = window
        .outer_position()
        .map_err(|_| "Could not read window position")?;
    let (x, y) = window_mode::clamp_to_available_monitors(&window, position.x, position.y)?;
    if (x, y) != (position.x, position.y) {
        window
            .set_position(tauri::PhysicalPosition::new(x, y))
            .map_err(|_| "Could not restore window position")?;
    }
    window.show().map_err(|_| "Could not show window")?;
    window
        .set_focus()
        .map_err(|_| "Could not focus window".into())
}

async fn handle_menu(app: &AppHandle, id: &str) -> Result<(), String> {
    let state = app.state::<Arc<AppState>>();
    match id {
        "toggle_mode" => {
            window_mode::toggle_window_mode(app, &state).await?;
        }
        "always_on_top" => {
            update_always_on_top(app, &state, None).await?;
        }
        "autostart" => {
            update_autostart(app, &state, None).await?;
        }
        "toggle_visibility" => {
            let window = main_window(app)?;
            if window
                .is_visible()
                .map_err(|_| "Could not read window visibility")?
            {
                window.hide().map_err(|_| "Could not hide window")?;
            } else {
                show_main_window(app)?;
            }
        }
        "open_web" => {
            let server_url = state.inner.lock().await.config.server_url.clone();
            if server_url.is_empty() {
                return Err("Configure a server URL first".into());
            }
            app.opener()
                .open_url(format!("{server_url}/timewheel"), None::<&str>)
                .map_err(|_| "Could not open web URL")?;
        }
        "quit" => app.exit(0),
        _ => {}
    }
    Ok(())
}

pub(crate) fn setup(app: &AppHandle, config: &DesktopConfig) -> tauri::Result<()> {
    let toggle_mode = CheckMenuItem::with_id(
        app,
        "toggle_mode",
        "展示模式（点击穿透）",
        true,
        config.mode == WindowMode::Display,
        None::<&str>,
    )?;
    let always_on_top = CheckMenuItem::with_id(
        app,
        "always_on_top",
        "窗口置顶",
        true,
        config.always_on_top,
        None::<&str>,
    )?;
    let toggle_visibility = MenuItem::with_id(
        app,
        "toggle_visibility",
        "显示 / 隐藏窗口",
        true,
        None::<&str>,
    )?;
    let open_web = MenuItem::with_id(app, "open_web", "打开 Web 端", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "开机自启动",
        true,
        config.autostart,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &toggle_mode,
            &always_on_top,
            &toggle_visibility,
            &open_web,
            &autostart,
            &quit,
        ],
    )?;
    let icon = match app.default_window_icon() {
        Some(icon) => icon.clone(),
        None => tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?,
    };
    let icon = TrayIconBuilder::with_id("daywheel-tray")
        .icon(icon)
        .tooltip("Daywheel")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let app = app.clone();
            let id = event.id().as_ref().to_owned();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = handle_menu(&app, &id).await {
                    // Native check items toggle before their callback. Restore them on failure.
                    let state = app.state::<Arc<AppState>>();
                    let current = state.inner.lock().await;
                    sync_tray_checks(&app, &current.config);
                    report_action_error(&app, error);
                }
            });
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                if let Err(error) = show_main_window(tray.app_handle()) {
                    report_action_error(tray.app_handle(), error);
                }
            }
        })
        .build(app)?;
    app.manage(TrayHandles {
        toggle_mode,
        always_on_top,
        autostart,
        _icon: icon,
    });
    sync_tray_checks(app, config);
    Ok(())
}
