//! macOS surface: wry over WKWebView. UNVERIFIED: not compiled or run (written on Windows), a pending
//! manual proof (docs/BROWSER.md). Differences from Linux: the profile is a `WKWebsiteDataStore`
//! chosen by identifier (macOS 14+, refused below it, never the shared default store), a fresh page
//! uses the non-persistent store, a `null` script result arrives as an empty string (handled by
//! `wry_owner::parse_eval_result`), the download completion path is empty, and the snapshot is
//! `WKWebView.takeSnapshot`.
use super::{data_store_identifier, parse_macos_major, png_size, Done, ProfileIsolation, SurfacePlan};
use crate::browser::driver::{code, CaptureLimits, CapturedPng, EngineFault};
use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{NSDictionary, NSError};
use objc2_web_kit::WKSnapshotConfiguration;
use std::cell::Cell;
use std::path::Path;
use wry::{WebViewBuilder, WebViewBuilderExtDarwin, WebViewExtMacOS};

/// The macOS major version (`sw_vers -productVersion`), 0 when it cannot be read (which refuses the plan).
pub(super) fn os_major() -> u32 {
    std::process::Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .and_then(|text| parse_macos_major(&text))
        .unwrap_or(0)
}

pub(super) fn build_view(
    window: &tauri::Window,
    plan: &SurfacePlan,
    scope: &str,
    _root: &Path,
    configure: impl for<'a> FnOnce(WebViewBuilder<'a>) -> WebViewBuilder<'a>,
) -> Result<wry::WebView, String> {
    if plan.isolation != ProfileIsolation::MacDataStoreId {
        return Err(code::NATIVE_UNAVAILABLE.into());
    }
    let builder = configure(WebViewBuilder::new());
    let builder = if plan.persistent_profile {
        builder.with_data_store_identifier(data_store_identifier(scope))
    } else {
        builder.with_incognito(true)
    };
    builder.build_as_child(window).map_err(|e| e.to_string())
}

fn png_of(image: &NSImage) -> Option<Vec<u8>> {
    let tiff = image.TIFFRepresentation()?;
    let rep = NSBitmapImageRep::imageRepWithData(&tiff)?;
    let png = rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())?;
    Some(png.to_vec())
}

/// Ask WebKit for a snapshot of the visible viewport; `done` runs on the main thread when it is ready.
pub(super) fn snapshot(view: &wry::WebView, limits: CaptureLimits, done: Done<CapturedPng>) {
    let Some(mtm) = MainThreadMarker::new() else {
        return done(Err(EngineFault::Unavailable));
    };
    let webview = view.webview();
    let slot = Cell::new(Some(done));
    let block = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
        let Some(done) = slot.take() else { return };
        // SAFETY: WebKit passes either null or a valid NSImage that lives for the duration of the callback.
        let png = unsafe { image.as_ref() }.and_then(png_of);
        done(match png.and_then(|bytes| png_size(&bytes).map(|(width, height)| CapturedPng { bytes, width, height })) {
            Some(png) if png.bytes.len() <= limits.max_bytes => Ok(png),
            _ => Err(EngineFault::Unavailable),
        });
    });
    // SAFETY: main thread (marker above); the configuration and block outlive the call, WebKit retains the block.
    unsafe {
        let config = WKSnapshotConfiguration::new(mtm);
        webview.takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
    }
}
