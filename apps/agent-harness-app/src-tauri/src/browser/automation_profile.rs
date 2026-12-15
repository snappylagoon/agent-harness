//! Reject loader overrides before creating an automation environment. Never
//! inspect an override's profile contents or change environment/registry policy.
use crate::supervisor::windows_owner::{process_identity, ProcessIdentity};
use std::{
    ffi::OsStr,
    fs::File,
    os::windows::io::{AsRawHandle, FromRawHandle},
    path::{Path, PathBuf},
    sync::Arc,
};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2Environment7,
};
use windows::{
    core::{Interface, PWSTR},
    Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    },
};

const OVERRIDES: &[&str] = &[
    "WEBVIEW2_USER_DATA_FOLDER",
    "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
    "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
    "WEBVIEW2_CHANNEL_SEARCH_KIND",
    "WEBVIEW2_RELEASE_CHANNELS",
    "WEBVIEW2_RELEASE_CHANNEL_PREFERENCE",
    "WEBVIEW2_WAIT_FOR_SCRIPT_DEBUGGER",
    "WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER",
];
fn overridden(name: &OsStr) -> bool {
    let name = name.to_string_lossy().to_ascii_uppercase();
    OVERRIDES
        .iter()
        .any(|key| name == *key || name.starts_with(&format!("{key}_")))
}
pub(crate) fn preflight() -> Result<(), String> {
    if std::env::vars_os().any(|(name, _)| overridden(&name)) {
        return Err("Automation WebView loader environment override is unsupported".into());
    }
    policy_absent()
}
#[link(name = "advapi32")]
unsafe extern "system" {
    fn RegOpenKeyExW(
        root: isize,
        key: *const u16,
        options: u32,
        access: u32,
        result: *mut isize,
    ) -> i32;
    fn RegCloseKey(key: isize) -> i32;
}
fn policy_absent() -> Result<(), String> {
    // Conservative admission: any documented override-policy key makes this
    // capability unavailable, including policies for another AppId. No values,
    // account/profile paths or unrelated registry branches are read.
    for root in [0x80000002u32, 0x80000001u32] {
        for view in [0x0100u32, 0x0200u32] {
            for name in [
                "UserDataFolder",
                "AdditionalBrowserArguments",
                "BrowserExecutableFolder",
                "ChannelSearchKind",
                "ReleaseChannels",
            ] {
                let key = format!("Software\\Policies\\Microsoft\\Edge\\WebView2\\{name}")
                    .encode_utf16()
                    .chain(Some(0))
                    .collect::<Vec<_>>();
                let mut handle = 0;
                let status = unsafe {
                    RegOpenKeyExW(
                        root as i32 as isize,
                        key.as_ptr(),
                        0,
                        0x20019 | view,
                        &mut handle,
                    )
                };
                if status == 0 {
                    unsafe {
                        RegCloseKey(handle);
                    };
                    return Err("Automation WebView loader policy override is unsupported".into());
                }
                if !matches!(status, 2 | 3) {
                    return Err("Automation WebView loader policy could not be verified".into());
                }
            }
        }
    }
    Ok(())
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CompareStringOrdinal(
        left: *const u16,
        left_len: i32,
        right: *const u16,
        right_len: i32,
        ignore_case: i32,
    ) -> i32;
}
fn normalized(value: &str) -> String {
    let value = value.replace('/', "\\");
    value
        .strip_prefix("\\\\?\\")
        .unwrap_or(&value)
        .trim_end_matches('\\')
        .to_string()
}
fn same_folder(expected: &str, actual: &str) -> bool {
    let expected = normalized(expected).encode_utf16().collect::<Vec<_>>();
    let actual = normalized(actual).encode_utf16().collect::<Vec<_>>();
    !expected.is_empty()
        && !actual.is_empty()
        && expected.len() <= 32768
        && actual.len() <= 32768
        && unsafe {
            CompareStringOrdinal(
                expected.as_ptr(),
                expected.len() as i32,
                actual.as_ptr(),
                actual.len() as i32,
                1,
            ) == 2
        }
}
pub(crate) struct BrowserViewAttestation {
    pub(crate) user_data_folder: PathBuf,
    pub(crate) process: ProcessIdentity,
    pub(crate) process_handle: Arc<File>,
}
/// Native-only metadata and retained process ownership; never an IPC getter.
/// The caller must run preflight before constructing a new blank environment.
pub(crate) fn attest_browser_view(
    environment: &ICoreWebView2Environment,
    controller: &ICoreWebView2Controller,
    expected: &Path,
) -> Result<BrowserViewAttestation, String> {
    // Canonicalize ONLY the exclusively created task profile, never a returned
    // override path. Read runtime metadata while the new view is still blank.
    let expected =
        std::fs::canonicalize(expected).map_err(|_| "Automation profile identity unavailable")?;
    let expected_text = expected
        .to_str()
        .ok_or("Automation profile identity unavailable")?;
    unsafe {
        let env = environment
            .cast::<ICoreWebView2Environment7>()
            .map_err(|_| "Automation profile attestation unavailable")?;
        let mut path = PWSTR::null();
        env.UserDataFolder(&mut path)
            .map_err(|_| "Automation profile attestation unavailable")?;
        let actual = webview2_com::take_pwstr(path);
        if !same_folder(expected_text, &actual) {
            return Err("Automation runtime profile mismatch".into());
        }
        let mut pid = 0;
        controller
            .CoreWebView2()
            .map_err(|_| "Browser process unavailable")?
            .BrowserProcessId(&mut pid)
            .map_err(|_| "Browser process unavailable")?;
        let handle = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            pid,
        )
        .map_err(|_| "Browser process ownership unavailable")?;
        let file = File::from_raw_handle(handle.0);
        let process = process_identity(pid, file.as_raw_handle())
            .map_err(|_| "Browser process identity unavailable")?;
        Ok(BrowserViewAttestation {
            user_data_folder: expected,
            process,
            process_handle: Arc::new(file),
        })
    }
}

/// Attest a view opened on a per-site profile lease: same checks as a fresh profile, against the
/// lease root. The caller runs `preflight` first and keeps the lease until the view is released.
#[allow(dead_code)] // wired by the in-page engine step
pub(crate) fn attest_site_profile(
    environment: &ICoreWebView2Environment,
    controller: &ICoreWebView2Controller,
    lease: &super::driver::profile::SiteProfileLease,
) -> Result<BrowserViewAttestation, String> {
    attest_browser_view(environment, controller, lease.root())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn environment_overrides_refuse_without_reading_values_or_mutating_process_environment() {
        for (name, expected) in [
            ("WEBVIEW2_USER_DATA_FOLDER", true),
            ("webview2_additional_browser_arguments", true),
            ("WEBVIEW2_USER_DATA_FOLDER_app", true),
            ("WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER", true),
            ("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", false),
            ("PATH", false),
        ] {
            assert_eq!(overridden(OsStr::new(name)), expected, "{name}");
        }
    }
    #[test]
    fn actual_folder_must_match_created_profile_without_opening_foreign_path() {
        for (actual, expected) in [
            ("c:/task/profile", true),
            ("\\\\?\\C:\\task\\profile\\", true),
            ("C:\\task\\profile-other", false),
            ("C:\\task\\profile\\child", false),
            ("", false),
            ("C:\\task\\elsewhere", false),
        ] {
            assert_eq!(same_folder("C:\\task\\profile", actual), expected);
        }
    }
}
