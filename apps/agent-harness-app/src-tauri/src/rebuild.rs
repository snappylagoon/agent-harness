//! "Rebuild the app" from inside the app (docs/APP_REBUILD.md).
//!
//! The commands here are thin. The state machine and every step live in `scripts/RebuildDesktop.ts`, which runs apart from the app
//! (its last step stops the app). This module only starts that script, reads the files it writes under `<data>/rebuild/`, and
//! writes the two small request files it polls (`go`, `cancel`). The page never sends a command line: it sends a profile name,
//! which is checked here and again by the script.

use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use tauri::AppHandle;

/// The runner, relative to the checkout the app was built from. Its presence is how the app knows it runs from a checkout.
const RUNNER: &str = "apps/agent-harness-app/scripts/RebuildDesktop.ts";
const STATUS_FILE: &str = "status.json";
const LOG_FILE: &str = "rebuild.log";
const ERROR_LOG_FILE: &str = "rebuild-error.log";
const LAST_PROFILE_FILE: &str = "last-profile.txt";
const LOCK_FILE: &str = "lock";
/// A runner writes its status every few seconds; a status newer than this is a live runner.
const LIVE_SECS: u64 = 30;
const LOG_TAIL_BYTES: u64 = 8 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RebuildInfo {
    /// False for an app that was not built from a checkout (an installed app): the page hides the command.
    available: bool,
    root: Option<String>,
    profiles: Vec<String>,
    last_profile: Option<String>,
}

/// The checkout an executable was built in: the nearest folder above it that holds the runner.
pub(crate) fn find_root(exe: &Path) -> Option<PathBuf> {
    exe.ancestors().skip(1).find(|dir| dir.join(RUNNER).is_file()).map(Path::to_path_buf)
}

/// One plain word, or nothing (the default profile). The same rule as `PROFILE_PATTERN` in `State.ts`.
pub(crate) fn valid_profile(name: &str) -> bool {
    if name.is_empty() {
        return true;
    }
    let mut chars = name.chars();
    name.len() <= 64
        && chars.next().is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// The profile folders of a checkout (`local/profiles`, then `config/profiles`), sorted, each name once.
pub(crate) fn profiles_of(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = ["local", "config"]
        .iter()
        .filter_map(|top| fs::read_dir(root.join(top).join("profiles")).ok())
        .flat_map(|entries| entries.filter_map(Result::ok))
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| !name.is_empty() && valid_profile(name))
        .collect();
    names.sort();
    names.dedup();
    names
}

/// The last `max` bytes of a file as text, starting at a line.
pub(crate) fn tail_of(path: &Path, max: u64) -> String {
    let Ok(bytes) = fs::read(path) else { return String::new() };
    let start = bytes.len().saturating_sub(max as usize);
    let text = String::from_utf8_lossy(&bytes[start..]).into_owned();
    if start == 0 {
        text
    } else {
        text.split_once('\n').map(|(_, rest)| rest.to_owned()).unwrap_or_default()
    }
}

/// A value inside a single-quoted PowerShell string.
pub(crate) fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// The PowerShell that starts the runner apart from the app. `Start-Process` makes the runner a child of a PowerShell that
/// exits at once, so it is not a descendant of the app: stopping the app (`taskkill /T`) does not stop it.
pub(crate) fn launch_script(bun: &Path, root: &Path, dir: &Path, data: &Path, profile: &str) -> String {
    let runner = root.join(RUNNER);
    let arg = |value: &str| ps_quote(&format!("\"{value}\""));
    let args = [
        arg(&runner.to_string_lossy()),
        ps_quote("--data"),
        arg(&data.to_string_lossy()),
        ps_quote("--root"),
        arg(&root.to_string_lossy()),
        ps_quote("--profile"),
        arg(profile),
    ]
    .join(",");
    format!(
        "Start-Process -WindowStyle Hidden -FilePath {} -WorkingDirectory {} -ArgumentList @({}) -RedirectStandardOutput {} -RedirectStandardError {}",
        ps_quote(&bun.to_string_lossy()),
        ps_quote(&root.to_string_lossy()),
        args,
        ps_quote(&dir.join(LOG_FILE).to_string_lossy()),
        ps_quote(&dir.join(ERROR_LOG_FILE).to_string_lossy()),
    )
}

