//! The OS side of a screenshot: the pixels of one window through PrintWindow with `PW_RENDERFULLCONTENT` into a GDI bitmap.
//! Chosen over Windows Graphics Capture because it needs no WinRT interop or Direct3D device and captures one HWND by itself,
//! even when another window covers it. Every decision (size, scale, PNG, hash) is in `capture.rs`; this file only calls the OS.
//! UNVERIFIED: real Windows API code is not proven in CI.
use super::capture::bgra_to_rgb;
use super::engine::{EngineError, EngineResult, Frame};
use ::windows::Win32::Foundation::{HWND, RECT};
use ::windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HGDIOBJ,
};
use ::windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use ::windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsIconic};

/// `PW_RENDERFULLCONTENT`: ask the window (also a DirectX or browser window) to draw its full content.
const PW_RENDERFULLCONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(2);

/// The pixels of one window, never of the desktop. A minimised or empty window and any OS refusal are `CaptureUnavailable`.
pub(crate) fn capture_window(hwnd: HWND) -> EngineResult<Frame> {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            return Err(EngineError::CaptureUnavailable);
        }
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect).map_err(|_| EngineError::CaptureUnavailable)?;
        let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
        if width <= 0 || height <= 0 {
            return Err(EngineError::CaptureUnavailable);
        }
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err(EngineError::CaptureUnavailable);
        }
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let result = if memory.is_invalid() || bitmap.is_invalid() {
            Err(EngineError::CaptureUnavailable)
        } else {
            let previous = SelectObject(memory, HGDIOBJ(bitmap.0));
            let drawn = PrintWindow(hwnd, memory, PW_RENDERFULLCONTENT).as_bool();
            // A negative height asks for rows top to bottom.
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bgra = vec![0u8; width as usize * height as usize * 4];
            let rows = if drawn { GetDIBits(memory, bitmap, 0, height as u32, Some(bgra.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS) } else { 0 };
            SelectObject(memory, previous);
            if rows == height {
                Ok(Frame { width: width as u32, height: height as u32, rgb: bgra_to_rgb(&bgra) })
            } else {
                Err(EngineError::CaptureUnavailable)
            }
        };
        if !bitmap.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(bitmap.0));
        }
        if !memory.is_invalid() {
            let _ = DeleteDC(memory);
        }
        ReleaseDC(None, screen);
        result
    }
}
