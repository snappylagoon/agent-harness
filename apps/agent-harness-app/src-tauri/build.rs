fn main() {
    let manifest = std::path::Path::new("resources/managed/active/install.json");
    println!("cargo:rerun-if-changed={}", manifest.display());
    let bytes = std::fs::read(manifest).unwrap_or_default();
    assert!(bytes.len() <= 65536, "managed desktop manifest exceeds bounds");
    std::fs::write(std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("managed-install.json"), &bytes).unwrap();
    tauri_build::build();
    assert_eq!(
        std::fs::read(manifest).unwrap_or_default(),
        bytes,
        "active managed resources changed during the build"
    );
}
