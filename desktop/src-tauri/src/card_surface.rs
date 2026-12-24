//! Windows work-area host for the React floating-card FSM.
//!
//! The host spans the virtual desktop. The cursor poller switches native mouse
//! passthrough using the card/edge/debug hit rectangles, preserving pointer
//! capture while dragging across monitors. Empty desktop space belongs to the
//! applications underneath. Animation geometry is transient and never overwrites
//! the saved expanded card size with the host's monitor-sized dimensions.
use crate::{main_window, AppState};
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, State, WebviewWindow};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}
#[derive(Serialize)]
pub struct SurfaceGeometry {
    viewport: Size,
    card: Rect,
}
#[derive(Default)]
struct Geometry {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    render_scale: f64,
    regions: Vec<Rect>,
}
impl Geometry {
    fn css_scale(&self) -> f64 {
        if self.render_scale > 0.0 {
            self.render_scale
        } else {
            self.scale
        }
    }
}
#[derive(Default)]
pub struct CardSurface {
    pub active: AtomicBool,
    pub dragging: AtomicBool,
    geometry: Mutex<Geometry>,
}

impl CardSurface {
    pub fn local_point(&self, screen_x: i32, screen_y: i32) -> Option<(f64, f64)> {
        let g = self.geometry.lock().ok()?;
        if g.css_scale() <= 0.0 {
            return None;
        }
        Some((
            (f64::from(screen_x) - f64::from(g.x)) / g.css_scale(),
            (f64::from(screen_y) - f64::from(g.y)) / g.css_scale(),
        ))
    }
    pub fn contains(&self, screen_x: i32, screen_y: i32) -> bool {
        let Ok(g) = self.geometry.lock() else {
            return false;
        };
        let x = (f64::from(screen_x) - f64::from(g.x)) / g.css_scale();
        let y = (f64::from(screen_y) - f64::from(g.y)) / g.css_scale();
        g.regions
            .iter()
            .any(|r| x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height)
    }
}

fn refresh(window: &WebviewWindow, surface: &CardSurface) -> Result<Size, String> {
    let monitors = window.available_monitors().map_err(|e| e.to_string())?;
    let primary = window
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| monitors.first().cloned())
        .ok_or("No monitor is available")?;

    // Use the bounding rectangle of all work areas so the transparent host can
    // retain DOM pointer capture while the card crosses a monitor boundary.
    // Gaps between monitors remain transparent and are kept click-through by
    // the native region poller.
    let mut bounds: Option<(i64, i64, i64, i64)> = None;
    for monitor in &monitors {
        let area = monitor.work_area();
        let left = i64::from(area.position.x);
        let top = i64::from(area.position.y);
        let right = left + i64::from(area.size.width);
        let bottom = top + i64::from(area.size.height);
        bounds = Some(match bounds {
            Some((min_x, min_y, max_x, max_y)) => (
                min_x.min(left),
                min_y.min(top),
                max_x.max(right),
                max_y.max(bottom),
            ),
            None => (left, top, right, bottom),
        });
    }
    let (left, top, right, bottom) = bounds.ok_or("No monitor is available")?;
    let area_position = tauri::PhysicalPosition::new(
        left.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
        top.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
    );
    let area_size = tauri::PhysicalSize::new(
        (right - left).clamp(1, i64::from(u32::MAX)) as u32,
        (bottom - top).clamp(1, i64::from(u32::MAX)) as u32,
    );
    let scale = primary.scale_factor();
    let mut g = surface
        .geometry
        .lock()
        .map_err(|_| "Card geometry lock failed")?;
    if g.x != area_position.x
        || g.y != area_position.y
        || g.width != area_size.width
        || g.height != area_size.height
        || g.scale != scale
        // Windows can restore a borderless window to its old placement (for
        // example after activation). Repair the host as well as cached metrics.
        || window.outer_position().map_err(|e| e.to_string())? != area_position
        || window.outer_size().map_err(|e| e.to_string())? != area_size
    {
        window
            .set_position(area_position)
            .map_err(|e| e.to_string())?;
        window.set_size(area_size).map_err(|e| e.to_string())?;
        g.x = area_position.x;
        g.y = area_position.y;
        g.width = area_size.width;
        g.height = area_size.height;
        g.scale = scale;
    }
    Ok(Size {
        width: f64::from(g.width) / g.css_scale(),
        height: f64::from(g.height) / g.css_scale(),
    })
}

