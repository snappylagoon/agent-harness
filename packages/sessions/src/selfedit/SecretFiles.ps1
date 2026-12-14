param([string]$Action, [string]$Source, [string]$Destination)
$ErrorActionPreference = 'Stop'
try {
  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
  $system = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
  function Assert-Private([string]$Path) {
    $acl = Get-Acl -LiteralPath $Path
    if (!$acl.AreAccessRulesProtected -and (Test-Path -LiteralPath $Path -PathType Container)) { throw 'inherited directory' }
    $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    $userAllowed = $false
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -ne 'Allow' -or ($rule.IdentityReference -ne $sid -and $rule.IdentityReference -ne $system)) { throw 'unexpected ACL' }
      if ($rule.IdentityReference -eq $sid -and ($rule.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::FullControl) -eq [System.Security.AccessControl.FileSystemRights]::FullControl) { $userAllowed = $true }
    }
    if (!$userAllowed) { throw 'missing owner rights' }
  }
  if ($Action -eq 'restrict') {
    # Bootstrap the existing private destination DACL before CodeDom can write its first compiler temporary.
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($identity in @($sid, $system)) {
      $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
    }
    [IO.Directory]::SetAccessControl($Source, $acl)
    Assert-Private $Source
  } else { Assert-Private ([IO.Path]::GetDirectoryName($Destination)) }
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class SelfEditFiles {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle h, out Info i);
  [StructLayout(LayoutKind.Sequential)]
  struct Info { public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write; public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
  public static SafeFileHandle Open(string path, bool directory) {
    // OPEN_REPARSE_POINT, no delete sharing: inspect the object itself and pin its name.
    var h = CreateFile(path, directory ? 0u : 0x80000000u, directory ? 3u : 1u, IntPtr.Zero, 3, 0x00200000u | (directory ? 0x02000000u : 0u), IntPtr.Zero);
    Info info;
    if(h.IsInvalid || !GetFileInformationByHandle(h, out info) || (info.Attributes & 0x400u) != 0 || (!directory && (info.Attributes & 0x10u) != 0)) { h.Dispose(); throw new IOException("unsafe file"); }
    return h;
  }
  public static List<SafeFileHandle> Pin(string path) {
    var handles = new List<SafeFileHandle>();
    try { for(var d = new DirectoryInfo(path); d != null; d = d.Parent) handles.Add(Open(d.FullName, true)); return handles; }
    catch { foreach(var h in handles) h.Dispose(); throw; }
  }
  public static void Equal(Stream a, Stream b) {
    a.Position=0; b.Position=0;
    var x=new byte[65536]; var y=new byte[65536];
    for(;;) { int n=a.Read(x,0,x.Length), m=b.Read(y,0,y.Length); if(n!=m) throw new IOException("different files"); for(int i=0;i<n;i++) if(x[i]!=y[i]) throw new IOException("different files"); if(n==0) return; }
  }
}
'@
  $pins = [SelfEditFiles]::Pin($(if ($Action -eq 'restrict') { $Source } else { [IO.Path]::GetDirectoryName($Source) }))
  try {
    if ($Action -eq 'restrict') {
      Assert-Private $Source
    } elseif ($Action -eq 'copy' -or $Action -eq 'verify') {
      $destPins = [SelfEditFiles]::Pin([IO.Path]::GetDirectoryName($Destination))
      $inputStream = $null; $outputStream = $null; $created = $false
      $partial = $Destination + '.partial'
      try {
        Assert-Private ([IO.Path]::GetDirectoryName($Destination))
        $inputStream = New-Object IO.FileStream([SelfEditFiles]::Open($Source, $false), [IO.FileAccess]::Read)
        if ($Action -eq 'copy') {
          if (Test-Path -LiteralPath $Destination) { throw 'destination exists' }
          $outputStream = New-Object IO.FileStream($partial, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
          $created = $true
          Assert-Private $partial
          $inputStream.CopyTo($outputStream)
          $outputStream.Flush($true)
          [SelfEditFiles]::Equal($inputStream, $outputStream)
          $outputStream.Dispose(); $outputStream = $null
          [IO.File]::Move($partial, $Destination)
        } else {
          Assert-Private $Destination
          $outputStream = New-Object IO.FileStream([SelfEditFiles]::Open($Destination, $false), [IO.FileAccess]::Read)
          [SelfEditFiles]::Equal($inputStream, $outputStream)
        }
      } finally {
        if ($null -ne $inputStream) { $inputStream.Dispose() }
        if ($null -ne $outputStream) { $outputStream.Dispose() }
        if ($created -and [IO.File]::Exists($partial)) { [IO.File]::Delete($partial) }
        foreach ($h in $destPins) { $h.Dispose() }
      }
    } else { throw 'unknown action' }
  } finally { foreach ($h in $pins) { $h.Dispose() } }
} catch { [Console]::Error.WriteLine('trusted secret operation refused'); exit 1 }
