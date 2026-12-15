//! A Wry child HWND is outside CSS composition. Its region owns native painting and hit testing.
use super::Geometry;
use windows::Win32::{Foundation::POINT, Graphics::Gdi::*};
use wry::WebViewExtWindows;

struct Region(HRGN);
impl Drop for Region {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteObject(self.0.into());
        }
    }
}
pub(super) fn validate(g: &Geometry) -> bool {
    g.clip.as_ref().is_none_or(|c| {
        [c.x, c.y, c.width, c.height]
            .iter()
            .all(|n| n.is_finite() && n.abs() <= 32768.)
            && c.width >= 0.
            && c.height >= 0.
            && c.radii
                .iter()
                .flatten()
                .all(|n| n.is_finite() && *n >= 0. && *n <= 32768.)
    })
}
pub(super) fn apply(view: &wry::WebView, g: &Geometry) -> Result<(), String> {
    unsafe {
        let region = Region(CreateRectRgn(
            0,
            0,
            (g.width.max(1.) * g.scale).round() as i32,
            (g.height.max(1.) * g.scale).round() as i32,
        ));
        if region.0.is_invalid() {
            return Err("Could not allocate browser region".into());
        }
        if let Some(c) = &g.clip {
            let mut points = Vec::with_capacity(132);
            let origin_x = (g.x * g.scale).round();
            let origin_y = (g.y * g.scale).round();
            for (index, [rx, ry]) in c.radii.iter().enumerate() {
                let (cx, cy, start) = match index {
                    0 => (c.x + rx, c.y + ry, std::f64::consts::PI),
                    1 => (c.x + c.width - rx, c.y + ry, 1.5 * std::f64::consts::PI),
                    2 => (c.x + c.width - rx, c.y + c.height - ry, 0.),
                    _ => (c.x + rx, c.y + c.height - ry, 0.5 * std::f64::consts::PI),
                };
                for step in 0..=32 {
                    let angle = start + step as f64 * std::f64::consts::FRAC_PI_2 / 32.;
                    points.push(POINT {
                        x: ((cx + rx * angle.cos()) * g.scale - origin_x).round() as i32,
                        y: ((cy + ry * angle.sin()) * g.scale - origin_y).round() as i32,
                    });
                }
            }
            let clip = Region(CreatePolygonRgn(&points, WINDING));
            if clip.0.is_invalid()
                || CombineRgn(Some(region.0), Some(region.0), Some(clip.0), RGN_AND) == RGN_ERROR
            {
                return Err("Could not intersect browser region".into());
            }
        }
        if SetWindowRgn(view.hwnd(), Some(region.0), true) == 0 {
            return Err("Could not apply browser HWND region".into());
        }
        // SetWindowRgn transfers ownership only on success.
        std::mem::forget(region);
        Ok(())
    }
}
#[allow(dead_code)]
pub(super) fn inspect(view: &wry::WebView) -> serde_json::Value {
    unsafe {
        let region = Region(CreateRectRgn(0, 0, 0, 0));
        let kind = GetWindowRgn(view.hwnd(), region.0);
        let mut rect = windows::Win32::Foundation::RECT::default();
        let _ = windows::Win32::UI::WindowsAndMessaging::GetClientRect(view.hwnd(), &mut rect);
        let sample = |x, y| PtInRegion(region.0, x, y).as_bool();
        serde_json::json!({"kind":kind.0,"width":rect.right,"height":rect.bottom,"bottomLeft":sample(1,rect.bottom-2),"bottomRight":sample(rect.right-2,rect.bottom-2),"bottomCenter":sample(rect.right/2,rect.bottom-2),"center":sample(rect.right/2,rect.bottom/2)})
    }
}