#[tauri::command]
pub async fn initialize_card_surface(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    pixel_ratio: Option<f64>,
) -> Result<SurfaceGeometry, String> {
    let window = main_window(&app)?;
    let config = state.inner.lock().await.config.clone();
    // Set before any native resize: the existing geometry listener must ignore host changes.
    state.card_surface.active.store(true, Ordering::SeqCst);
    window.set_resizable(false).map_err(|e| e.to_string())?;
    window
        .set_min_size(None::<tauri::LogicalSize<f64>>)
        .map_err(|e| e.to_string())?;
    update_render_scale(&state.card_surface, pixel_ratio)?;
    let viewport = refresh(&window, &state.card_surface)?;
    let g = state
        .card_surface
        .geometry
        .lock()
        .map_err(|_| "Card geometry lock failed")?;
    let width = config.window_width.min(viewport.width);
    let height = config.window_height.min(viewport.height);
    let card = Rect {
        x: config
            .window_x
            .map(|x| (f64::from(x) - f64::from(g.x)) / g.css_scale())
            .unwrap_or((viewport.width - width) / 2.0)
            .clamp(0.0, viewport.width - width),
        y: config
            .window_y
            .map(|y| (f64::from(y) - f64::from(g.y)) / g.css_scale())
            .unwrap_or((viewport.height - height) / 2.0)
            .clamp(0.0, viewport.height - height),
        width,
        height,
    };
    drop(g);
    state
        .card_surface
        .geometry
        .lock()
        .map_err(|_| "Card geometry lock failed")?
        .regions = vec![card];
    state
        .mode_changes
        .send_modify(|version| *version = version.wrapping_add(1));
    Ok(SurfaceGeometry { viewport, card })
}
#[tauri::command]
pub fn refresh_card_viewport(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    pixel_ratio: Option<f64>,
) -> Result<Size, String> {
    update_render_scale(&state.card_surface, pixel_ratio)?;
    refresh(&main_window(&app)?, &state.card_surface)
}

fn update_render_scale(surface: &CardSurface, pixel_ratio: Option<f64>) -> Result<(), String> {
    if let Some(scale) = pixel_ratio {
        if !scale.is_finite() || !(0.25..=8.0).contains(&scale) {
            return Err("Invalid renderer scale".into());
        }
        surface
            .geometry
            .lock()
            .map_err(|_| "Card geometry lock failed")?
            .render_scale = scale;
    }
    Ok(())
}
#[tauri::command]
pub fn set_card_regions(
    state: State<'_, Arc<AppState>>,
    regions: Vec<Rect>,
    dragging: bool,
) -> Result<(), String> {
    if regions.is_empty()
        || regions.len() > 8
        || regions.iter().any(|r| {
            ![r.x, r.y, r.width, r.height].iter().all(|v| v.is_finite())
                || r.width < 0.0
                || r.height < 0.0
        })
    {
        return Err("Invalid card regions".into());
    }
    let mut g = state
        .card_surface
        .geometry
        .lock()
        .map_err(|_| "Card geometry lock failed")?;
    state
        .card_surface
        .dragging
        .store(dragging, Ordering::SeqCst);
    g.regions = regions;
    Ok(())
}
#[tauri::command]
pub async fn save_card_position(state: State<'_, Arc<AppState>>, rect: Rect) -> Result<(), String> {
    if ![rect.x, rect.y, rect.width, rect.height]
        .iter()
        .all(|v| v.is_finite())
    {
        return Err("Invalid card position".into());
    }
    let (x, y) = {
        let g = state
            .card_surface
            .geometry
            .lock()
            .map_err(|_| "Card geometry lock failed")?;
        (
            (f64::from(g.x)
                + rect.x.clamp(
                    0.0,
                    (f64::from(g.width) / g.css_scale() - rect.width).max(0.0),
                ) * g.css_scale())
            .round() as i32,
            (f64::from(g.y)
                + rect.y.clamp(
                    0.0,
                    (f64::from(g.height) / g.css_scale() - rect.height).max(0.0),
                ) * g.css_scale())
            .round() as i32,
        )
    };
    let mut current = state.inner.lock().await;
    let mut config = current.config.clone();
    config.window_x = Some(x);
    config.window_y = Some(y);
    config.save(&state.config_dir)?;
    current.config = config;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hit_areas_convert_scaled_negative_monitor_coordinates() {
        let surface = CardSurface::default();
        *surface.geometry.lock().unwrap() = Geometry {
            x: -1920,
            y: -120,
            width: 1920,
            height: 1080,
            scale: 1.5,
            render_scale: 0.0,
            regions: vec![Rect {
                x: 100.0,
                y: 20.0,
                width: 300.0,
                height: 540.0,
            }],
        };
        assert!(surface.contains(-1770, -90));
        assert!(surface.contains(-1321, 719));
        assert!(!surface.contains(-1771, -90));
        assert!(!surface.contains(-1320, 719));
        assert!(!surface.contains(-1500, 720));
    }
    #[test]
    fn renderer_zoom_drives_material_and_hit_coordinates() {
        let surface = CardSurface::default();
        *surface.geometry.lock().unwrap() = Geometry {
            x: -1920,
            y: -120,
            width: 1920,
            height: 1080,
            scale: 1.5,
            render_scale: 0.0,
            regions: vec![Rect {
                x: 100.0,
                y: 20.0,
                width: 300.0,
                height: 540.0,
            }],
        };
        update_render_scale(&surface, Some(2.0)).unwrap();
        assert_eq!(surface.local_point(-1720, -80), Some((100.0, 20.0)));
        assert!(surface.contains(-1720, -80));
        assert!(!surface.contains(-1721, -80));
        assert!(!surface.contains(-1120, -80));
        assert!(update_render_scale(&surface, Some(f64::NAN)).is_err());
        assert_eq!(surface.geometry.lock().unwrap().css_scale(), 2.0);
    }
}
