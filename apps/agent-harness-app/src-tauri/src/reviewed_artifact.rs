//! Installer/fixture supplied exact artifacts. A pathname or an unsigned pointer cannot authorize execution.
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io::{self, Read},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::Instant,
};
type Handle = *mut c_void;
#[link(name = "bcrypt")]
unsafe extern "system" {
    fn BCryptOpenAlgorithmProvider(
        algorithm: *mut Handle,
        name: *const u16,
        implementation: *const u16,
        flags: u32,
    ) -> i32;
    fn BCryptCreateHash(
        algorithm: Handle,
        hash: *mut Handle,
        object: *mut u8,
        object_size: u32,
        secret: *const u8,
        secret_size: u32,
        flags: u32,
    ) -> i32;
    fn BCryptHashData(hash: Handle, input: *const u8, size: u32, flags: u32) -> i32;
    fn BCryptFinishHash(hash: Handle, output: *mut u8, size: u32, flags: u32) -> i32;
    fn BCryptDestroyHash(hash: Handle) -> i32;
    fn BCryptCloseAlgorithmProvider(algorithm: Handle, flags: u32) -> i32;
    fn BCryptGenRandom(algorithm: Handle, output: *mut u8, size: u32, flags: u32) -> i32;
}
fn refused() -> io::Error {
    io::Error::other("reviewed_artifact_unavailable")
}
struct Algorithm(Handle);
impl Drop for Algorithm {
    fn drop(&mut self) {
        unsafe {
            BCryptCloseAlgorithmProvider(self.0, 0);
        }
    }
}
struct Hash(Handle);
impl Drop for Hash {
    fn drop(&mut self) {
        unsafe {
            BCryptDestroyHash(self.0);
        }
    }
}
pub fn digest(reader: &mut impl Read, deadline: Instant) -> io::Result<String> {
    let name: Vec<_> = "SHA256".encode_utf16().chain(Some(0)).collect();
    let mut algorithm = std::ptr::null_mut();
    if unsafe { BCryptOpenAlgorithmProvider(&mut algorithm, name.as_ptr(), std::ptr::null(), 0) }
        < 0
    {
        return Err(refused());
    }
    let algorithm = Algorithm(algorithm);
    let mut hash = std::ptr::null_mut();
    if unsafe {
        BCryptCreateHash(
            algorithm.0,
            &mut hash,
            std::ptr::null_mut(),
            0,
            std::ptr::null(),
            0,
            0,
        )
    } < 0
    {
        return Err(refused());
    }
    let hash = Hash(hash);
    let mut bytes = [0u8; 65536];
    loop {
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "reviewed_artifact_deadline",
            ));
        }
        let count = reader.read(&mut bytes)?;
        if count == 0 {
            break;
        }
        if unsafe { BCryptHashData(hash.0, bytes.as_ptr(), count as u32, 0) } < 0 {
            return Err(refused());
        }
    }
    let mut output = [0u8; 32];
    if unsafe { BCryptFinishHash(hash.0, output.as_mut_ptr(), 32, 0) } < 0 {
        return Err(refused());
    }
    Ok(output.iter().map(|b| format!("{b:02x}")).collect())
}
pub fn random_reference() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    if unsafe { BCryptGenRandom(std::ptr::null_mut(), bytes.as_mut_ptr(), 32, 2) } < 0 {
        return Err(refused());
    }
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
#[derive(Clone)]
pub struct ReviewedArtifact {
    pub path: PathBuf,
    pub digest: String,
}
pub struct PinnedArtifact {
    pub path: PathBuf,
    _files: Vec<File>,
}
impl PinnedArtifact {
    /// Read the actual immutable leaf handle, rather than reopening a supplied path.
    /// Used for the task-only reference configuration and complete closure manifest.
    pub fn private_bytes(&mut self, maximum:usize)->io::Result<Vec<u8>>{
        super::windows_owner::verify_private_file(self._files.first().ok_or_else(refused)?)?;
        self.verified_bytes(maximum)
    }
    /// Bounded public artifact metadata from the already digest-verified immutable leaf.
    /// Unlike task credential configuration, compiled installation manifests contain no secret.
    pub(crate) fn verified_bytes(&mut self,maximum:usize)->io::Result<Vec<u8>>{
        use std::io::{Seek,SeekFrom};
        let file=self._files.first_mut().ok_or_else(refused)?;
        if maximum>65536||!file.metadata()?.is_file()||file.metadata()?.len()>maximum as u64{return Err(refused())}
        file.seek(SeekFrom::Start(0))?;let mut bytes=Vec::new();file.take(maximum as u64+1).read_to_end(&mut bytes)?;
        if bytes.len()>maximum{return Err(refused())}Ok(bytes)
    }
}
impl ReviewedArtifact {
    pub fn pin(&self, deadline: Instant) -> io::Result<PinnedArtifact> {
        if !self.path.is_absolute()
            || self.digest.len() != 64
            || !self
                .digest
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(refused());
        }
        let mut pins = pin_path(&self.path)?;
        let file = pins.first_mut().ok_or_else(refused)?;
        if !file.metadata()?.is_file() || digest(file, deadline)? != self.digest {
            return Err(refused());
        }
        Ok(PinnedArtifact {
            path: self.path.clone(),
            _files: pins,
        })
    }
}
pub fn safe_absolute(path: &Path) -> io::Result<()> {
    use std::path::{Component, Prefix};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    let drive = match path.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => drive,
            _ => return Err(refused()),
        },
        _ => return Err(refused()),
    };
    let root: Vec<_> = format!("{}:\\", drive as char)
        .encode_utf16()
        .chain(Some(0))
        .collect();
    if !path.is_absolute() || unsafe { GetDriveTypeW(root.as_ptr()) } != 3 {
        return Err(refused());
    }
    for path in path.ancestors() {
        if std::fs::symlink_metadata(path)?.file_attributes() & 0x400 != 0 {
            return Err(refused());
        }
    }
    Ok(())
}
/// Prevent path replacement as well as file modification while the owner retains the pins.
pub fn pin_path(path: &Path) -> io::Result<Vec<File>> {
    safe_absolute(path)?;
    let mut pins = Vec::new();
    for ancestor in path.ancestors() {
        let directory=std::fs::metadata(ancestor)?.is_dir();
        let file = OpenOptions::new()
            .read(true)
            // Directory writes include safe child publication. Denying DELETE still pins its name.
            // Immutable regular files continue to deny both write and delete sharing.
            .share_mode(if directory {3}else{1})
            .custom_flags(0x02200000)
            .open(ancestor)?;
        if file.metadata()?.file_attributes() & 0x400 != 0 || file.metadata()?.is_dir()!=directory {
            return Err(refused());
        }
        pins.push(file);
    }
    Ok(pins)
}
