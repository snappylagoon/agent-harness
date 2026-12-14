$ErrorActionPreference = 'Stop'
$started = [System.Diagnostics.Stopwatch]::StartNew()
$taskRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../.tmp/playwright-native-architecture-e6dcc44835d0'))
New-Item -ItemType Directory -Force -Path $taskRoot | Out-Null
Write-Output ('[{0:N1}s] read Windows edition/build only' -f $started.Elapsed.TotalSeconds)
$os = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$receipt = [ordered]@{
    editionId = $os.EditionID
    build = $os.CurrentBuildNumber
    revision = $os.UBR
    installationType = $os.InstallationType
}
Write-Output ('[{0:N1}s] read virtualization indicators; no hardware identifiers' -f $started.Elapsed.TotalSeconds)
try {
    $receipt.hypervisorPresent = (Get-CimInstance Win32_ComputerSystem -OperationTimeoutSec 5).HypervisorPresent
    $receipt.processorIndicators = @(Get-CimInstance Win32_Processor -OperationTimeoutSec 5 | ForEach-Object {
        [ordered]@{slat = $_.SecondLevelAddressTranslationExtensions; firmwareVirtualization = $_.VirtualizationFirmwareEnabled; vmMonitorMode = $_.VMMonitorModeExtensions}
    })
} catch { $receipt.virtualizationQuery = 'unavailable: ' + $_.Exception.GetType().Name }
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$receipt.elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$receipt.optionalFeatureState = 'not_queried_requires_elevation; no enable/install action attempted'
Write-Output ('[{0:N1}s] read exact system binary presence and service status' -f $started.Elapsed.TotalSeconds)
$receipt.binaries = [ordered]@{}
foreach ($binary in @('WindowsSandbox.exe', 'vmms.exe', 'vmcompute.exe')) {
    $receipt.binaries[$binary] = Test-Path -LiteralPath (Join-Path $env:SystemRoot ('System32/' + $binary))
}
$receipt.services = @()
foreach ($serviceName in @('vmms', 'vmcompute')) {
    $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
    if ($service) { $receipt.services += [ordered]@{name = $serviceName; status = $service.Status.ToString()} }
}
$receipt.instantiatedIsolation = $false
$receipt.startedBrowser = $false
$receipt.changedOsFeatures = $false
$receipt | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $taskRoot 'capability.json') -Encoding UTF8
Write-Output ('[{0:N1}s] receipt saved; feature state remains unknown, file/service presence is not runtime proof' -f $started.Elapsed.TotalSeconds)
