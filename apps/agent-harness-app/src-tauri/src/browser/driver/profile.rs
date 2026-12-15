//! Per-site persistent agent profile: pure, platform-independent custody rules.
//!
//! | mode  | created             | on page cleanup | deleted by              |
//! |-------|---------------------|-----------------|-------------------------|
//! | Fresh | per page            | root deleted    | page cleanup            |
//! | Site  | first open per site | released only   | `forget_site_profile`   |
//!
//! A site profile lives under `<agent_root>/browser-agent-profiles/<site dir>`, a directory the
//! agent owns. It may never equal, contain or sit inside a protected root (the person's workspace
//! or ordinary browser profile). One advisory file lock per site (`<site dir>.lock`, beside the
//! profile) keeps two panes from sharing a profile; the OS releases it if the process dies.
use serde::{Deserialize, Serialize};
use std::{
    fmt,
    fs::{File, OpenOptions, TryLockError},
    path::{Component, Path, PathBuf},
};

/// Directory under the agent root that holds every site profile.
pub(crate) const SITE_PROFILES_DIR: &str = "browser-agent-profiles";

/// Profile lifetime for an agent page. Wire values `fresh` and `site` (protocol `BrowserProfileMode`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProfileMode {
    Fresh,
    Site,
}

/// What page cleanup does with the profile root.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CleanupAction {
    DeleteRoot,
    ReleaseOnly,
}

/// Fresh roots are deleted at close; site roots are only released, never deleted by cleanup.
pub(crate) fn cleanup_action(mode: ProfileMode) -> CleanupAction {
    match mode {
        ProfileMode::Fresh => CleanupAction::DeleteRoot,
        ProfileMode::Site => CleanupAction::ReleaseOnly,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ProfileError {
    UnsupportedScheme,
    Credentialed,
    IpHost,
    Loopback,
    InvalidHost,
    InvalidPort,
    NotSiteMode,
    UnsafeRoot,
    Locked,
    Io(String),
}
impl fmt::Display for ProfileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::UnsupportedScheme => "site_profile_scheme_unsupported",
            Self::Credentialed => "site_profile_credentialed_url",
            Self::IpHost => "site_profile_ip_host",
            Self::Loopback => "site_profile_loopback_host",
            Self::InvalidHost => "site_profile_host_invalid",
            Self::InvalidPort => "site_profile_port_invalid",
            Self::NotSiteMode => "site_profile_not_site_mode",
            Self::UnsafeRoot => "site_profile_root_unsafe",
            Self::Locked => "site_profile_locked",
            Self::Io(_) => "site_profile_io",
        })
    }
}

/// A validated site identity: lowercase host plus a path-safe, hash-suffixed directory name.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct SiteKey {
    host: String,
    dir: String,
}
impl SiteKey {
    pub(crate) fn host(&self) -> &str {
        &self.host
    }
    pub(crate) fn dir_name(&self) -> &str {
        &self.dir
    }
}

fn fnv1a(seed: u64, bytes: &[u8]) -> u64 {
    bytes.iter().fold(seed, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

fn valid_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Derive the site identity from an origin URL. Only the host is identity: scheme (http or https),
/// port and path are ignored. IP literals, single-label and loopback hosts, credentialed URLs and
/// non-ASCII hosts (callers pass punycode) are refused.
pub(crate) fn site_key(origin_url: &str) -> Result<SiteKey, ProfileError> {
    let (scheme, rest) = origin_url
        .split_once("://")
        .ok_or(ProfileError::UnsupportedScheme)?;
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")) {
        return Err(ProfileError::UnsupportedScheme);
    }
    let end = rest
        .find(['/', '?', '#', '\\'])
        .unwrap_or(rest.len());
    let authority = &rest[..end];
    if authority.contains('@') {
        return Err(ProfileError::Credentialed);
    }
    if authority.starts_with('[') {
        return Err(ProfileError::IpHost);
    }
    let host = match authority.rsplit_once(':') {
        Some((host, port)) => {
            let ok = !port.is_empty()
                && port.len() <= 5
                && port.bytes().all(|b| b.is_ascii_digit())
                && port.parse::<u32>().is_ok_and(|p| p <= 65535);
            if !ok {
                return Err(ProfileError::InvalidPort);
            }
            host
        }
        None => authority,
    };
    let host = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    if host.is_empty() || host.len() > 253 || !host.is_ascii() {
        return Err(ProfileError::InvalidHost);
    }
    let labels: Vec<&str> = host.split('.').collect();
    if !labels.iter().all(|l| valid_label(l)) {
        return Err(ProfileError::InvalidHost);
    }
    if host == "localhost" || host.ends_with(".localhost") {
        return Err(ProfileError::Loopback);
    }
    let tld = labels[labels.len() - 1];
    if !tld.as_bytes()[0].is_ascii_alphabetic() {
        // all-numeric and 0x-style hosts are IP spellings
        return Err(ProfileError::IpHost);
    }
    if labels.len() < 2 {
        return Err(ProfileError::Loopback);
    }
    let digest = format!(
        "{:016x}{:016x}",
        fnv1a(0xcbf2_9ce4_8422_2325, host.as_bytes()),
        fnv1a(0x8422_2325_cbf2_9ce4, host.as_bytes())
    );
    let readable: String = host.chars().take(40).map(|c| if c == '.' { '-' } else { c }).collect();
    let dir = format!("{readable}-{digest}");
    Ok(SiteKey { host, dir })
}

/// Lexical, case-insensitive component list; `None` for relative paths or `.`/`..` components.
fn components(path: &Path) -> Option<Vec<String>> {
    if !path.is_absolute() {
        return None;
    }
    let mut out = Vec::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => {
                use std::path::Prefix::{Disk, VerbatimDisk};
                match prefix.kind() {
                    Disk(d) | VerbatimDisk(d) => out.push(format!("disk:{}", (d as char).to_ascii_lowercase())),
                    _ => out.push(prefix.as_os_str().to_string_lossy().to_lowercase()),
                }
            }
            Component::RootDir => out.push("/".into()),
            Component::Normal(part) => out.push(part.to_string_lossy().to_lowercase()),
            Component::CurDir | Component::ParentDir => return None,
        }
    }
    Some(out)
}

