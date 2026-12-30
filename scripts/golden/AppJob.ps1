param([Parameter(Mandatory=$true)][string]$Config)
$ErrorActionPreference = 'Stop'
# The supervisor owns this handle until every descendant exits. No PID-based kill.
$spec = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
[System.IO.File]::WriteAllText([string]$spec.status, 'loading job helper')
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
public static class GoldenAppJob {
 [StructLayout(LayoutKind.Sequential)] struct BasicLimit { public long User,Kernel; public uint Flags; public UIntPtr Min,Max; public uint Active; public UIntPtr Affinity; public uint Priority,Scheduling; }
 [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A,B,C,D,E,F; }
 [StructLayout(LayoutKind.Sequential)] struct Limits { public BasicLimit Basic; public Io Io; public UIntPtr ProcessMemory,JobMemory,PeakProcess,PeakJob; }
 [StructLayout(LayoutKind.Sequential)] struct Accounting { public long User,Kernel,PeriodUser,PeriodKernel; public uint Faults,Total,Active,Terminated; }
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup { public uint Size; public string Reserved,Desktop,Title; public uint X,Y,Width,Height,CharsX,CharsY,Fill,Flags; public ushort Show,ReservedSize; public IntPtr ReservedPtr,Input,Output,Error; }
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct StartupEx { public Startup Startup; public IntPtr Attributes; }
 [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr Process,Thread; public uint Pid,Tid; }
 [DllImport("kernel32",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attr,string name);
 [DllImport("kernel32",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Limits info,uint size);
 [DllImport("kernel32",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out Accounting info,uint size,IntPtr length);
 [DllImport("kernel32",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref IntPtr size);
 [DllImport("kernel32",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
 [DllImport("kernel32")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32")] static extern IntPtr GetStdHandle(int id);
 [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref StartupEx si,out ProcessInfo pi);
 static Exception Error(string op) { return new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),op); }
 static string Quote(string text) {
  var b=new StringBuilder(); b.Append((char)34); int slashes=0;
  foreach(char c in text) {
   if(c==(char)92) { slashes++; continue; }
   if(c==(char)34) { b.Append((char)92,slashes*2+1); b.Append(c); }
   else { b.Append((char)92,slashes); b.Append(c); }
   slashes=0;
  }
  b.Append((char)92,slashes*2); b.Append((char)34); return b.ToString();
 }
 public static int Run(string[] argv,string cwd,string cancel,string status) {
  File.WriteAllText(status,"creating job");
  IntPtr job=CreateJobObject(IntPtr.Zero,null); if(job==IntPtr.Zero) throw Error("create app job");
  ProcessInfo p=new ProcessInfo(); IntPtr attributes=IntPtr.Zero,jobs=IntPtr.Zero; bool initialized=false;
  try {
   var limits=new Limits(); limits.Basic.Flags=0x2000; // KILL_ON_JOB_CLOSE, no breakaway.
   if(!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits)))) throw Error("configure app job");
   var cmd=new StringBuilder(); foreach(string arg in argv) { if(cmd.Length>0)cmd.Append(' ');cmd.Append(Quote(arg)); }
   IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
   attributes=Marshal.AllocHGlobal(size);
   if(!InitializeProcThreadAttributeList(attributes,1,0,ref size))throw Error("initialize app job attributes");
   initialized=true;jobs=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(jobs,job);
   // JOB_LIST makes creation+job assignment atomic, even if the supervisor dies here.
   if(!UpdateProcThreadAttribute(attributes,0,new IntPtr(0x0002000D),jobs,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero))throw Error("set app job list");
   var si=new StartupEx();si.Attributes=attributes;si.Startup.Size=(uint)Marshal.SizeOf(typeof(StartupEx));si.Startup.Flags=0x100;
   si.Startup.Input=GetStdHandle(-10);si.Startup.Output=GetStdHandle(-11);si.Startup.Error=GetStdHandle(-12);
   File.WriteAllText(status,"creating child in job");
   if(!CreateProcess(argv[0],cmd,IntPtr.Zero,IntPtr.Zero,true,0x08080004,IntPtr.Zero,cwd,ref si,out p)) throw Error("create app child in job");
   if(ResumeThread(p.Thread)==0xffffffff) throw Error("resume app child");
   File.WriteAllText(status,"child resumed");
   string lastPhase="child resumed";
   DateTime? stopping=null;
   for(;;) {
    Accounting a;if(!QueryInformationJobObject(job,1,out a,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero))throw Error("query app job");
    if(a.Active==0)break;
    uint rootCode;if(!GetExitCodeProcess(p.Process,out rootCode))throw Error("read root status");
    if(rootCode!=259) {
     string phase="root-exited:"+rootCode+";job-active:"+a.Active;
     if(phase!=lastPhase) { File.WriteAllText(status,phase);lastPhase=phase; }
    }
    if(stopping==null && File.Exists(cancel)) { if(!TerminateJobObject(job,1))throw Error("terminate app job");stopping=DateTime.UtcNow; }
    if(stopping!=null && (DateTime.UtcNow-stopping.Value).TotalSeconds>5)throw new IOException("app job did not empty after cancellation");
    Thread.Sleep(50);
   }
   uint code;if(!GetExitCodeProcess(p.Process,out code))throw Error("read app child exit");
   File.WriteAllText(status,"job empty;root-exit:"+code);
   return unchecked((int)code);
  } finally {
   CloseHandle(job); // Also kills all descendants if any error interrupts the loop.
   if(initialized)DeleteProcThreadAttributeList(attributes);
   if(attributes!=IntPtr.Zero)Marshal.FreeHGlobal(attributes);
   if(jobs!=IntPtr.Zero)Marshal.FreeHGlobal(jobs);
   if(p.Thread!=IntPtr.Zero)CloseHandle(p.Thread);
   if(p.Process!=IntPtr.Zero)CloseHandle(p.Process);
  }
 }
}
'@
try {
 exit ([GoldenAppJob]::Run([string[]]$spec.argv,[string]$spec.cwd,[string]$spec.cancel,[string]$spec.status))
} catch { [Console]::Error.WriteLine($_.Exception.ToString()); exit 125 }
