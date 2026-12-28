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

/// Drops the Windows `\\?\` verbatim prefix (`\\?\C:\...` -> `C:\...`, `\\?\UNC\server\share` -> `\\server\share`) so child tools
/// (`git`, `cmd`, Node `path.resolve`, PowerShell) receive an ordinary Win32 path.
pub(crate) fn plain_path(path: &Path) -> PathBuf {
    let Some(text) = path.to_str() else { return path.to_path_buf() };
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{unc}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        if rest.as_bytes().get(1) == Some(&b':') {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

/// The checkout an executable was built in: the nearest folder above it that holds the runner.
pub(crate) fn find_root(exe: &Path) -> Option<PathBuf> {
    let clean = plain_path(exe);
    clean.ancestors().skip(1).find(|dir| dir.join(RUNNER).is_file()).map(Path::to_path_buf)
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

/// The arguments passed to `bun.exe` to start the runner detached. `--spawn` tells `RebuildDesktop.ts` to open `<data>/rebuild/rebuild.log`,
/// spawn a detached background copy of itself without `--spawn`, and return at once: the background runner's parent is the short-lived
/// trampoline, not the app, so `taskkill /T` on the app during the swap does not kill the runner. Passing arguments directly avoids
/// PowerShell `Start-Process` wildcard path resolution on `\\?\` or `[...]` paths.
pub(crate) fn launch_args(root: &Path, data: &Path, profile: &str) -> Vec<OsString> {
    let clean_root = plain_path(root);
    let clean_data = plain_path(data);
    vec![
        OsString::from("--no-install"),
        OsString::from("--no-env-file"),
        clean_root.join(RUNNER).into_os_string(),
        OsString::from("--spawn"),
        OsString::from("--data"),
        clean_data.into_os_string(),
        OsString::from("--root"),
        clean_root.into_os_string(),
        OsString::from("--profile"),
        OsString::from(profile),
    ]
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|value| !value.is_empty()).map(|value| plain_path(Path::new(&value)))
}

/// The user's home folder, even when the managed launcher cleared `USERPROFILE` and kept only `LOCALAPPDATA` / `APPDATA`
/// (`<home>\AppData\Local` or `<home>\AppData\Roaming`).
pub(crate) fn home_from_env(userprofile: Option<PathBuf>, local_appdata: Option<PathBuf>, appdata: Option<PathBuf>) -> Option<PathBuf> {
    if userprofile.is_some() {
        return userprofile;
    }
    [local_appdata, appdata].into_iter().flatten().find_map(|dir| {
        let app_data = dir.parent()?;
        app_data.file_name().is_some_and(|name| name.eq_ignore_ascii_case("AppData")).then(|| app_data.parent().map(Path::to_path_buf)).flatten()
    })
}

/// The variable that names a `bun.exe` by hand, for a machine where none of the places below holds it.
const BUN_OVERRIDE_ENV: &str = "AGENT_HARNESS_BUN";

/// Where `bun.exe` sits inside a directory: the installer layout (`<dir>\bun.exe`) or the npm global package behind the `bun.cmd` shim
/// (`<dir>\node_modules\bun\bin\bun.exe`, `<dir>` being the npm folder that holds the shim).
const BUN_LAYOUTS: [&[&str]; 2] = [&["bun.exe"], &["node_modules", "bun", "bin", "bun.exe"]];

/// Finds `bun.exe`: the override first, then each directory of PATH and the fixed places, each in both layouts.
pub(crate) fn find_bun(path: Option<&OsString>, over: Option<PathBuf>, fixed: &[PathBuf]) -> Option<PathBuf> {
    if let Some(file) = over.map(|p| plain_path(&p)).filter(|file| file.is_file()) {
        return Some(file);
    }
    let on_path = path.into_iter().flat_map(|value| std::env::split_paths(value).collect::<Vec<_>>());
    on_path
        .chain(fixed.iter().cloned())
        .map(|dir| plain_path(&dir))
        .flat_map(|dir| BUN_LAYOUTS.iter().map(move |layout| layout.iter().fold(dir.clone(), |at, part| at.join(part))))
        .find(|candidate| candidate.is_file())
}

/// Bun on this machine: the override, PATH, the places its installer uses (`BUN_INSTALL`, `%USERPROFILE%\.bun`) and the npm global folder (`%APPDATA%\npm`).
fn bun_program() -> Option<PathBuf> {
    let mut fixed: Vec<PathBuf> = Vec::new();
    if let Some(install) = env_dir("BUN_INSTALL") {
        fixed.push(install.join("bin"));
    }
    if let Some(home) = home_from_env(env_dir("USERPROFILE"), env_dir("LOCALAPPDATA"), env_dir("APPDATA")) {
        fixed.push(home.join(".bun").join("bin"));
    }
    if let Some(roaming) = env_dir("APPDATA") {
        fixed.push(roaming.join("npm"));
    }
    find_bun(std::env::var_os("PATH").as_ref(), env_dir(BUN_OVERRIDE_ENV), &fixed)
}

fn plain_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    crate::data_dir(app).map(|dir| plain_path(&dir)).map_err(|error| error.to_string())
}

fn rebuild_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = plain_data_dir(app)?.join("rebuild");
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
    let data = plain_data_dir(&app)?;
    let bun = bun_program().ok_or("rebuild_start_failed: bun was not found (looked in PATH, BUN_INSTALL, the .bun folder of the user profile and the npm global folder; set AGENT_HARNESS_BUN to the path of bun.exe)")?;
    let mut command = std::process::Command::new(&bun);
    command.current_dir(&root).args(launch_args(&root, &data, &profile));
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
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = if !stderr.trim().is_empty() { stderr.trim() } else { stdout.trim() };
        Err(format!("rebuild_start_failed: {}", if detail.is_empty() { format!("exit {}", output.status) } else { detail.to_owned() }))
    }
}

