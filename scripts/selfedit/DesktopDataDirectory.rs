use crate::native::{
    reviewed_artifact::{pin_path, safe_absolute},
    windows_owner::{create_restricted_root, verify_restricted_root},
};
use std::{fs::{self, File}, io, path::{Component, Path}};

// Validate -> pin existing ancestors -> create and pin missing directories -> validate full path.
// A failure never falls back to following a reparse point or accepting an unpinned ancestor.
pub fn create_data(path: &Path) -> io::Result<Vec<File>> {
    let refused = || io::Error::other("normal_desktop_data_directory_refused");
    if !path.is_absolute() || path.components().any(|part| matches!(part, Component::ParentDir)) {
        return Err(refused());
    }
    // Reject unsupported prefixes/drives before metadata traversal (including remote paths).
    safe_absolute(path.ancestors().last().ok_or_else(refused)?)?;
    let mut missing = Vec::new();
    let mut ancestor = path;
    loop {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) => {
                if !metadata.is_dir() { return Err(refused()); }
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                missing.push(ancestor.to_path_buf());
                ancestor = ancestor.parent().ok_or_else(refused)?;
            }
            Err(error) => return Err(error),
        }
    }
    // pin_path validates the whole existing chain and prevents ancestor replacement.
    let mut pins = pin_path(ancestor)?;
    for directory in missing.into_iter().rev() {
        create_restricted_root(&directory)?;
        safe_absolute(&directory)?;
        verify_restricted_root(&directory)?;
        pins.extend(pin_path(&directory)?);
    }
    safe_absolute(path)?;
    pins.extend(pin_path(path)?);
    Ok(pins)
}
