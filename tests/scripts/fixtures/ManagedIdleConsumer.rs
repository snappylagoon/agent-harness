#![cfg_attr(windows, windows_subsystem = "windows")]
//! One disposable consoleless consumer, with no children or file/network operations.
fn main() {
    loop { std::thread::park_timeout(std::time::Duration::from_secs(60)); }
}
