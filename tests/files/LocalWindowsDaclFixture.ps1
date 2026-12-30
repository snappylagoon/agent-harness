# Synthetic security descriptors only. No live filesystem ACL read/write or purge.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../packages/sessions/src/files/LocalWindowsDacl.ps1')
Initialize-LocalDaclVerifier
$user = 'S-1-5-21-1-2-3-1001'
$full = "(A;OICI;FA;;;${user})(A;OICI;FA;;;SY)"
$cases = @(
  @{ Name = 'private protected root'; Sddl = "O:${user}D:P${full}"; Private = $true; Protected = $true; Expected = $true },
  @{ Name = 'inherited private file'; Sddl = "O:${user}D:(A;ID;FA;;;${user})(A;ID;FA;;;SY)"; Private = $true; Protected = $false; Expected = $true },
  @{ Name = 'root requires protection'; Sddl = "O:${user}D:${full}"; Private = $true; Protected = $true; Expected = $false },
  @{ Name = 'private owner must be user'; Sddl = "O:SYD:P${full}"; Private = $true; Protected = $true; Expected = $false },
  @{ Name = 'broad private read'; Sddl = "O:${user}D:P${full}(A;;FR;;;WD)"; Private = $true; Protected = $true; Expected = $false },
  @{ Name = 'broad inherited-only grant'; Sddl = "O:${user}D:P${full}(A;OICIIO;FA;;;WD)"; Private = $true; Protected = $true; Expected = $false },
  @{ Name = 'inherit-only user cannot attest active full control'; Sddl = "O:${user}D:P(A;OICIIO;FA;;;${user})(A;;FA;;;SY)"; Private = $true; Protected = $true; Expected = $false },
  @{ Name = 'empty DACL'; Sddl = "O:${user}D:P"; Private = $true; Protected = $true; Expected = $false },
  @{ Name = 'deny ACE is unverifiable'; Sddl = "O:${user}D:P(D;;FW;;;WD)${full}"; Private = $true; Protected = $true; Expected = $false },
  @{ Name = 'ancestor public read'; Sddl = 'O:SYD:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;WD)'; Private = $false; Protected = $false; Expected = $true },
  @{ Name = 'untrusted ancestor owner'; Sddl = 'O:WDD:(A;;FA;;;SY)'; Private = $false; Protected = $false; Expected = $false }
)
foreach ($mask in @('0x40', '0x10000', '0x40000', '0x80000', 'GA', 'GW', '0x02000000')) {
  $cases += @{ Name = 'ancestor mutation ' + $mask; Sddl = "O:SYD:(A;;FA;;;SY)(A;;${mask};;;WD)"; Private = $false; Protected = $false; Expected = $false }
}
$count = 0
foreach ($case in $cases) {
  try {
    $descriptor = New-Object System.Security.AccessControl.RawSecurityDescriptor($case.Sddl)
    $actual = [LocalBlobDaclVerifier]::Descriptor($descriptor, $user, $case.Private, $case.Protected)
    if ($actual -ne $case.Expected) { throw 'policy mismatch' }
    [Console]::WriteLine('PASS: ' + $case.Name)
    $count++
  } catch { [Console]::Error.WriteLine('FAIL: ' + $case.Name + ' (synthetic descriptor policy)'); exit 1 }
}
# Explicit null/missing DACL and callback ACE fixtures avoid SDDL parser extensions.
$owner = New-Object System.Security.Principal.SecurityIdentifier($user)
foreach ($flags in @([System.Security.AccessControl.ControlFlags]::SelfRelative, ([System.Security.AccessControl.ControlFlags]::SelfRelative -bor [System.Security.AccessControl.ControlFlags]::DiscretionaryAclPresent))) {
  $descriptor = New-Object System.Security.AccessControl.RawSecurityDescriptor($flags, $owner, $null, $null, $null)
  if ([LocalBlobDaclVerifier]::Descriptor($descriptor, $user, $true, $false)) { throw 'null/missing DACL accepted' }
  $count++
}
$descriptor = New-Object System.Security.AccessControl.RawSecurityDescriptor("O:${user}D:P${full}")
$callback = New-Object System.Security.AccessControl.CommonAce([System.Security.AccessControl.AceFlags]::None, [System.Security.AccessControl.AceQualifier]::AccessAllowed, 2032127, $owner, $true, ([byte[]]@()))
$descriptor.DiscretionaryAcl.InsertAce(0, $callback)
if ([LocalBlobDaclVerifier]::Descriptor($descriptor, $user, $true, $true)) { throw 'callback ACE accepted' }
$count++
[Console]::WriteLine('PASS: ' + $count + ' synthetic DACL cases; no live ACL operations')
