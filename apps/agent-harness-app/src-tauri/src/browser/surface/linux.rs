//! Linux surface: wry over WebKitGTK. UNVERIFIED: not compiled or run (written on Windows), a pending
//! manual proof (docs/BROWSER.md). `build_as_child` needs an X11 (or XWayland) parent window; on a pure
//! Wayland session wry refuses it and the pane creation fails with wry's error text.
//! The profile is a WebKitGTK data directory (`WebContext`), the snapshot is `webkit_web_view_get_snapshot`
//! (`WebViewExt::snapshot`) of the visible region converted to PNG with cairo.
use super::{png_size, Done, ProfileIsolation, SurfacePlan};
use crate::browser::driver::{code, CaptureLimits, CapturedPng, EngineFault};
use std::path::Path;
use webkit2gtk::gtk::cairo;
use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
use wry::{WebViewBuilder, WebViewExtUnix};

/// No version gate on Linux.
pub(super) fn os_major() -> u32 {
    0
}

pub(super) fn build_view(
    window: &tauri::Window,
    plan: &SurfacePlan,
    _scope: &str,
    root: &Path,
    configure: impl for<'a> FnOnce(WebViewBuilder<'a>) -> WebViewBuilder<'a>,
) -> Result<wry::WebView, String> {
    if plan.isolation != ProfileIsolation::LinuxDirectory {
        return Err(code::NATIVE_UNAVAILABLE.into());
    }
    let mut context = wry::WebContext::new(Some(root.to_path_buf()));
    configure(WebViewBuilder::new_with_web_context(&mut context)).build_as_child(window).map_err(|e| e.to_string())
}

/// Ask WebKitGTK for a snapshot of the visible viewport; `done` runs on the GTK main thread.
pub(super) fn snapshot(view: &wry::WebView, limits: CaptureLimits, done: Done<CapturedPng>) {
    let webview = view.webview();
    webview.snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, None::<&webkit2gtk::gio::Cancellable>, move |result| {
        let png = result.ok().and_then(|surface| {
            let image = cairo::ImageSurface::try_from(surface).ok()?;
            let mut bytes = Vec::new();
            image.write_to_png(&mut bytes).ok()?;
            let (width, height) = png_size(&bytes)?;
            Some(CapturedPng { bytes, width, height })
        });
        done(match png {
            Some(png) if png.bytes.len() <= limits.max_bytes => Ok(png),
            _ => Err(EngineFault::Unavailable),
        });
    });
}
