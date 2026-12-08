use crate::{
    config::{DesktopState, WindowMode},
    main_window,
    tray::sync_tray_checks,
    AppState, RuntimeState,
};
use tauri::{AppHandle, Emitter, WebviewWindow};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DisplayInteractionState {
    pub hovered: bool,
    pub temp_interactive: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DisplayPollOutcome {
    pub faded: bool,
    pub temp_interactive: bool,
    pub ignore_cursor_events: bool,
}

pub fn evaluate_display_poll(
    mode: WindowMode,
    visible: bool,
    cursor_inside: bool,
    alt_held: bool,
) -> DisplayPollOutcome {
    if mode == WindowMode::Interactive {
        return DisplayPollOutcome::default();
    }
    let temp_interactive = visible && alt_held;
    DisplayPollOutcome {
        faded: visible && cursor_inside && !alt_held,
        temp_interactive,
        ignore_cursor_events: !temp_interactive,
    }
}

/// A transparent monitor-sized host only receives input over its visible UI.
/// Pointer capture keeps input routed to the card until the gesture is finished.
pub fn evaluate_card_poll(
    mode: WindowMode,
    visible: bool,
    cursor_inside: bool,
    alt_held: bool,
    dragging: bool,
) -> DisplayPollOutcome {
    let mut outcome = evaluate_display_poll(mode, visible, cursor_inside, alt_held);
    if mode == WindowMode::Interactive || outcome.temp_interactive {
        outcome.ignore_cursor_events = !visible || (!cursor_inside && !dragging);
    }
    outcome
}

pub fn clamp_window_position(
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    monitors: &[(i32, i32, i32, i32)],
) -> (i32, i32) {
    // Use i64 for rectangle edges, including saved coordinates near i32 limits.
    let (x64, y64) = (i64::from(x), i64::from(y));
    let (width, height) = (i64::from(width.max(1)), i64::from(height.max(1)));
    let valid: Vec<_> = monitors
        .iter()
        .copied()
        .filter(|&(_, _, mw, mh)| mw > 0 && mh > 0)
        .map(|(mx, my, mw, mh)| (i64::from(mx), i64::from(my), i64::from(mw), i64::from(mh)))
        .collect();
    for &(mx, my, mw, mh) in &valid {
        let drag_height = height.min(48);
        let visible_width = (x64 + width).min(mx + mw) - x64.max(mx);
        let visible_drag_height = (y64 + drag_height).min(my + mh) - y64.max(my);
        if y64 >= my - 12
            && visible_drag_height >= 32.min(drag_height).min(mh)
            && visible_width >= ((width * 3) / 4).max(200.min(width)).min(mw)
        {
            return (x, y);
        }
    }
    let Some(&(mx, my, mw, mh)) = valid.first() else {
        return (x, y);
    };
    // Oversized windows keep their top/drag region on screen.
    (
        x64.clamp(mx, mx + (mw - width).max(0)) as i32,
        y64.clamp(my, my + (mh - height).max(0)) as i32,
    )
}

pub(crate) fn clamp_to_available_monitors(
    window: &WebviewWindow,
    x: i32,
    y: i32,
) -> Result<(i32, i32), String> {
    let mut monitors = window
        .available_monitors()
        .map_err(|_| "Could not enumerate monitors")?;
    if let Ok(Some(primary)) = window.primary_monitor() {
        if let Some(index) = monitors
            .iter()
            .position(|m| m.position() == primary.position())
        {
            monitors.swap(0, index);
        }
    }
    let areas: Vec<_> = monitors
        .iter()
        .map(|monitor| {
            let area = monitor.work_area();
            (
                area.position.x,
                area.position.y,
                area.size.width.min(i32::MAX as u32) as i32,
                area.size.height.min(i32::MAX as u32) as i32,
            )
        })
        .collect();
    let size = window
        .outer_size()
        .map_err(|_| "Could not read window size")?;
    Ok(clamp_window_position(
        x,
        y,
        size.width.min(i32::MAX as u32) as i32,
        size.height.min(i32::MAX as u32) as i32,
        &areas,
    ))
}

pub(crate) fn sync_interaction_events(
    app: &AppHandle,
    current: &mut RuntimeState,
    outcome: DisplayPollOutcome,
) {
    if current.display_interaction.hovered != outcome.faded {
        let _ = app.emit(
            "daywheel://hover-fade",
            serde_json::json!({ "faded": outcome.faded }),
        );
        current.display_interaction.hovered = outcome.faded;
    }
    if current.display_interaction.temp_interactive != outcome.temp_interactive {
        let _ = app.emit(
            "daywheel://temp-interactive",
            serde_json::json!({ "active": outcome.temp_interactive }),
        );
        current.display_interaction.temp_interactive = outcome.temp_interactive;
    }
}

fn apply_locked(
    app: &AppHandle,
    state: &AppState,
    current: &mut RuntimeState,
    mode: WindowMode,
) -> Result<DesktopState, String> {
    if current.config.mode == mode {
        sync_tray_checks(app, &current.config);
        return Ok(current.desktop_state());
    }
    let window = main_window(app)?;
    let outcome = evaluate_display_poll(mode, window.is_visible().unwrap_or(false), false, false);
    let previous_ignore = current.ignore_cursor_events;
    if previous_ignore != outcome.ignore_cursor_events {
        window
            .set_ignore_cursor_events(outcome.ignore_cursor_events)
            .map_err(|_| "Could not change window mode")?;
    }
    let mut config = current.config.clone();
    config.mode = mode;
    if let Err(error) = config.save(&state.config_dir) {
        if previous_ignore != outcome.ignore_cursor_events {
            let _ = window.set_ignore_cursor_events(previous_ignore);
        }
        sync_tray_checks(app, &current.config);
        return Err(error);
    }
    current.config = config;
    current.ignore_cursor_events = outcome.ignore_cursor_events;
    sync_interaction_events(app, current, outcome);
    let _ = app.emit(
        "daywheel://mode-changed",
        serde_json::json!({ "mode": mode }),
    );
    state
        .mode_changes
        .send_modify(|version| *version = version.wrapping_add(1));
    state.emit_desktop_state(app, current);
    Ok(current.desktop_state())
}

pub(crate) async fn apply_window_mode(
    app: &AppHandle,
    state: &AppState,
    mode: WindowMode,
) -> Result<DesktopState, String> {
    let mut current = state.inner.lock().await;
    apply_locked(app, state, &mut current, mode)
}

pub(crate) async fn toggle_window_mode(
    app: &AppHandle,
    state: &AppState,
) -> Result<DesktopState, String> {
    let mut current = state.inner.lock().await;
    let mode = match current.config.mode {
        WindowMode::Display => WindowMode::Interactive,
        WindowMode::Interactive => WindowMode::Display,
    };
    apply_locked(app, state, &mut current, mode)
}

#[cfg(windows)]
pub(crate) async fn run_display_poller(
    app: AppHandle,
    state: std::sync::Arc<AppState>,
    mut changes: tokio::sync::watch::Receiver<u64>,
) {
    use std::time::Duration;
    use windows_sys::Win32::{
        Foundation::POINT,
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_MENU},
            WindowsAndMessaging::GetCursorPos,
        },
    };

    let Ok(window) = main_window(&app) else {
        return;
    };
    // A work-area host needs prompt hit-area transitions when the cursor crosses
    // from another application into a 10px reveal strip.
    let mut interval = tokio::time::interval(Duration::from_millis(16));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut previous_card_inside = None;
    loop {
        // Mark the watch before reading mode, so a concurrent toggle cannot be lost.
        changes.borrow_and_update();
        if state.inner.lock().await.config.mode == WindowMode::Interactive
            && !state
                .card_surface
                .active
                .load(std::sync::atomic::Ordering::SeqCst)
        {
            if changes.changed().await.is_err() {
                return;
            }
            interval.reset_immediately();
            continue;
        }
        tokio::select! {
            biased;
            changed = changes.changed() => {
                if changed.is_err() { return; }
                interval.reset_immediately();
                continue;
            }
            _ = interval.tick() => {}
        }
        // Serialize native changes with commands and tray/shortcut actions.
        let mut current = state.inner.lock().await;
        let card_surface_active = state
            .card_surface
            .active
            .load(std::sync::atomic::Ordering::SeqCst);
        if current.config.mode != WindowMode::Display && !card_surface_active {
            continue;
        }
        let Ok(visible) = window.is_visible() else {
            continue;
        };
        let mut cursor_inside = false;
        let mut alt_held = false;
        let mut card_point = None;
        if visible {
            let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else {
                continue;
            };
            let mut cursor = POINT { x: 0, y: 0 };
            // SAFETY: cursor is a valid writable POINT and VK_MENU is a valid key code.
            let cursor_valid = unsafe { GetCursorPos(&mut cursor) != 0 };
            alt_held = unsafe { GetAsyncKeyState(VK_MENU as i32) < 0 };
            cursor_inside = cursor_valid
                && i64::from(cursor.x) >= i64::from(position.x)
                && i64::from(cursor.y) >= i64::from(position.y)
                && i64::from(cursor.x) < i64::from(position.x) + i64::from(size.width)
                && i64::from(cursor.y) < i64::from(position.y) + i64::from(size.height);
            // Both hover fading and native passthrough follow actual card hit areas.
            if card_surface_active {
                cursor_inside = cursor_valid && state.card_surface.contains(cursor.x, cursor.y);
                if cursor_valid {
                    card_point = state.card_surface.local_point(cursor.x, cursor.y);
                }
            }
        }
        let outcome = if card_surface_active {
            evaluate_card_poll(
                current.config.mode,
                visible,
                cursor_inside,
                alt_held,
                state
                    .card_surface
                    .dragging
                    .load(std::sync::atomic::Ordering::SeqCst),
            )
        } else {
            evaluate_display_poll(current.config.mode, visible, cursor_inside, alt_held)
        };
        if current.ignore_cursor_events != outcome.ignore_cursor_events {
            if window
                .set_ignore_cursor_events(outcome.ignore_cursor_events)
                .is_err()
            {
                continue;
            }
            current.ignore_cursor_events = outcome.ignore_cursor_events;
        }
        if card_surface_active && previous_card_inside != Some(cursor_inside) {
            if let Some((x, y)) = card_point {
                let _ = app.emit(
                    "daywheel://card-pointer",
                    serde_json::json!({ "inside": cursor_inside, "x": x, "y": y }),
                );
                previous_card_inside = Some(cursor_inside);
            }
        }
        sync_interaction_events(&app, &mut current, outcome);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn card_hit_areas_preserve_capture_and_display_mode() {
        assert!(
            evaluate_card_poll(WindowMode::Interactive, true, false, false, false)
                .ignore_cursor_events
        );
        assert!(
            !evaluate_card_poll(WindowMode::Interactive, true, true, false, false)
                .ignore_cursor_events
        );
        assert!(
            !evaluate_card_poll(WindowMode::Interactive, true, false, false, true)
                .ignore_cursor_events
        );
        assert!(
            evaluate_card_poll(WindowMode::Interactive, false, true, false, true)
                .ignore_cursor_events
        );
        assert!(
            evaluate_card_poll(WindowMode::Display, true, true, false, true).ignore_cursor_events
        );
        assert!(
            !evaluate_card_poll(WindowMode::Display, true, true, true, false).ignore_cursor_events
        );
        assert!(
            evaluate_card_poll(WindowMode::Display, true, false, true, false).ignore_cursor_events
        );
    }

    #[test]
    fn display_poll_covers_every_input_combination() {
        for mode in [WindowMode::Interactive, WindowMode::Display] {
            for visible in [false, true] {
                for cursor_inside in [false, true] {
                    for alt_held in [false, true] {
                        let expected = match (mode, visible, alt_held, cursor_inside) {
                            (WindowMode::Interactive, _, _, _) => (false, false, false),
                            (WindowMode::Display, false, _, _) => (false, false, true),
                            (WindowMode::Display, true, true, _) => (false, true, false),
                            (WindowMode::Display, true, false, inside) => (inside, false, true),
                        };
                        let result = evaluate_display_poll(mode, visible, cursor_inside, alt_held);
                        assert_eq!(
                            (
                                result.faded,
                                result.temp_interactive,
                                result.ignore_cursor_events
                            ),
                            expected,
                            "{mode:?}, visible={visible}, inside={cursor_inside}, alt={alt_held}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn alt_release_hide_and_mode_switch_clear_temporary_interaction() {
        assert_eq!(
            evaluate_display_poll(WindowMode::Display, true, true, true),
            DisplayPollOutcome {
                faded: false,
                temp_interactive: true,
                ignore_cursor_events: false
            }
        );
        assert!(evaluate_display_poll(WindowMode::Display, true, true, false).faded);
        assert_eq!(
            evaluate_display_poll(WindowMode::Display, false, true, true),
            DisplayPollOutcome {
                ignore_cursor_events: true,
                ..Default::default()
            }
        );
        assert_eq!(
            evaluate_display_poll(WindowMode::Interactive, true, true, true),
            DisplayPollOutcome::default()
        );
    }

    #[test]
    fn single_monitor_preserves_reachable_positions_and_recovers_tiny_slivers() {
        let monitors = [(0, 0, 1920, 1040)];
        for position in [(100, 100), (-85, 100), (1665, 1008), (100, -12)] {
            assert_eq!(
                clamp_window_position(position.0, position.1, 340, 540, &monitors),
                position
            );
        }
        assert_eq!(
            clamp_window_position(1872, 100, 340, 540, &monitors),
            (1580, 100)
        );
        for position in [(-86, 100), (1666, 100), (100, -13), (100, 1009)] {
            assert_eq!(
                clamp_window_position(position.0, position.1, 340, 540, &monitors),
                (position.0.clamp(0, 1580), position.1.clamp(0, 500))
            );
        }
        assert_eq!(
            clamp_window_position(100, -493, 340, 540, &monitors),
            (100, 0)
        );
    }

    #[test]
    fn multi_monitor_preserves_secondary_and_recovers_disconnected_display() {
        let monitors = [(0, 0, 1920, 1040), (1920, 0, 2560, 1400)];
        assert_eq!(
            clamp_window_position(2200, 400, 340, 540, &monitors),
            (2200, 400)
        );
        assert_eq!(
            clamp_window_position(1835, 300, 340, 540, &monitors),
            (1835, 300)
        );
        assert_eq!(
            clamp_window_position(1800, 300, 340, 540, &monitors),
            (1580, 300)
        );
        assert_eq!(
            clamp_window_position(2200, 400, 340, 540, &monitors[..1]),
            (1580, 400)
        );
        assert_eq!(
            clamp_window_position(5000, 3000, 340, 540, &monitors),
            (1580, 500)
        );
    }

    #[test]
    fn negative_left_and_top_monitors_remain_valid() {
        let monitors = [
            (0, 40, 1920, 1000),
            (-1920, 0, 1920, 1080),
            (0, -1200, 1920, 1200),
        ];
        assert_eq!(
            clamp_window_position(-1800, 100, 340, 540, &monitors),
            (-1800, 100)
        );
        assert_eq!(
            clamp_window_position(300, -1100, 340, 540, &monitors),
            (300, -1100)
        );
        assert_eq!(
            clamp_window_position(-5000, -5000, 340, 540, &monitors),
            (0, 40)
        );
        assert_eq!(
            clamp_window_position(5000, 3000, 340, 540, &monitors[1..2]),
            (-340, 540)
        );
    }

    #[test]
    fn geometry_handles_oversized_windows_missing_monitors_and_overflow() {
        assert_eq!(
            clamp_window_position(4000, 3000, 3000, 2000, &[(0, 0, 1920, 1040)]),
            (0, 0)
        );
        assert_eq!(
            clamp_window_position(4000, 3000, 340, 540, &[]),
            (4000, 3000)
        );
        assert_eq!(
            clamp_window_position(i32::MAX, i32::MIN, 340, 540, &[(0, 0, 1920, 1040)]),
            (1580, 0)
        );
        assert_eq!(
            clamp_window_position(4000, 3000, 340, 540, &[(0, 0, 0, 0), (0, 0, 1920, 1040)]),
            (1580, 500)
        );
    }
}
