#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() {
    loop { std::thread::park_timeout(std::time::Duration::from_secs(60)); }
}