/// Where a program lives, without trusting the app's own PATH: a packaged or managed app can start with a short PATH, and a bare
/// `powershell.exe` or `bun` is then "program not found". Looks in the given PATH first, then in the fixed places.
pub(crate) fn find_program(file: &str, path: Option<&OsString>, fixed: &[PathBuf]) -> Option<PathBuf> {
    let on_path = path.into_iter().flat_map(|value| std::env::split_paths(value).collect::<Vec<_>>());
    on_path.chain(fixed.iter().cloned()).map(|dir| dir.join(file)).find(|candidate| candidate.is_file())
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from)
}

/// Windows PowerShell: the full path under `%SystemRoot%`, which is not in the directories Windows searches for a bare name.
fn powershell_program() -> PathBuf {
    let fixed: Vec<PathBuf> = ["SystemRoot", "windir"].iter().filter_map(|name| env_dir(name)).map(|root| root.join("System32").join("WindowsPowerShell").join("v1.0")).collect();
    find_program("powershell.exe", std::env::var_os("PATH").as_ref(), &fixed).unwrap_or_else(|| PathBuf::from("powershell.exe"))
}

/// The variable that names a `bun.exe` by hand, for a machine where none of the places below holds it.
const BUN_OVERRIDE_ENV: &str = "AGENT_HARNESS_BUN";

/// Where `bun.exe` sits inside a directory: the installer layout (`<dir>\bun.exe`) or the npm global package behind the `bun.cmd` shim
/// (`<dir>\node_modules\bun\bin\bun.exe`, `<dir>` being the npm folder that holds the shim).
const BUN_LAYOUTS: [&[&str]; 2] = [&["bun.exe"], &["node_modules", "bun", "bin", "bun.exe"]];

/// Finds `bun.exe`: the override first, then each directory of PATH and the fixed places, each in both layouts.
pub(crate) fn find_bun(path: Option<&OsString>, over: Option<PathBuf>, fixed: &[PathBuf]) -> Option<PathBuf> {
    if let Some(file) = over.filter(|file| file.is_file()) {
        return Some(file);
    }
    let on_path = path.into_iter().flat_map(|value| std::env::split_paths(value).collect::<Vec<_>>());
    on_path
        .chain(fixed.iter().cloned())
        .flat_map(|dir| BUN_LAYOUTS.iter().map(move |layout| layout.iter().fold(dir.clone(), |at, part| at.join(part))))
        .find(|candidate| candidate.is_file())
}

/// Bun on this machine: the override, PATH, the places its installer uses (`BUN_INSTALL`, `%USERPROFILE%\.bun`) and the npm global folder (`%APPDATA%\npm`).
fn bun_program() -> Option<PathBuf> {
    let mut fixed: Vec<PathBuf> = Vec::new();
    if let Some(install) = env_dir("BUN_INSTALL") {
        fixed.push(install.join("bin"));
    }
    if let Some(home) = env_dir("USERPROFILE") {
        fixed.push(home.join(".bun").join("bin"));
    }
    if let Some(roaming) = env_dir("APPDATA") {
        fixed.push(roaming.join("npm"));
    }
    find_bun(std::env::var_os("PATH").as_ref(), env_dir(BUN_OVERRIDE_ENV), &fixed)
}

fn rebuild_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::data_dir(app).map_err(|error| error.to_string())?.join("rebuild");
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

fn this_root() -> Option<PathBuf> {
    find_root(&std::env::current_exe().ok()?)
}

/// A runner is live when its lock exists and its status was written lately.
fn runner_live(dir: &Path) -> bool {
    dir.join(LOCK_FILE).is_file()
        && fs::metadata(dir.join(STATUS_FILE))
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age.as_secs() < LIVE_SECS)
}

