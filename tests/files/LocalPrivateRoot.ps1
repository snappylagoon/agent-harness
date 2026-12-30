# Fixture-only CreateNew: an existing directory is never opened for ACL writing.
$ErrorActionPreference = 'Stop'
try {
  $utf8 = New-Object System.Text.UTF8Encoding($false, $true)
  $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8, $false)
  try { $request = $reader.ReadToEnd() | ConvertFrom-Json }
  finally { $reader.Dispose() }
  $parent = [IO.Path]::GetFullPath([string]$request.parent)
  $path = [IO.Path]::GetFullPath([string]$request.path)
  if (![string]::Equals([IO.Path]::GetDirectoryName($path), $parent, [StringComparison]::OrdinalIgnoreCase)) { throw 'not a direct fixture child' }
  if (([IO.File]::GetAttributes($parent) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'linked fixture parent' }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $descriptor = New-Object Security.AccessControl.RawSecurityDescriptor("O:${sid}D:P(A;OICI;FA;;;${sid})(A;OICI;FA;;;SY)")
  $bytes = New-Object byte[] $descriptor.BinaryLength
  $descriptor.GetBinaryForm($bytes, 0)
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
public static class LocalFixtureDirectory {
  [StructLayout(LayoutKind.Sequential)]
  struct Attributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool CreateDirectory(string path, ref Attributes attributes);
  public static void CreateNew(string path, byte[] descriptor) {
    var pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
    try {
      var attributes = new Attributes { Length = Marshal.SizeOf(typeof(Attributes)), Descriptor = pinned.AddrOfPinnedObject(), Inherit = false };
      // ERROR_ALREADY_EXISTS is a refusal; never fall back to Set-Acl or a setter.
      if (!CreateDirectory(path, ref attributes)) throw new IOException("fixture_create_new_refused");
    } finally { pinned.Free(); }
  }
}
'@
  [LocalFixtureDirectory]::CreateNew($path, $bytes)
  [Console]::WriteLine('local_fixture_created')
} catch { [Console]::Error.WriteLine('local_private_fixture_creation_refused'); exit 1 }
