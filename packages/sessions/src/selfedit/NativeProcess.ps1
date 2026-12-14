$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public sealed class SelfEditProcessReceipt {
  public uint ProcessId; public string CreationTime; public uint ExitCode; public uint ActiveProcesses; public bool TimedOut; public long DurationMs;
}
public static class SelfEditProcessOwner {
  [StructLayout(LayoutKind.Sequential)] struct Limits { public long ProcessTime, JobTime; public uint Flags; public UIntPtr Min, Max; public uint Active; public UIntPtr Affinity; public uint Priority, Scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A,B,C,D,E,F; }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Limits Basic; public Io Io; public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory; }
  [StructLayout(LayoutKind.Sequential)] struct Accounting { public long User,Kernel,PeriodUser,PeriodKernel; public uint Faults,Total,Active,Terminated; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup { public int Size; public string Reserved,Desktop,Title; public uint X,Y,XSize,YSize,XChars,YChars,Fill,Flags; public short Show,ReservedSize; public IntPtr ReservedBytes,Input,Output,Error; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr Process,Thread; public uint ProcessId,ThreadId; }
  [StructLayout(LayoutKind.Sequential)] struct Security { public int Size; public IntPtr Descriptor; public int Inherit; }
  [StructLayout(LayoutKind.Sequential)] struct FileTime { public uint Low,High; }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeWaitHandle CreateJobObject(IntPtr sa,string name);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeWaitHandle OpenJobObject(uint access,bool inherit,string name);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(SafeWaitHandle job,int kind,ref Extended info,int length);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(SafeWaitHandle job,int kind,out Accounting info,int length,IntPtr needed);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(SafeWaitHandle job,IntPtr process);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(SafeWaitHandle job,uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr psa,IntPtr tsa,bool inherit,uint flags,IntPtr environment,string cwd,ref Startup si,out ProcessInfo pi);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr process,out FileTime creation,out FileTime exit,out FileTime kernel,out FileTime user);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static string ObserveOwner(uint pid,string birth) {
    IntPtr owner=OpenProcess(0x00101000,false,pid);
    if(owner==IntPtr.Zero) return Marshal.GetLastWin32Error()==87 ? "exited" : "unknown";
    try {
      FileTime creation,exit,kernel,user;
      if(!GetProcessTimes(owner,out creation,out exit,out kernel,out user)) return "unknown";
      if((((ulong)creation.High<<32)|creation.Low).ToString()!=birth) return "exited";
      uint state=WaitForSingleObject(owner,0);
      return state==0 ? "exited" : state==258 ? "live" : "unknown";
    } finally { CloseHandle(owner); }
  }
  public static long ObserveJob(string name) {
    using(var job=OpenJobObject(4,false,name)) {
      if(job.IsInvalid) return Marshal.GetLastWin32Error()==2 ? -1 : -2;
      Accounting info;
      return QueryInformationJobObject(job,1,out info,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero) ? (long)info.Active : -2;
    }
  }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string path,uint access,uint share,ref Security security,uint creation,uint flags,IntPtr template);
  static string Quote(string value) {
    var result=new StringBuilder("\""); int slashes=0;
    foreach(char c in value) { if(c=='\\') { slashes++; continue; } if(c=='\"') result.Append('\\',slashes*2+1).Append(c); else result.Append('\\',slashes).Append(c); slashes=0; }
    return result.Append('\\',slashes*2).Append('"').ToString();
  }
  public static SelfEditProcessReceipt Run(string executable,string[] arguments,string cwd,string[] names,int timeout,string jobName,uint ownerPid,string ownerBirth) {
    IntPtr owner=OpenProcess(0x00101000,false,ownerPid);
    if(owner==IntPtr.Zero) throw new IOException("owner unavailable");
    FileTime ownerCreation,ownerExit,ownerKernel,ownerUser;
    if(!GetProcessTimes(owner,out ownerCreation,out ownerExit,out ownerKernel,out ownerUser) || (((ulong)ownerCreation.High<<32)|ownerCreation.Low).ToString()!=ownerBirth || WaitForSingleObject(owner,0)!=258) { CloseHandle(owner); throw new IOException("owner identity changed"); }
    var job=CreateJobObject(IntPtr.Zero,jobName); IntPtr block=IntPtr.Zero, input=IntPtr.Zero; ProcessInfo pi=new ProcessInfo();
    if(job.IsInvalid) { job.Dispose(); CloseHandle(owner); throw new IOException("job unavailable"); }
    if(Marshal.GetLastWin32Error()==183) { job.Dispose(); CloseHandle(owner); throw new IOException("job already owned"); }
    int completed=0; Thread ownerDeath=null;
    try {
      var limits=new Extended(); limits.Basic.Flags=0x2000; // KILL_ON_JOB_CLOSE, no breakaway permission.
      if(!SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(typeof(Extended)))) throw new IOException("job limits unavailable");
      Array.Sort(names,StringComparer.OrdinalIgnoreCase); var env=new StringBuilder();
      foreach(string name in names) { string value=Environment.GetEnvironmentVariable(name); if(value!=null) env.Append(name).Append('=').Append(value).Append('\0'); }
      env.Append('\0'); block=Marshal.StringToHGlobalUni(env.ToString());
      var security=new Security(); security.Size=Marshal.SizeOf(typeof(Security)); security.Inherit=1;
      input=CreateFile("NUL",0x80000000,3,ref security,3,0,IntPtr.Zero);
      if(input==new IntPtr(-1)) throw new IOException("stdin unavailable");
      var si=new Startup(); si.Size=Marshal.SizeOf(typeof(Startup)); si.Flags=0x100; si.Input=input; si.Output=GetStdHandle(-11); si.Error=GetStdHandle(-12);
      var command=new StringBuilder(Quote(executable)); foreach(string arg in arguments) command.Append(' ').Append(Quote(arg));
      // Suspended creation is essential: descendants cannot escape before the job owns the first instruction.
      if(!CreateProcess(executable,command,IntPtr.Zero,IntPtr.Zero,true,0x08000404,block,cwd,ref si,out pi)) throw new IOException("process unavailable");
      if(!AssignProcessToJobObject(job,pi.Process)) { throw new IOException("job assignment unavailable"); }
      FileTime creation,exit,kernel,user;
      if(!GetProcessTimes(pi.Process,out creation,out exit,out kernel,out user)) throw new IOException("birth identity unavailable");
      var ownedJob=job;
      var cancel=new Thread(()=> { try { Console.ReadLine(); TerminateJobObject(ownedJob,1223); } catch {} }); cancel.IsBackground=true; cancel.Start();
      ownerDeath=new Thread(()=> { try { while(Thread.VolatileRead(ref completed)==0) { uint state=WaitForSingleObject(owner,50); if(state!=258) { TerminateJobObject(ownedJob,1223); return; } } } catch {} }); ownerDeath.IsBackground=true; ownerDeath.Start();
      var duration=System.Diagnostics.Stopwatch.StartNew();
      if(WaitForSingleObject(owner,0)==0) TerminateJobObject(job,1223);
      else if(ResumeThread(pi.Thread)==0xffffffff) throw new IOException("resume unavailable");
      uint wait=WaitForSingleObject(pi.Process,(uint)timeout);
      bool timedOut=wait==258;
      if(wait!=0 && !timedOut) throw new IOException("process wait unavailable");
      if(timedOut) { TerminateJobObject(job,1460); if(WaitForSingleObject(pi.Process,5000)!=0) throw new IOException("root exit unconfirmed"); }
      uint code; if(!GetExitCodeProcess(pi.Process,out code)) throw new IOException("exit unavailable");
      duration.Stop();
      // Command scopes own descendants too: do not leave background grandchildren when their root ends.
      if(!TerminateJobObject(job,code)) throw new IOException("job stop unavailable");
      var deadline=DateTime.UtcNow.AddSeconds(5); Accounting accounting;
      for(;;) {
        if(!QueryInformationJobObject(job,1,out accounting,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero)) throw new IOException("job observation unavailable");
        if(accounting.Active==0) break;
        if(DateTime.UtcNow>=deadline) throw new IOException("descendant exit unconfirmed");
        Thread.Sleep(10);
      }
      return new SelfEditProcessReceipt { ProcessId=pi.ProcessId, CreationTime=(((ulong)creation.High<<32)|creation.Low).ToString(), ExitCode=code, ActiveProcesses=accounting.Active, TimedOut=timedOut, DurationMs=duration.ElapsedMilliseconds };
    } finally {
      Interlocked.Exchange(ref completed,1); if(ownerDeath!=null) ownerDeath.Join(200);
      TerminateJobObject(job,125);
      if(pi.Process!=IntPtr.Zero) { TerminateProcess(pi.Process,125); WaitForSingleObject(pi.Process,5000); }
      if(pi.Thread!=IntPtr.Zero) CloseHandle(pi.Thread); if(pi.Process!=IntPtr.Zero) CloseHandle(pi.Process);
      if(input!=IntPtr.Zero && input!=new IntPtr(-1)) CloseHandle(input); job.Dispose(); CloseHandle(owner); if(block!=IntPtr.Zero) Marshal.FreeHGlobal(block);
    }
  }
}
'@
  $spec = [Console]::ReadLine() | ConvertFrom-Json
  if ($spec.mode -eq 'query') {
    @{ owner=[SelfEditProcessOwner]::ObserveOwner($spec.ownerProcessId,$spec.ownerCreationTime); activeProcesses=[SelfEditProcessOwner]::ObserveJob($spec.jobName) } | ConvertTo-Json -Compress | Write-Output
    exit 0
  }
  # Compiler TEMP/TMP belong only to this helper. Restore exactly the declared child values after Add-Type.
  foreach ($name in [string[]]$spec.environmentNames) { [Environment]::SetEnvironmentVariable($name, [string]$spec.environmentValues.$name) }
  $receipt = [SelfEditProcessOwner]::Run($spec.executable, [string[]]$spec.arguments, $spec.cwd, [string[]]$spec.environmentNames, $spec.timeoutMs, $spec.jobName, $spec.ownerProcessId, $spec.ownerCreationTime)
  $json = @{ operationId=$spec.operationId; jobName=$spec.jobName; jobId=$spec.jobId; attempt=$spec.attempt; sessionId=$spec.sessionId; processId=$receipt.ProcessId; creationTime=$receipt.CreationTime; exitCode=$receipt.ExitCode; activeProcesses=$receipt.ActiveProcesses; timedOut=$receipt.TimedOut; durationMs=$receipt.DurationMs } | ConvertTo-Json -Compress
  $stream = New-Object IO.FileStream($spec.receiptPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $bytes=[Text.Encoding]::UTF8.GetBytes($json); $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
  exit 0
} catch { [Console]::Error.WriteLine('trusted process owner failed'); exit 125 }
