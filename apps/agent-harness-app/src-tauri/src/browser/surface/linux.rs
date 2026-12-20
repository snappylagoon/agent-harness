




use super::{png_size, Done, ProfileIsolation, SurfacePlan};
use crate::browser::driver::{code, CaptureLimits, CapturedPng, EngineFault};
use std::path::Path;
use webkit2gtk::gtk::cairo;
use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
use wry::{WebViewBuilder, WebViewExtUnix};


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
