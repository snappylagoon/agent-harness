//! Explicit debug-only, private disposable provisioning. Never an installed/renderer activation path.
use crate::managed_desktop::NativeDesktopState;
use std::{
    io,
    path::{Path, PathBuf},
};
const FLAG: &str = "--managed-desktop-fixture";
fn scoped_path(root: &Path, path: &Path) -> bool {
    path.is_absolute()
        && path.starts_with(root)
        && path != root
        && !path.components().any(|part| matches!(part, std::path::Component::ParentDir | std::path::Component::CurDir))
}
fn failure() -> io::Error {
    io::Error::other("managed_desktop_fixture_unavailable")
}
fn requested(args: &[std::ffi::OsString], debug: bool) -> io::Result<Option<PathBuf>> {
    if !args.iter().any(|arg| arg == FLAG) {
        return Ok(None);
    }
    if !debug || args.len() != 2 || args[0] != FLAG {
        return Err(failure());
    }
    let path = PathBuf::from(&args[1]);
    if !path.is_absolute() {
        return Err(failure());
    }
    Ok(Some(path))
}
pub(crate) struct Selection {
    pub state: NativeDesktopState,
    pub fixture: bool,
}
pub(crate) fn select() -> io::Result<Selection> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let Some(path) = requested(&args, cfg!(debug_assertions))? else {
        return Ok(Selection {
            state: NativeDesktopState::default(),
            fixture: false,
        });
    };
    #[cfg(all(windows, debug_assertions))]
    {
        return Ok(Selection {
            state: load(&path)?,
            fixture: true,
        });
    }
    #[cfg(not(all(windows, debug_assertions)))]
    {
        let _ = path;
        Err(failure())
    }
}
#[cfg(all(windows, debug_assertions))]
mod record {
    use super::*;
    use serde::Deserialize;
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    pub struct Artifact {
        pub program: PathBuf,
        pub digest: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct Script {
        pub program: PathBuf,
        pub program_digest: String,
        pub script: PathBuf,
        pub script_digest: String,
        pub assets: Vec<crate::desktop_bootstrap::ScriptAsset>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct Install {
        pub version: u32,
        pub root: PathBuf,
        pub source_root: PathBuf,
        pub profile_root: PathBuf,
        pub helper: Artifact,
        pub driver: Script,
        pub engine: Script,
        pub build_id: String,
    }
    impl Script {
        pub fn installation(self) -> crate::desktop_bootstrap::ScriptInstall {
            crate::desktop_bootstrap::ScriptInstall {
                runtime: crate::reviewed_artifact::ReviewedArtifact {
                    path: self.program,
                    digest: self.program_digest,
                },
                script: crate::reviewed_artifact::ReviewedArtifact {
                    path: self.script,
                    digest: self.script_digest,
                },
                assets: self.assets,
            }
        }
    }
}
#[cfg(all(windows, debug_assertions))]
fn load(path: &Path) -> io::Result<NativeDesktopState> {
    use crate::{
        reviewed_artifact::{safe_absolute, ReviewedArtifact},
        supervisor::windows_owner::{
            create_restricted_root, verify_private_file, verify_restricted_root,
        },
    };
    use std::{fs::OpenOptions, io::Read, os::windows::fs::OpenOptionsExt};
    safe_absolute(path)?;
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)?;
    verify_private_file(&file)?;
    if file.metadata()?.len() > 64 * 1024 {
        return Err(failure());
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let record: record::Install = serde_json::from_slice(&bytes).map_err(|_| failure())?;
    if record.version != 1 || record.build_id.is_empty() || record.build_id.len() > 128 {
        return Err(failure());
    }
    safe_absolute(&record.root)?;
    verify_restricted_root(&record.root)?;
    let root = record.root.canonicalize()?;
    if path.parent().ok_or_else(failure)?.canonicalize()? != root {
        return Err(failure());
    }
    let scoped = |path: &Path| -> io::Result<PathBuf> {
        if !scoped_path(&record.root, path) {
            return Err(failure());
        }
        if !path.exists() {
            create_restricted_root(path)?;
        }
        safe_absolute(path)?;
        let result = path.canonicalize()?;
        if !result.starts_with(&root) || result == root {
            return Err(failure());
        }
        verify_restricted_root(&result)?;
        Ok(result)
    };
    let source = scoped(&record.source_root)?;
    let profile = scoped(&record.profile_root)?;
    let data = scoped(&record.root.join("data"))?;
    let deployment = scoped(&record.root.join("deployment"))?;
    let working = scoped(&record.root.join("deployment/work"))?;
    for (name, expected) in [
        ("AGENT_HARNESS_DATA_DIR", &data),
        ("WEBVIEW2_USER_DATA_FOLDER", &profile),
    ] {
        let supplied = std::env::var_os(name).ok_or_else(failure)?;
        if PathBuf::from(supplied).canonicalize()? != *expected {
            return Err(failure());
        }
    }
    let engine_data = scoped(&record.root.join("data/engine"))?;
    NativeDesktopState::reviewed(crate::desktop_bootstrap::DesktopInstall {
        helper: ReviewedArtifact {
            path: record.helper.program,
            digest: record.helper.digest,
        },
        driver: Some(record.driver.installation()),
        engine: record.engine.installation(),
        source_root: source,
        deployment_root: deployment,
        working_directory: working,
        engine_args: vec![
            "--data".into(),
            engine_data.to_str().ok_or_else(failure)?.into(),
            "--host".into(),
            "127.0.0.1".into(),
            "--port".into(),
            "0".into(),
        ],
        build_id: record.build_id,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn release_and_default_cannot_activate_fixture() {
        assert!(requested(&[], false).unwrap().is_none());
        let args = vec![FLAG.into(), "C:/private/install.json".into()];
        assert!(requested(&args, false).is_err());
        assert!(requested(&args, true).unwrap().is_some());
        assert!(requested(&[FLAG.into(), "relative.json".into()], true).is_err());
    }
    #[test]
    fn scoped_paths_refuse_escape_before_creating_any_directory() {
        let root = Path::new("C:/private/task");
        for path in ["C:/private/task/../outside", "C:/private/task/x/../../outside", "C:/private/task", "C:/private/other", "relative"] {
            assert!(!scoped_path(root, Path::new(path)));
        }
        assert!(scoped_path(root, Path::new("C:/private/task/data")));
    }
    #[cfg(all(windows, debug_assertions))]
    #[test]
    fn fixture_record_has_no_extra_authority_or_optional_companions() {
        assert!(serde_json::from_str::<record::Artifact>(
            r#"{"program":"C:/p.exe","digest":"a","capability":"foreign"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<record::Script>(r#"{"program":"C:/bun.exe","programDigest":"a","script":"C:/engine.js","scriptDigest":"b"}"#).is_err());
    }
}