/// What the go file holds: nothing waits for running agent turns to end, `force` stops them (apps/agent-harness-app/scripts/RebuildGuard.ts).
pub(crate) fn go_contents(force: bool) -> &'static [u8] {
    if force { b"force" } else { b"" }
}

/// The person's go for the swap: the runner polls for this file. `force` says to stop running turns instead of waiting for them.
#[tauri::command]
pub(crate) fn app_rebuild_swap(app: AppHandle, force: Option<bool>) -> Result<(), String> {
    fs::write(rebuild_dir(&app)?.join("go"), go_contents(force.unwrap_or(false))).map_err(|error| error.to_string())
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
        let dir = plain_path(&std::env::temp_dir()).join(format!("agha-rebuild-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn verbatim_windows_prefixes_become_plain_win32_paths() {
        assert_eq!(plain_path(Path::new(r"\\?\C:\Users\me\AppData\Roaming\com.agentharness.desktop")), PathBuf::from(r"C:\Users\me\AppData\Roaming\com.agentharness.desktop"));
        assert_eq!(plain_path(Path::new(r"\\?\UNC\srv\share\dir")), PathBuf::from(r"\\srv\share\dir"));
        assert_eq!(plain_path(Path::new(r"C:\Users\me\repo")), PathBuf::from(r"C:\Users\me\repo"));
    }

    #[test]
    fn the_root_is_the_nearest_checkout_above_the_exe_without_verbatim_prefix() {
        let root = folder("root");
        fs::create_dir_all(root.join("apps/agent-harness-app/scripts")).unwrap();
        fs::write(root.join(RUNNER), "").unwrap();
        let exe = PathBuf::from(format!(r"\\?\{}", root.join("apps/agent-harness-app/src-tauri/target/debug/agent-harness-app.exe").display()));
        assert_eq!(find_root(&exe), Some(root.clone()));
        assert_eq!(find_root(&std::env::temp_dir().join("elsewhere/app.exe")), None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn the_go_file_says_force_only_when_asked() {
        assert_eq!(go_contents(false), b"");
        assert_eq!(go_contents(true), b"force");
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
    fn launch_args_pass_plain_paths_and_keep_special_characters_literal() {
        let args: Vec<String> = launch_args(
            Path::new(r"\\?\C:\it's [here]\repo"),
            Path::new(r"\\?\C:\Users\me\AppData\Roaming\com.agentharness.desktop"),
            "os-llm-gateway-apex",
        )
        .into_iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
        assert_eq!(
            args,
            vec![
                "--no-install",
                "--no-env-file",
                &Path::new(r"C:\it's [here]\repo").join(RUNNER).to_string_lossy(),
                "--spawn",
                "--data",
                r"C:\Users\me\AppData\Roaming\com.agentharness.desktop",
                "--root",
                r"C:\it's [here]\repo",
                "--profile",
                "os-llm-gateway-apex",
            ]
        );
    }

    #[test]
    fn home_is_recovered_from_appdata_when_userprofile_was_cleared() {
        assert_eq!(
            home_from_env(Some(PathBuf::from(r"C:\Users\direct")), Some(PathBuf::from(r"C:\Users\other\AppData\Local")), None),
            Some(PathBuf::from(r"C:\Users\direct"))
        );
        assert_eq!(
            home_from_env(None, Some(PathBuf::from(r"C:\Users\U005345\AppData\Local")), None),
            Some(PathBuf::from(r"C:\Users\U005345"))
        );
        assert_eq!(
            home_from_env(None, None, Some(PathBuf::from(r"C:\Users\U005345\AppData\Roaming"))),
            Some(PathBuf::from(r"C:\Users\U005345"))
        );
        assert_eq!(home_from_env(None, Some(PathBuf::from(r"C:\custom\local")), None), None);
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