fn overlaps(a: &[String], b: &[String]) -> bool {
    let n = a.len().min(b.len());
    a[..n] == b[..n]
}

fn validated_base(agent_root: &Path, protected: &[PathBuf]) -> Result<PathBuf, ProfileError> {
    let base = agent_root.join(SITE_PROFILES_DIR);
    let base_parts = components(&base).ok_or(ProfileError::UnsafeRoot)?;
    for root in protected {
        let parts = components(root).ok_or(ProfileError::UnsafeRoot)?;
        if overlaps(&base_parts, &parts) {
            return Err(ProfileError::UnsafeRoot);
        }
    }
    Ok(base)
}

/// Directory of one site's persistent profile. Refuses `Fresh` mode and any agent root that
/// equals, contains or sits inside a protected root (workspace, ordinary browser profile).
pub(crate) fn site_profile_root(
    agent_root: &Path,
    mode: ProfileMode,
    site: &SiteKey,
    protected: &[PathBuf],
) -> Result<PathBuf, ProfileError> {
    if mode != ProfileMode::Site {
        return Err(ProfileError::NotSiteMode);
    }
    Ok(validated_base(agent_root, protected)?.join(site.dir_name()))
}

/// Exclusive hold on one site profile. Dropping it releases the lock; the profile stays on disk.
pub(crate) struct SiteProfileLease {
    root: PathBuf,
    _lock: File,
}
impl SiteProfileLease {
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }
    /// Release the lock without touching the profile.
    pub(crate) fn release(self) {}
}

fn lock_site(base: &Path, site: &SiteKey) -> Result<File, ProfileError> {
    std::fs::create_dir_all(base).map_err(|e| ProfileError::Io(e.to_string()))?;
    let lock = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(base.join(format!("{}.lock", site.dir_name())))
        .map_err(|e| ProfileError::Io(e.to_string()))?;
    match lock.try_lock() {
        Ok(()) => Ok(lock),
        Err(TryLockError::WouldBlock) => Err(ProfileError::Locked),
        Err(TryLockError::Error(e)) => Err(ProfileError::Io(e.to_string())),
    }
}

/// Create (if missing) and exclusively lock the site profile; a second open while held returns
/// `ProfileError::Locked`. The caller still runs `preflight` and attests the view against `root()`.
pub(crate) fn open_site_profile(
    agent_root: &Path,
    site: &SiteKey,
    protected: &[PathBuf],
) -> Result<SiteProfileLease, ProfileError> {
    let root = site_profile_root(agent_root, ProfileMode::Site, site, protected)?;
    let lock = lock_site(root.parent().ok_or(ProfileError::UnsafeRoot)?, site)?;
    std::fs::create_dir_all(&root).map_err(|e| ProfileError::Io(e.to_string()))?;
    Ok(SiteProfileLease { root, _lock: lock })
}