#[tauri::command]
pub(crate) fn app_rebuild_info(app: AppHandle) -> Result<RebuildInfo, String> {
    let dir = rebuild_dir(&app)?;
    let root = this_root();
    Ok(RebuildInfo {
        available: cfg!(windows) && root.is_some(),
        profiles: root.as_deref().map(profiles_of).unwrap_or_default(),
        root: root.map(|path| path.to_string_lossy().into_owned()),
        last_profile: fs::read_to_string(dir.join(LAST_PROFILE_FILE)).ok().map(|text| text.trim().to_owned()).filter(|name| valid_profile(name)),
    })
}

/// The status file as written (the page parses it), or nothing before the first rebuild. Also the tail of the log.
#[derive(Serialize)]
pub(crate) struct RebuildReply {
    status: Option<String>,
    log: String,
}

#[tauri::command]
pub(crate) fn app_rebuild_status(app: AppHandle) -> Result<RebuildReply, String> {
    let dir = rebuild_dir(&app)?;
    Ok(RebuildReply { status: fs::read_to_string(dir.join(STATUS_FILE)).ok(), log: tail_of(&dir.join(LOG_FILE), LOG_TAIL_BYTES) })
}

#[tauri::command]
pub(crate) fn app_rebuild_start(app: AppHandle, profile: String) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("rebuild_unavailable".into());
    }
    if !valid_profile(&profile) {
        return Err("rebuild_bad_profile".into());
    }
    let root = this_root().ok_or("rebuild_unavailable")?;
    let dir = rebuild_dir(&app)?;
    if runner_live(&dir) {
        return Err("rebuild_running".into());
    }
    let data = crate::data_dir(&app).map_err(|error| error.to_string())?;
    let bun = bun_program().ok_or("rebuild_start_failed: bun was not found (looked in PATH, BUN_INSTALL, the .bun folder of the user profile and the npm global folder; set AGENT_HARNESS_BUN to the path of bun.exe)")?;
    let script = launch_script(&bun, &root, &dir, &data, &profile);
    let mut command = std::process::Command::new(powershell_program());
    command.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command.output().map_err(|error| format!("rebuild_start_failed: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("rebuild_start_failed: {}", String::from_utf8_lossy(&output.stderr).trim()))
    }
}

