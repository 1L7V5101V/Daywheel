//! Local, in-memory backdrop sampling. SRCCOPY deliberately omits layered
//! windows, including our transparent widget. Nothing is saved or transmitted.
use crate::{card_surface::Rect, main_window};
use std::{collections::hash_map::DefaultHasher, hash::Hasher, sync::Mutex};
use tauri::{ipc::Response, AppHandle};

static LAST_FRAME: Mutex<Option<u64>> = Mutex::new(None);

#[tauri::command]
pub fn capture_card_backdrop(
    app: AppHandle,
    rect: Rect,
    pixel_ratio: f64,
    force: Option<bool>,
) -> Result<Response, String> {
    if ![rect.x, rect.y, rect.width, rect.height, pixel_ratio]
        .iter()
        .all(|v| v.is_finite())
        || rect.width <= 0.0
        || rect.height <= 0.0
        || !(0.25..=8.0).contains(&pixel_ratio)
    {
        return Err("Invalid backdrop geometry".into());
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{Graphics::Gdi::*, UI::WindowsAndMessaging::*};
        let window = main_window(&app)?;
        let origin = window.outer_position().map_err(|e| e.to_string())?;
        let x = origin.x + (rect.x * pixel_ratio).round() as i32;
        let y = origin.y + (rect.y * pixel_ratio).round() as i32;
        let width = (rect.width * pixel_ratio).round().max(1.0) as i32;
        let height = (rect.height * pixel_ratio).round().max(1.0) as i32;
        if i64::from(width) * i64::from(height) > 4_000_000 {
            return Err("Backdrop is too large".into());
        }
        // Keep the host layered in interactive mode as well, so SRCCOPY cannot
        // feed the widget's own text and controls back into its background.
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as _;
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            if style & WS_EX_LAYERED == 0 {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (style | WS_EX_LAYERED) as isize);
                SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
            }
        }
        let stride = ((width as usize * 3) + 3) & !3;
        let mut pixels = vec![0u8; stride * height as usize];
        unsafe {
            let screen = GetDC(std::ptr::null_mut());
            if screen.is_null() {
                return Err("Could not sample desktop".into());
            }
            let memory = CreateCompatibleDC(screen);
            let bitmap = CreateCompatibleBitmap(screen, width, height);
            if memory.is_null() || bitmap.is_null() {
                if !bitmap.is_null() {
                    DeleteObject(bitmap);
                }
                if !memory.is_null() {
                    DeleteDC(memory);
                }
                ReleaseDC(std::ptr::null_mut(), screen);
                return Err("Could not create backdrop buffer".into());
            }
            let previous = SelectObject(memory, bitmap);
            let copied = BitBlt(memory, 0, 0, width, height, screen, x, y, SRCCOPY);
            SelectObject(memory, previous);
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = width;
            info.bmiHeader.biHeight = height;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 24;
            info.bmiHeader.biCompression = BI_RGB;
            let rows = if copied != 0 {
                GetDIBits(
                    screen,
                    bitmap,
                    0,
                    height as u32,
                    pixels.as_mut_ptr() as _,
                    &mut info,
                    DIB_RGB_COLORS,
                )
            } else {
                0
            };
            DeleteObject(bitmap);
            DeleteDC(memory);
            ReleaseDC(std::ptr::null_mut(), screen);
            if rows != height {
                return Err("Could not read desktop backdrop".into());
            }
        }
        let mut hash = DefaultHasher::new();
        hash.write_i32(width);
        hash.write_i32(height);
        hash.write(&pixels);
        let digest = hash.finish();
        let mut previous = LAST_FRAME.lock().map_err(|_| "Backdrop lock failed")?;
        if !force.unwrap_or(false) && *previous == Some(digest) {
            return Ok(Response::new(Vec::<u8>::new()));
        }
        *previous = Some(digest);
        // Uncompressed 24-bit BMP avoids encoding work. The WebView receives
        // binary IPC, decodes locally, and revokes each superseded object URL.
        let mut bmp = vec![0u8; 54];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[2..6].copy_from_slice(&((54 + pixels.len()) as u32).to_le_bytes());
        bmp[10..14].copy_from_slice(&54u32.to_le_bytes());
        bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp[18..22].copy_from_slice(&width.to_le_bytes());
        bmp[22..26].copy_from_slice(&height.to_le_bytes());
        bmp[26..28].copy_from_slice(&1u16.to_le_bytes());
        bmp[28..30].copy_from_slice(&24u16.to_le_bytes());
        bmp.extend(pixels);
        Ok(Response::new(bmp))
    }
    #[cfg(not(windows))]
    Err("Desktop sampling is only available on Windows".into())
}
