# Read-only native capability. Loading defines functions; fixtures call only the
# descriptor policy. No ACL setter, file creation, unlink or purge is provided.
function Initialize-LocalDaclVerifier {
  if ('LocalBlobDaclVerifier' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;
public static class LocalBlobDaclVerifier {
  const uint FullControl = 0x001f01ffu;
  const uint AncestorMutation = 0x000d0040u | 0x50000000u | 0x02000000u;
  const string SystemSid = "S-1-5-18";
  const string AdministratorsSid = "S-1-5-32-544";
  const string InstallerSid = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
  static bool Trusted(string sid, string user, bool privateObject) {
    return sid == user || sid == SystemSid || (!privateObject && (sid == AdministratorsSid || sid == InstallerSid));
  }
  // Deliberately narrower than effective AccessCheck: deny, callback, object,
  // conditional and unknown ACEs cannot be safely normalized by this policy.
  public static bool Descriptor(RawSecurityDescriptor sd, string user, bool privateObject, bool requireProtected) {
    if (sd == null || sd.Owner == null || !Trusted(sd.Owner.Value, user, privateObject) ||
        (privateObject && sd.Owner.Value != user) ||
        (sd.ControlFlags & ControlFlags.DiscretionaryAclPresent) == 0 || sd.DiscretionaryAcl == null ||
        sd.DiscretionaryAcl.Count == 0 || sd.DiscretionaryAcl.Count > 1024 ||
        (requireProtected && (sd.ControlFlags & ControlFlags.DiscretionaryAclProtected) == 0)) return false;
    bool userFull = false;
    foreach (GenericAce raw in sd.DiscretionaryAcl) {
      var ace = raw as CommonAce;
      if (ace == null || ace.IsCallback || ace.AceQualifier != AceQualifier.AccessAllowed ||
          ((int)ace.AceFlags & ~31) != 0) return false;
      uint mask = unchecked((uint)ace.AccessMask);
      bool active = (ace.AceFlags & AceFlags.InheritOnly) == 0;
      if (!Trusted(ace.SecurityIdentifier.Value, user, privateObject) &&
          (privateObject ? mask != 0 : active && (mask & AncestorMutation) != 0)) return false;
      if (active && ace.SecurityIdentifier.Value == user &&
          ((mask & FullControl) == FullControl || (mask & 0x10000000u) != 0)) userFull = true;
    }
    return !privateObject || userFull;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
  [DllImport("kernel32.dll")]
  static extern IntPtr LocalFree(IntPtr pointer);
  [DllImport("advapi32.dll")]
  static extern uint GetSecurityInfo(SafeFileHandle handle, uint type, uint information, out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
  [DllImport("advapi32.dll")]
  static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }
  static SafeFileHandle Open(string path, bool directory) {
    // READ_CONTROL only; OPEN_REPARSE_POINT + BACKUP_SEMANTICS for directories.
    // No delete sharing pins every name through the descriptor inspection.
    var handle = CreateFile(path, 0x00020000u, 3u, IntPtr.Zero, 3u, 0x00200000u | (directory ? 0x02000000u : 0u), IntPtr.Zero);
    Info info;
    if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info) ||
        (info.Attributes & 0x400u) != 0 || ((info.Attributes & 0x10u) != 0) != directory ||
        (info.IndexHigh == 0 && info.IndexLow == 0)) {
      handle.Dispose(); throw new IOException("local_acl_unverifiable");
    }
    return handle;
  }
  static RawSecurityDescriptor Security(SafeFileHandle handle) {
    IntPtr owner, group, dacl, sacl, descriptor;
    uint result = GetSecurityInfo(handle, 1u, 5u, out owner, out group, out dacl, out sacl, out descriptor);
    if (result != 0 || descriptor == IntPtr.Zero) throw new IOException("local_acl_unverifiable");
    try {
      uint length = GetSecurityDescriptorLength(descriptor);
      if (length == 0 || length > 65536) throw new IOException("local_acl_unverifiable");
      var bytes = new byte[(int)length];
      Marshal.Copy(descriptor, bytes, 0, bytes.Length);
      return new RawSecurityDescriptor(bytes, 0);
    } finally { LocalFree(descriptor); }
  }
  static string Canonical(string path) {
    string full = Path.GetFullPath(path);
    string drive = Path.GetPathRoot(full);
    if (drive == null || drive.Length != 3 || drive[1] != ':' || drive[2] != '\\') throw new IOException("local_acl_unverifiable");
    var info = new DriveInfo(drive);
    if (info.DriveType != DriveType.Fixed || info.DriveFormat != "NTFS") throw new IOException("local_acl_unverifiable");
    return full.TrimEnd('\\');
  }
  static void PinDirectories(string path, Dictionary<string, SafeFileHandle> handles) {
    var chain = new List<string>();
    for (var directory = new DirectoryInfo(path); directory != null; directory = directory.Parent) {
      if (chain.Count >= 512) throw new IOException("local_acl_unverifiable");
      chain.Add(directory.FullName);
    }
    chain.Reverse();
    foreach (string directory in chain) if (!handles.ContainsKey(directory)) handles.Add(directory, Open(directory, true));
  }
  static string Within(string root, string path) {
    string full = Canonical(path);
    if (full != root && !full.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) throw new IOException("local_acl_unverifiable");
    return full;
  }
  public static bool Verify(string rootPath, string[] directories, string[] files) {
    var handles = new Dictionary<string, SafeFileHandle>(StringComparer.OrdinalIgnoreCase);
    var fileHandles = new List<SafeFileHandle>();
    try {
      if (directories == null || files == null || directories.Length > 32 || files.Length > 8) return false;
      string root = Canonical(rootPath);
      // A drive root cannot be an adapter-owned private namespace.
      if (root.Length <= 3) return false;
      string user = WindowsIdentity.GetCurrent().User.Value;
      PinDirectories(root, handles);
      foreach (string path in directories) PinDirectories(Within(root, path), handles);
      foreach (string path in files) {
        string full = Within(root, path);
        PinDirectories(Path.GetDirectoryName(full), handles);
        fileHandles.Add(Open(full, false));
      }
      foreach (var handle in handles.Values) if (!Descriptor(Security(handle), user, false, false)) return false;
      if (!Descriptor(Security(handles[root]), user, true, true)) return false;
      foreach (string path in directories) if (!Descriptor(Security(handles[Within(root, path)]), user, true, false)) return false;
      foreach (var handle in fileHandles) if (!Descriptor(Security(handle), user, true, false)) return false;
      return true;
    } catch { return false; }
    finally {
      foreach (var handle in fileHandles) handle.Dispose();
      foreach (var handle in handles.Values) handle.Dispose();
    }
  }
}
'@
}

function Test-LocalWindowsNamespace {
  $ErrorActionPreference = 'Stop'
  try {
    # Console.In follows the Windows console code page. The caller sends UTF-8
    # bytes; forbid BOM encoding detection and replacement of malformed bytes.
    $utf8 = New-Object System.Text.UTF8Encoding($false, $true)
    $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8, $false)
    try { $request = $reader.ReadToEnd() | ConvertFrom-Json }
    finally { $reader.Dispose() }
    Initialize-LocalDaclVerifier
    $verified = [LocalBlobDaclVerifier]::Verify([string]$request.root, [string[]]$request.directories, [string[]]$request.files)
    if ($verified) { [Console]::WriteLine('local_acl_verified') }
    else { [Console]::WriteLine('local_acl_refused') }
  } catch { [Console]::WriteLine('local_acl_refused') }
}
