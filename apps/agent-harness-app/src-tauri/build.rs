fn main() {
    // Fixed build input only. Runtime records and environment paths cannot supply installation authority.
    let manifest = std::path::Path::new("resources/managed/install.json");
    println!("cargo:rerun-if-changed={}", manifest.display());
    let bytes = std::fs::read(manifest).unwrap_or_default();
    assert!(bytes.len() <= 65536, "managed desktop manifest exceeds bounds");
    // Missing preparation remains a compiled unavailable installation, never an unmanaged fallback.
    std::fs::write(std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("managed-install.json"), bytes).unwrap();
    tauri_build::build()
}
