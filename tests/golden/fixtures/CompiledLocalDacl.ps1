# Test-only suffix for the unmodified embedded LocalWindowsDacl.ps1 asset.
# Descriptors are memory-only; no filesystem verifier or ACL setter is called.
$ErrorActionPreference = 'Stop'
$phase = 'asset'
try {
  Initialize-LocalDaclVerifier
  $phase = 'descriptor'
  $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $prefix = [string]::Concat('O:', $user)
  $allow = [string]::Concat('(A;;FA;;;', $user, ')')
  $cases = @(
    @{ Sddl = [string]::Concat($prefix, 'D:P', $allow); Expected = $true },
    @{ Sddl = [string]::Concat($prefix, 'D:P', $allow, '(A;;FA;;;WD)'); Expected = $false },
    @{ Sddl = [string]::Concat($prefix, 'D:', $allow); Expected = $false }
  )
  foreach ($case in $cases) {
    $descriptor = New-Object System.Security.AccessControl.RawSecurityDescriptor([string]$case.Sddl)
    $actual = [LocalBlobDaclVerifier]::Descriptor($descriptor, $user, $true, $true)
    if ($actual -ne $case.Expected) { throw 'descriptor mismatch' }
  }
  $phase = 'unicode'
  $utf8 = New-Object System.Text.UTF8Encoding($false, $true)
  $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8, $false)
  try { $request = $reader.ReadToEnd() | ConvertFrom-Json }
  finally { $reader.Dispose() }
  # A synthetic path-shaped value, never opened. ASCII source avoids script encoding dependencies.
  $expected = [string]::Concat('probe/', [char]0x00e9, '-', [char]0x4e2d, '-', [char]::ConvertFromUtf32(0x1f642), '/[quote"].json')
  if ($request.unicode -cne $expected -or [string]$request.nonce -cnotmatch '^[a-f0-9]{32}$') { throw 'stdin mismatch' }
  [Console]::WriteLine([string]::Concat('local_dacl_probe_verified ', $request.nonce, ' cases=3 unicode=1'))
  exit 0
} catch {
  [Console]::Error.WriteLine([string]::Concat('local_dacl_probe_failed phase=', $phase))
  exit 1
}