/// The person's go for the swap: the runner polls for this file.
#[tauri::command]
pub(crate) fn app_rebuild_swap(app: AppHandle) -> Result<(), String> {
    fs::write(rebuild_dir(&app)?.join("go"), b"").map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn app_rebuild_cancel(app: AppHandle) -> Result<(), String> {
    fs::write(rebuild_dir(&app)?.join("cancel"), b"").map_err(|error| error.to_string())
}

/// Forget a finished run (done, failed or canceled): the page shows idle again. A live runner is never touched.
#[tauri::command]
pub(crate) fn app_rebuild_ack(app: AppHandle) -> Result<(), String> {
    let dir = rebuild_dir(&app)?;
    if runner_live(&dir) {
        return Err("rebuild_running".into());
    }
    match fs::remove_file(dir.join(STATUS_FILE)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("agha-rebuild-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_root_is_the_nearest_checkout_above_the_exe() {
        let root = folder("root");
        fs::create_dir_all(root.join("apps/agent-harness-app/scripts")).unwrap();
        fs::write(root.join(RUNNER), "").unwrap();
        let exe = root.join("apps/agent-harness-app/src-tauri/target/debug/managed/abc/normal-outer.exe");
        assert_eq!(find_root(&exe), Some(root.clone()));
        assert_eq!(find_root(&std::env::temp_dir().join("elsewhere/app.exe")), None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_profile_is_one_plain_word_or_empty() {
        for ok in ["", "a", "os-llm-gateway", "x1-2"] {
            assert!(valid_profile(ok), "{ok:?}");
        }
        for bad in ["-x", "A", "a b", "a;b", "a/b", "a..b", "a_b", &"a".repeat(65)] {
            assert!(!valid_profile(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_profiles_are_the_folders_of_local_and_config_once_each() {
        let root = folder("profiles");
        for path in ["local/profiles/zeta", "local/profiles/alpha", "config/profiles/alpha", "config/profiles/Bad Name"] {
            fs::create_dir_all(root.join(path)).unwrap();
        }
        fs::write(root.join("config/profiles/a-file"), "").unwrap();
        assert_eq!(profiles_of(&root), vec!["alpha".to_string(), "zeta".to_string()]);
        assert!(profiles_of(&root.join("missing")).is_empty());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn the_log_tail_starts_at_a_line() {
        let dir = folder("tail");
        let log = dir.join("log");
        fs::write(&log, "one\ntwo\nthree\n").unwrap();
        assert_eq!(tail_of(&log, 100), "one\ntwo\nthree\n");
        assert_eq!(tail_of(&log, 8), "three\n");
        assert_eq!(tail_of(&dir.join("none"), 8), "");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_quote_in_a_path_cannot_leave_its_string() {
        assert_eq!(ps_quote("a'b"), "'a''b'");
        let script = launch_script(Path::new("C:\\b\\bun.exe"), Path::new("C:\\it's\\repo"), Path::new("C:\\d\\rebuild"), Path::new("C:\\d"), "gw");
        assert!(script.contains("'C:\\it''s\\repo'"));
        assert!(script.contains("'\"C:\\d\"'"));
        assert!(script.contains("'--profile','\"gw\"'"));
        assert!(script.starts_with("Start-Process -WindowStyle Hidden -FilePath 'C:\\b\\bun.exe'"));
    }

    #[test]
    fn a_program_is_found_on_the_path_or_in_a_fixed_place() {
        let dir = folder("program");
        let (on_path, fixed) = (dir.join("a"), dir.join("b"));
        fs::create_dir_all(&on_path).unwrap();
        fs::create_dir_all(&fixed).unwrap();
        fs::write(on_path.join("one.exe"), b"").unwrap();
        fs::write(fixed.join("two.exe"), b"").unwrap();
        let path = std::env::join_paths([&on_path]).unwrap();
        assert_eq!(find_program("one.exe", Some(&path), &[fixed.clone()]), Some(on_path.join("one.exe")));
        assert_eq!(find_program("two.exe", Some(&path), &[fixed.clone()]), Some(fixed.join("two.exe")));
        assert_eq!(find_program("two.exe", None, &[fixed.clone()]), Some(fixed.join("two.exe")));
        assert_eq!(find_program("three.exe", Some(&path), &[fixed]), None);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn bun_is_found_in_the_installer_layout_and_in_the_npm_global_package() {
        let dir = folder("bun-layouts");
        let (installer, npm) = (dir.join("installer"), dir.join("npm"));
        let package = npm.join("node_modules").join("bun").join("bin");
        fs::create_dir_all(&installer).unwrap();
        fs::create_dir_all(&package).unwrap();
        fs::write(installer.join("bun.exe"), b"").unwrap();
        fs::write(package.join("bun.exe"), b"").unwrap();
        assert_eq!(find_bun(None, None, &[installer.clone()]), Some(installer.join("bun.exe")));
        assert_eq!(find_bun(None, None, &[npm.clone()]), Some(package.join("bun.exe")));
        let path = std::env::join_paths([&npm]).unwrap();
        assert_eq!(find_bun(Some(&path), None, &[]), Some(package.join("bun.exe")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_bun_named_by_hand_wins_and_a_missing_one_is_ignored() {
        let dir = folder("bun-override");
        let (named, other) = (dir.join("named").join("bun.exe"), dir.join("other"));
        fs::create_dir_all(named.parent().unwrap()).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(&named, b"").unwrap();
        fs::write(other.join("bun.exe"), b"").unwrap();
        assert_eq!(find_bun(None, Some(named.clone()), &[other.clone()]), Some(named));
        assert_eq!(find_bun(None, Some(dir.join("missing.exe")), &[other.clone()]), Some(other.join("bun.exe")));
        assert_eq!(find_bun(None, None, &[dir.join("empty")]), None);
        let _ = fs::remove_dir_all(dir);
    }
}
