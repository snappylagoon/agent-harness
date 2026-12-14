# Read-only deployment feasibility receipt; never enables features or starts services.
$ErrorActionPreference = 'Stop'
Write-Output '[0s] Query Windows edition, hardware and optional-feature metadata'
$taskClock = [Diagnostics.Stopwatch]::StartNew()
$taskOs = Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 10
$taskMachine = Get-CimInstance Win32_ComputerSystem -OperationTimeoutSec 10
$taskCpu = Get-CimInstance Win32_Processor -OperationTimeoutSec 10 | Select-Object -First 1
$taskFeatureError = $null
try {
    $taskFeatures = @(Get-CimInstance Win32_OptionalFeature -OperationTimeoutSec 10 -Filter "Name='Containers-DisposableClientVM' OR Name='HypervisorPlatform' OR Name='VirtualMachinePlatform' OR Name='Microsoft-Hyper-V-All' OR Name='Microsoft-Windows-Subsystem-Linux'" | Select-Object Name,InstallState)
} catch { $taskFeatures = @(); $taskFeatureError = $_.Exception.GetType().Name }
Write-Output ('[' + [Math]::Round($taskClock.Elapsed.TotalSeconds,1) + 's] Query known executable and service presence only')
$taskCommands = @('WindowsSandbox.exe','wsb.exe','qemu-system-x86_64.exe','VBoxManage.exe','vmrun.exe','hcsdiag.exe') | ForEach-Object {
    @{ name=$_; available=[bool](Get-Command $_ -ErrorAction SilentlyContinue) }
}
$taskBinaries = @('WindowsSandbox.exe','WinHvPlatform.dll','vmcompute.exe','hcsdiag.exe') | ForEach-Object {
    @{ name=$_; present=Test-Path -LiteralPath (Join-Path $env:SystemRoot ('System32/'+$_)) }
}
$taskServices = @('vmcompute','hns','vmms') | ForEach-Object {
    $taskSvc = Get-Service -Name $_ -ErrorAction SilentlyContinue
    @{ name=$_; present=[bool]$taskSvc; status=if($taskSvc){$taskSvc.Status.ToString()}else{'absent'} }
}
[ordered]@{
    checkedAt = [DateTime]::UtcNow.ToString('o')
    os = @{caption=$taskOs.Caption;version=$taskOs.Version;build=$taskOs.BuildNumber;architecture=$taskOs.OSArchitecture}
    physicalMemoryGiB = [Math]::Round($taskMachine.TotalPhysicalMemory/1GB,1)
    logicalProcessors = $taskMachine.NumberOfLogicalProcessors
    hypervisorPresent = $taskMachine.HypervisorPresent
    cpu = @{vmMonitorExtensions=$taskCpu.VMMonitorModeExtensions;secondLevelTranslation=$taskCpu.SecondLevelAddressTranslationExtensions;virtualizationFirmwareEnabled=$taskCpu.VirtualizationFirmwareEnabled}
    features = $taskFeatures
    featureQueryError = $taskFeatureError
    commands = @($taskCommands)
    binaries = @($taskBinaries)
    services = @($taskServices)
} | ConvertTo-Json -Depth 7
Write-Output ('[' + [Math]::Round($taskClock.Elapsed.TotalSeconds,1) + 's] Read-only inspection finished; no runtime launched')
