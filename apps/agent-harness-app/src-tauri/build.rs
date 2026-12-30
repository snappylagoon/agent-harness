fn main() {
    println!("cargo:rerun-if-env-changed=AGENT_HARNESS_ISOLATED_BUILD_DIR");
    let manifest = std::env::var_os("AGENT_HARNESS_ISOLATED_BUILD_DIR")
        .map(|root| std::path::PathBuf::from(root).join("resources/managed/active/install.json"))
        .unwrap_or_else(|| std::path::PathBuf::from("resources/managed/active/install.json"));
    println!("cargo:rerun-if-changed={}", manifest.display());
    let bytes = std::fs::read(&manifest).unwrap_or_default();
    assert!(bytes.len() <= 65536, "managed desktop manifest exceeds bounds");
    if std::env::var_os("AGENT_HARNESS_ISOLATED_BUILD_DIR").is_some() {
        assert!(!bytes.is_empty(), "isolated managed manifest is missing");
    }
    std::fs::write(std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("managed-install.json"), &bytes).unwrap();
    tauri_build::build();
    assert_eq!(
        std::fs::read(&manifest).unwrap_or_default(),
        bytes,
        "active managed resources changed during the build"
    );
}