/// The only way a site profile is deleted: needs the lock (so it is refused while a pane holds it).
pub(crate) fn forget_site_profile(
    agent_root: &Path,
    site: &SiteKey,
    protected: &[PathBuf],
) -> Result<(), ProfileError> {
    let root = site_profile_root(agent_root, ProfileMode::Site, site, protected)?;
    let _lock = lock_site(root.parent().ok_or(ProfileError::UnsafeRoot)?, site)?;
    match std::fs::remove_dir_all(&root) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(ProfileError::Io(e.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ah-site-profile-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn site_key_table() {
        let ok = |url: &str| site_key(url).map(|k| k.host().to_string());
        for (url, expected) in [
            ("https://example.com/path?q=1#x", Ok("example.com")),
            ("HTTPS://Example.COM", Ok("example.com")),
            ("http://shop.example.co.uk", Ok("shop.example.co.uk")),
            ("https://example.com.", Ok("example.com")),
            ("https://example.com:8443/x", Ok("example.com")),
            ("https://xn--bcher-kva.example", Ok("xn--bcher-kva.example")),
            ("https://127.0.0.1/", Err(ProfileError::IpHost)),
            ("https://10.0.0.1:80/", Err(ProfileError::IpHost)),
            ("https://0x7f.0x1/", Err(ProfileError::IpHost)),
            ("https://[::1]/", Err(ProfileError::IpHost)),
            ("https://localhost/", Err(ProfileError::Loopback)),
            ("https://app.localhost/", Err(ProfileError::Loopback)),
            ("https://intranet/", Err(ProfileError::Loopback)),
            ("https://user:pw@example.com/", Err(ProfileError::Credentialed)),
            ("https://example.com:abc/", Err(ProfileError::InvalidPort)),
            ("https://example.com:99999/", Err(ProfileError::InvalidPort)),
            ("https://example.com:/", Err(ProfileError::InvalidPort)),
            ("ftp://example.com/", Err(ProfileError::UnsupportedScheme)),
            ("example.com", Err(ProfileError::UnsupportedScheme)),
            ("https://bücher.example/", Err(ProfileError::InvalidHost)),
            ("https://../etc/passwd", Err(ProfileError::InvalidHost)),
            ("https://a/../b.com/", Err(ProfileError::Loopback)),
            ("https://exa%2fmple.com/", Err(ProfileError::InvalidHost)),
            ("https://-bad.example.com/", Err(ProfileError::InvalidHost)),
            ("https://a..b.com/", Err(ProfileError::InvalidHost)),
            ("https://", Err(ProfileError::InvalidHost)),
        ] {
            assert_eq!(ok(url), expected.map(String::from), "{url}");
        }
    }

    #[test]
    fn site_key_directory_is_path_safe_and_distinct() {
        let a = site_key("https://a-b.com").unwrap();
        let b = site_key("https://a.b.com").unwrap();
        assert_ne!(a.dir_name(), b.dir_name());
        assert_eq!(a, site_key("https://A-B.com:443/x").unwrap());
        for key in [a, b] {
            assert!(key
                .dir_name()
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-'));
        }
    }

    #[test]
    fn site_root_refused_for_fresh_and_protected_overlap() {
        let site = site_key("https://example.com").unwrap();
        let agent = scratch("iso").join("agent");
        let ws = scratch("iso-ws");
        let none: Vec<PathBuf> = vec![];
        assert_eq!(
            site_profile_root(&agent, ProfileMode::Fresh, &site, &none),
            Err(ProfileError::NotSiteMode)
        );
        let root = site_profile_root(&agent, ProfileMode::Site, &site, &[ws.clone()]).unwrap();
        assert!(root.starts_with(agent.join(SITE_PROFILES_DIR)));
        for protected in [
            agent.clone(),
            agent.join(SITE_PROFILES_DIR),
            agent.parent().unwrap().to_path_buf(),
            PathBuf::from(agent.to_string_lossy().to_uppercase()),
            agent.join("..").join("agent"),
        ] {
            assert_eq!(
                site_profile_root(&agent, ProfileMode::Site, &site, &[protected.clone()]),
                Err(ProfileError::UnsafeRoot),
                "{protected:?}"
            );
        }
        assert_eq!(
            site_profile_root(Path::new("relative"), ProfileMode::Site, &site, &none),
            Err(ProfileError::UnsafeRoot)
        );
    }

    #[test]
    fn second_open_is_locked_until_release() {
        let agent = scratch("lock");
        let site = site_key("https://example.com").unwrap();
        let first = open_site_profile(&agent, &site, &[]).unwrap();
        assert!(first.root().is_dir());
        assert_eq!(open_site_profile(&agent, &site, &[]).err(), Some(ProfileError::Locked));
        assert_eq!(forget_site_profile(&agent, &site, &[]), Err(ProfileError::Locked));
        let other = site_key("https://other.example").unwrap();
        assert!(open_site_profile(&agent, &other, &[]).is_ok());
        first.release();
        assert!(open_site_profile(&agent, &site, &[]).is_ok());
    }

    #[test]
    fn cleanup_keeps_site_and_deletes_fresh_only_forget_removes_site() {
        assert_eq!(cleanup_action(ProfileMode::Fresh), CleanupAction::DeleteRoot);
        assert_eq!(cleanup_action(ProfileMode::Site), CleanupAction::ReleaseOnly);
        let agent = scratch("forget");
        let site = site_key("https://example.com").unwrap();
        let lease = open_site_profile(&agent, &site, &[]).unwrap();
        let root = lease.root().to_path_buf();
        std::fs::write(root.join("Cookies"), b"x").unwrap();
        lease.release();
        assert!(root.join("Cookies").is_file());
        forget_site_profile(&agent, &site, &[]).unwrap();
        assert!(!root.exists());
        assert_eq!(forget_site_profile(&agent, &site, &[]), Ok(()));
    }

    #[test]
    fn profile_mode_wire_values() {
        assert_eq!(serde_json::to_string(&ProfileMode::Fresh).unwrap(), "\"fresh\"");
        assert_eq!(serde_json::from_str::<ProfileMode>("\"site\"").unwrap(), ProfileMode::Site);
    }
}
