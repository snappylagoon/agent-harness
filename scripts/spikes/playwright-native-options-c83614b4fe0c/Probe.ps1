param([Parameter(Mandatory=$true)][string]$OutsideFile, [Parameter(Mandatory=$true)][int]$Port)
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'TokenControls.cs')
foreach ($mode in @('privileges_only', 'low_integrity', 'write_restricted_low')) {
    Write-Output ([NativeOptionsTokenControls]::Run($mode, $OutsideFile, $Port))
}
