# Throwaway harness. usage: job.ps1 -Limit 0x2000 -Kill job|taskkill|none -Mode detached|attached
param([int]$Limit=0x2000,[string]$Kill="job",[string]$Mode="detached")
$ErrorActionPreference="Stop"
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class J {
 [StructLayout(LayoutKind.Sequential)] public struct BASIC { public long a,b; public uint flags; public UIntPtr min,max; public uint pc; public IntPtr aff; public uint pri,sched; }
 [StructLayout(LayoutKind.Sequential)] public struct IO { public ulong a,b,c,d,e,f; }
 [StructLayout(LayoutKind.Sequential)] public struct EXT { public BASIC basic; public IO io; public UIntPtr pm,jm,ppm,pjm; }
 [DllImport("kernel32.dll")] public static extern IntPtr CreateJobObject(IntPtr a, string n);
 [DllImport("kernel32.dll")] public static extern bool SetInformationJobObject(IntPtr j,int c,ref EXT i,int l);
 [DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr j,IntPtr p);
 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
 public static IntPtr Make(uint flags){ var j=CreateJobObject(IntPtr.Zero,null); var e=new EXT(); e.basic.flags=flags; if(!SetInformationJobObject(j,9,ref e,Marshal.SizeOf(typeof(EXT)))) throw new Exception("setinfo "+Marshal.GetLastWin32Error()); return j; }
}
"@
$here=(Get-Location).Path
$tmp=Join-Path $env:TEMP ("durable-spike-"+[guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory $tmp | Out-Null
$pidFile="$tmp\child.pid"; $hb="$tmp\hb.log"
$job=[J]::Make([uint32]$Limit)
$bun=$env:BUN_EXE
$p=Start-Process -FilePath $bun -ArgumentList @("$here\parent.ts",$pidFile,$hb,$Mode) -PassThru -WindowStyle Hidden
[void][J]::AssignProcessToJobObject($job,$p.Handle)
$cp=0; for($i=0;$i -lt 100 -and -not (Test-Path $pidFile);$i++){Start-Sleep -Milliseconds 100}
if(-not (Test-Path $pidFile)){ "no pid file"; Stop-Process -Id $p.Id -Force; exit 2 }
$cpRaw=(Get-Content $pidFile -Raw).Trim()
if($cpRaw -like "ERR*"){ "spawn error in parent: $cpRaw"; $cp=0 } else { $cp=[int]$cpRaw }
Start-Sleep -Seconds 2
$aliveBefore = $cp -ne 0 -and [bool](Get-Process -Id $cp -ErrorAction SilentlyContinue)
switch($Kill){
 "job" { [void][J]::CloseHandle($job) }
 "taskkill" { & taskkill /T /F /PID $p.Id | Out-Null }
 "none" { }
}
Start-Sleep -Seconds 3
$parentAlive=[bool](Get-Process -Id $p.Id -ErrorAction SilentlyContinue)
$childAlive = $cp -ne 0 -and [bool](Get-Process -Id $cp -ErrorAction SilentlyContinue)
$lines=if(Test-Path $hb){(Get-Content $hb).Count}else{0}
$age=if($lines){ [int]((([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())-[long](Get-Content $hb -Tail 1))) }else{-1}
"RESULT limit=0x{0:X} kill={1} mode={2} childBefore={3} parentAliveAfter={4} childAliveAfter={5} lastHeartbeatAgeMs={6}" -f $Limit,$Kill,$Mode,$aliveBefore,$parentAlive,$childAlive,$age
# cleanup only our pids
if($childAlive){ Stop-Process -Id $cp -Force -ErrorAction SilentlyContinue }
if($parentAlive){ Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
[void][J]::CloseHandle($job)
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
