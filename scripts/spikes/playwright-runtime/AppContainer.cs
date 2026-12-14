// Disposable feasibility harness only. A successful Node probe is not runner acceptance.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static partial class PlaywrightAppContainerProbe {
    [StructLayout(LayoutKind.Sequential)] struct SecurityCapabilities {
        public IntPtr Sid, Capabilities;
        public uint Count, Reserved;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo {
        public int Size;
        public string Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags;
        public short ShowWindow, ReservedSize;
        public IntPtr Reserved2, StdInput, StdOutput, StdError;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx {
        public StartupInfo Startup;
        public IntPtr Attributes;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
        public IntPtr Process, Thread;
        public uint ProcessId, ThreadId;
    }
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int Size; public IntPtr Descriptor; public int Inherit; }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong A, B, C, D, E, F; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string display, string description, IntPtr capabilities, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll", SetLastError = true)] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits value, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref uint value, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting value, int size, IntPtr returned);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFile(string path, uint access, uint share, ref SecurityAttributes attributes, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int returned);

    public static IntPtr Sid;
    public static bool DisableCrashpadForTesting;
    public static string Create(string name) {
        if (Isolation == ProbeIsolationMode.RestrictedToken) {
            byte[] nonce = Guid.NewGuid().ToByteArray();
            string value = "S-1-5-21-" + BitConverter.ToUInt32(nonce, 0) + "-" + BitConverter.ToUInt32(nonce, 4) + "-" + BitConverter.ToUInt32(nonce, 8) + "-" + BitConverter.ToUInt32(nonce, 12);
            if (!ConvertStringSidToSid(value, out Sid)) throw new Win32Exception();
            return value;
        }
        int result = CreateAppContainerProfile(name, name, "Disposable Playwright S0 probe", IntPtr.Zero, 0, out Sid);
        if (result != 0) Marshal.ThrowExceptionForHR(result);
        return new System.Security.Principal.SecurityIdentifier(Sid).Value;
    }
    public static void Remove(string name) {
        if (Isolation == ProbeIsolationMode.RestrictedToken) { if (Sid != IntPtr.Zero) { LocalFree(Sid); Sid = IntPtr.Zero; } return; }
        if (Sid != IntPtr.Zero) { FreeSid(Sid); Sid = IntPtr.Zero; }
        int result = DeleteAppContainerProfile(name);
        if (result != 0) Marshal.ThrowExceptionForHR(result);
    }
    public static string Launch(string node, string script, string root, string scratch, string name, int deadlineMs, string cancelPath) {
        IntPtr size = IntPtr.Zero, list = IntPtr.Zero, caps = IntPtr.Zero, env = IntPtr.Zero, job = IntPtr.Zero, handles = IntPtr.Zero;
        IntPtr output = IntPtr.Zero, input = IntPtr.Zero;
        IntPtr mitigation = IntPtr.Zero;
        ProcessInfo process = new ProcessInfo();
        PlaywrightProbeDiagnostics diagnostics = null;
        RestrictedLaunchContext restrictedContext = null;
        var lifetime = System.Diagnostics.Stopwatch.StartNew();
        try {
            bool win32kDisabled = Isolation == ProbeIsolationMode.RestrictedToken && UiIsolation == ProbeUiIsolationMode.Win32kDisabledWithJobUi;
            int attributeCount = Isolation == ProbeIsolationMode.AppContainer || win32kDisabled ? 2 : 1;
            InitializeProcThreadAttributeList(IntPtr.Zero, attributeCount, 0, ref size);
            list = Marshal.AllocHGlobal(size);
            if (!InitializeProcThreadAttributeList(list, attributeCount, 0, ref size)) throw new Win32Exception();
            var security = new SecurityCapabilities { Sid = Sid };
            caps = Marshal.AllocHGlobal(Marshal.SizeOf(security));
            Marshal.StructureToPtr(security, caps, false);
            if (Isolation == ProbeIsolationMode.AppContainer && !UpdateProcThreadAttribute(list, 0, new IntPtr(0x20009), caps, new IntPtr(Marshal.SizeOf(security)), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();
            var startup = new StartupInfoEx { Attributes = list };
            startup.Startup.Size = Marshal.SizeOf(startup);
            var inherited = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)), Inherit = 1 };
            output = CreateFile(System.IO.Path.Combine(scratch, "native-output.log"), 0x40000000, 3, ref inherited, 2, 0, IntPtr.Zero);
            input = CreateFile("NUL", 0x80000000, 3, ref inherited, 3, 0, IntPtr.Zero);
            if (output == new IntPtr(-1) || input == new IntPtr(-1)) throw new Win32Exception();
            handles = Marshal.AllocHGlobal(IntPtr.Size * 2);
            Marshal.WriteIntPtr(handles, output);
            Marshal.WriteIntPtr(handles, IntPtr.Size, input);
            if (!UpdateProcThreadAttribute(list, 0, new IntPtr(0x20002), handles, new IntPtr(IntPtr.Size * 2), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();
            if (win32kDisabled) {
                mitigation = Marshal.AllocHGlobal(8);
                Marshal.WriteInt64(mitigation, 0x10000000L);
                if (!UpdateProcThreadAttribute(list, 0, new IntPtr(0x20007), mitigation, new IntPtr(8), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Set Win32k system-call-disable creation mitigation");
            }
            startup.Startup.Flags = 0x100;
            startup.Startup.StdOutput = output;
            startup.Startup.StdError = output;
            startup.Startup.StdInput = input;
            // Avoid Node canonicalizing drive ancestors outside the explicitly granted bundle.
            var command = Bootstrap == ProbeBootstrapMode.TrustedVersionOnly
                ? new StringBuilder("\"" + node + "\" --version")
                : String.IsNullOrEmpty(script)
                ? new StringBuilder("\"" + node + "\" --headless --no-first-run --no-default-browser-check --disable-background-networking --disable-component-update --enable-logging=stderr --v=1 " + (DisableCrashpadForTesting ? "--disable-crashpad-for-testing " : "") + "--user-data-dir=\"" + System.IO.Path.Combine(scratch, "native-browser-profile") + "\" --dump-dom \"data:text/html,<h1>Synthetic fixture</h1>\"")
                : new StringBuilder("\"" + node + "\" --preserve-symlinks --preserve-symlinks-main \"" + script + "\"");
            System.IO.File.WriteAllText(System.IO.Path.Combine(scratch, "launch-shape.log"), command.ToString());
            env = Marshal.StringToHGlobalUni("APPDATA=" + scratch + "\0DEBUG=pw:browser\0LOCALAPPDATA=" + scratch + "\0PLAYWRIGHT_BROWSERS_PATH=" + System.IO.Path.Combine(root, "browsers") + "\0SystemDrive=" + System.IO.Path.GetPathRoot(root).TrimEnd('\\') + "\0SystemRoot=" + Environment.GetEnvironmentVariable("SystemRoot") + "\0TEMP=" + scratch + "\0TMP=" + scratch + "\0USERPROFILE=" + scratch + "\0\0");
            job = CreateJobObject(IntPtr.Zero, name);
            if (job == IntPtr.Zero) throw new Win32Exception();
            var limits = new ExtendedLimits();
            limits.Basic.Flags = 0x2208; // kill-on-close, active-process and aggregate memory limits.
            limits.Basic.ActiveProcesses = 32;
            limits.JobMemory = new UIntPtr(1024UL * 1024 * 1024);
            if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) throw new Win32Exception();
            if (Isolation == ProbeIsolationMode.RestrictedToken && UiIsolation != ProbeUiIsolationMode.PrivateWindowStation) {
                uint uiRestrictions = 0xff;
                if (!SetInformationJobObject(job, 4, ref uiRestrictions, 4)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Set mandatory private-desktop job UI restrictions");
            }
            if (Isolation == ProbeIsolationMode.RestrictedToken) {
                restrictedContext = new RestrictedLaunchContext(name);
                startup.Startup.Desktop = restrictedContext.DesktopName;
                if (!CreateProcessAsUser(restrictedContext.Token, node, command, IntPtr.Zero, IntPtr.Zero, true, 0x08080404, env, root, ref startup, out process)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUserW(strict restricted token): " + Marshal.GetLastWin32Error());
            } else if (!CreateProcess(node, command, IntPtr.Zero, IntPtr.Zero, true, 0x08080404, env, root, ref startup, out process)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessW(AppContainer): " + Marshal.GetLastWin32Error());
            if (!AssignProcessToJobObject(job, process.Process)) throw new Win32Exception(Marshal.GetLastWin32Error(), "AssignProcessToJobObject");
            if (Bootstrap == ProbeBootstrapMode.TrustedVersionOnly) {
                if (restrictedContext == null || restrictedContext.StartupToken == IntPtr.Zero || !SetThreadToken(ref process.Thread, restrictedContext.StartupToken)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Attach trusted version-only bootstrap thread token");
                IntPtr observed;
                if (!OpenThreadToken(process.Thread, 8, true, out observed)) throw new Win32Exception();
                CloseHandle(observed);
                Console.WriteLine("EXPLICIT trusted --version diagnostic only: restricted primary plus temporary startup-thread token; no script or page payload");
            }
            if (win32kDisabled) {
                uint actualPolicy;
                if (!GetProcessMitigationPolicy(process.Process, 4, out actualPolicy, 4) || (actualPolicy & 1) == 0) throw new Exception("Win32k-disable mitigation not confirmed before resume");
                Console.WriteLine("Win32k system-call-disable verified on suspended child");
            }
            diagnostics = new PlaywrightProbeDiagnostics(root, scratch);
            IntPtr token;
            if (!OpenProcessToken(process.Process, 8, out token)) throw new Win32Exception();
            try {
                int isContainer, returned;
                if (!GetTokenInformation(token, 29, out isContainer, 4, out returned)) throw new Win32Exception();
                if (Isolation == ProbeIsolationMode.AppContainer && isContainer != 1) throw new Exception("AppContainer token not confirmed");
                if (Isolation == ProbeIsolationMode.RestrictedToken && (isContainer != 0 || !IsTokenRestricted(token))) throw new Exception("Strict restricted token not confirmed");
            } finally { CloseHandle(token); }
            if (ResumeThread(process.Thread) == 0xffffffff) throw new Win32Exception();
            var elapsed = System.Diagnostics.Stopwatch.StartNew();
            while (WaitForSingleObject(process.Process, 50) != 0) {
                diagnostics.Observe(job, elapsed.Elapsed.TotalSeconds, false);
                if (cancelPath != null && System.IO.File.Exists(cancelPath)) throw new Exception("cancelled: owned AppContainer probe");
                if (elapsed.ElapsedMilliseconds > deadlineMs) throw new Exception("STALE: AppContainer Node probe exceeded " + deadlineMs + "ms");
            }
            uint exitCode;
            if (!GetExitCodeProcess(process.Process, out exitCode)) throw new Win32Exception();
            return "isolation=" + Isolation + "; exit_code=" + exitCode;
        } finally {
            // Kill only our named job; never use PID-only cleanup or touch another job.
            if (job != IntPtr.Zero) {
                if (!TerminateJobObject(job, 99)) throw new Win32Exception(Marshal.GetLastWin32Error(), "TerminateJobObject");
                var elapsed = System.Diagnostics.Stopwatch.StartNew();
                Accounting account;
                do {
                    if (!QueryInformationJobObject(job, 1, out account, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)) throw new Win32Exception();
                    if (account.ActiveProcesses == 0) break;
                    System.Threading.Thread.Sleep(25);
                } while (elapsed.ElapsedMilliseconds < 5000);
                if (diagnostics != null) diagnostics.Observe(job, lifetime.Elapsed.TotalSeconds, true);
                CloseHandle(job);
                if (account.ActiveProcesses != 0) throw new Exception("cleanup_unconfirmed: job still has live processes");
                System.IO.File.WriteAllText(System.IO.Path.Combine(scratch, "cleanup-proof.json"), "{\"active_processes\":0,\"total_processes\":" + account.TotalProcesses + "}");
            }
            if (process.Process != IntPtr.Zero) {
                // Covers suspended creation followed by failed job assignment.
                TerminateProcess(process.Process, 99);
                if (WaitForSingleObject(process.Process, 5000) != 0) throw new Exception("cleanup_unconfirmed");
                CloseHandle(process.Process);
            }
            if (process.Thread != IntPtr.Zero) CloseHandle(process.Thread);
            if (list != IntPtr.Zero) { DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); }
            if (caps != IntPtr.Zero) Marshal.FreeHGlobal(caps);
            if (env != IntPtr.Zero) Marshal.FreeHGlobal(env);
            if (mitigation != IntPtr.Zero) Marshal.FreeHGlobal(mitigation);
            if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
            if (output != IntPtr.Zero && output != new IntPtr(-1)) CloseHandle(output);
            if (input != IntPtr.Zero && input != new IntPtr(-1)) CloseHandle(input);
            if (diagnostics != null) diagnostics.Dispose();
            if (restrictedContext != null) restrictedContext.Dispose();
        }
    }
}
