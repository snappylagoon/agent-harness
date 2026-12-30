#[allow(dead_code)]
#[path = "../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
#[cfg(windows)]
#[path = "../../../scripts/selfedit/DesktopDataDirectory.rs"]
mod desktop_data_directory;

#[cfg(windows)]
fn main() {
    let result = std::env::args_os().nth(1)
        .ok_or_else(|| std::io::Error::other("missing test data path"))
        .and_then(|path| desktop_data_directory::create_data(std::path::Path::new(&path)));
    match result {
        Ok(_pins) => println!("DATA_READY"),
        Err(error) => { eprintln!("DATA_REFUSED: {error}"); std::process::exit(1); }
    }
}
#[cfg(not(windows))]
fn main() { panic!("Windows fixture only"); }
