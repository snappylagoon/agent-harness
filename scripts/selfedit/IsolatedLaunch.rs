// Isolated verification may use explicit process variables, never the user's registry.
pub fn registry_fallback_allowed(mode: Option<&std::ffi::OsStr>) -> bool {
    mode != Some(std::ffi::OsStr::new("1"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_mode_disables_only_the_registry_fallback() {
        assert!(!registry_fallback_allowed(Some(std::ffi::OsStr::new("1"))));
        assert!(registry_fallback_allowed(None));
        assert!(registry_fallback_allowed(Some(std::ffi::OsStr::new("0"))));
    }
}
