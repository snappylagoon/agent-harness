// Experimental strict restricting-SID candidate. This is not a supported executor.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

public enum ProbeIsolationMode { AppContainer, RestrictedToken }
public enum ProbeUiIsolationMode { PrivateWindowStation, PrivateDesktopWithJobUi, Win32kDisabledWithJobUi }
public enum ProbeBootstrapMode { DirectRestricted, TrustedVersionOnly }
public static partial class PlaywrightAppContainerProbe {
    public static ProbeIsolationMode Isolation;
    public static ProbeUiIsolationMode UiIsolation;
    public static ProbeBootstrapMode Bootstrap;
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateToken(IntPtr token, int level, out IntPtr duplicate);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetThreadToken(ref IntPtr thread, IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenThreadToken(IntPtr thread, uint access, bool asSelf, out IntPtr token);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out uint value, int size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out ExtendedLimits value, int size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessMitigationPolicy(IntPtr process, int kind, out uint policy, int size);
    public static void ReadBrokerJobDiagnostics() {
        bool member;
        if (!IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out member)) throw new Win32Exception();
        uint ui;
        bool uiRead = QueryInformationJobObject(IntPtr.Zero, 4, out ui, 4, IntPtr.Zero);
        int uiError = uiRead ? 0 : Marshal.GetLastWin32Error();
        ExtendedLimits limits;
        bool limitRead = QueryInformationJobObject(IntPtr.Zero, 9, out limits, Marshal.SizeOf(typeof(ExtendedLimits)), IntPtr.Zero);
        int limitError = limitRead ? 0 : Marshal.GetLastWin32Error();
        Console.WriteLine("Broker own-job metadata: member=" + member + "; ui=0x" + ui.ToString("X") + "; ui_error=" + uiError + "; limits=0x" + limits.Basic.Flags.ToString("X") + "; limits_error=" + limitError + "; session=" + System.Diagnostics.Process.GetCurrentProcess().SessionId);
    }
    public static void VerifyStrictSetup(string name) { using (var context = new RestrictedLaunchContext(name)) { Console.WriteLine("Strict token/private desktop setup passed"); } }
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool ImpersonateLoggedOnUser(IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool RevertToSelf();
    [DllImport("ws2_32.dll")] static extern int WSAStartup(ushort version, IntPtr data);
    [DllImport("ws2_32.dll")] static extern int WSACleanup();
    [DllImport("ws2_32.dll")] static extern int WSAGetLastError();
    [DllImport("ws2_32.dll")] static extern IntPtr socket(int family, int kind, int protocol);
    [DllImport("ws2_32.dll")] static extern int closesocket(IntPtr handle);
    [DllImport("ws2_32.dll")] static extern int ioctlsocket(IntPtr handle, uint command, ref uint value);
    [StructLayout(LayoutKind.Sequential)] struct SocketAddress { public ushort Family, Port; public uint Address; public long Padding; }
    [StructLayout(LayoutKind.Sequential)] struct PollSocket { public IntPtr Handle; public short Events, Returned; }
    [DllImport("ws2_32.dll")] static extern int connect(IntPtr handle, ref SocketAddress address, int size);
    [DllImport("ws2_32.dll")] static extern int WSAPoll([In, Out] PollSocket[] sockets, uint count, int timeout);
    [DllImport("ws2_32.dll")] static extern int getsockopt(IntPtr handle, int level, int option, out int value, ref int size);
    static int ReadHandleResult(string path) {
        var attributes = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)) };
        IntPtr handle = CreateFile(path, 0x80000000, 7, ref attributes, 3, 0, IntPtr.Zero);
        int error = handle == new IntPtr(-1) ? Marshal.GetLastWin32Error() : 0;
        if (handle != new IntPtr(-1)) CloseHandle(handle);
        return error;
    }
    public static void VerifyRestrictedObjectAccess(string name, string root, string canary, int port) {
        // Fixed trusted native calls under a restricted thread, not execution of
        // user JS. Primary-token cold-load remains an independent failing gate.
        using (var context = new RestrictedLaunchContext(name)) {
            IntPtr data = Marshal.AllocHGlobal(512);
            IntPtr connection = new IntPtr(-1);
            bool impersonating = false, started = false;
            int bundle = -1, outside = -1, systemDll = -1, socketError = -1;
            bool reached = false;
            try {
                if (WSAStartup(0x202, data) != 0) throw new Exception("WSAStartup failed");
                started = true;
                string bundlePath = System.IO.Path.Combine(root, "node.exe");
                string kernelPath = System.IO.Path.Combine(Environment.SystemDirectory, "kernel32.dll");
                if (!ImpersonateLoggedOnUser(context.Token)) throw new Win32Exception();
                impersonating = true;
                bundle = ReadHandleResult(bundlePath);
                outside = ReadHandleResult(canary);
                systemDll = ReadHandleResult(kernelPath);
                connection = socket(2, 1, 6);
                if (connection == new IntPtr(-1)) socketError = WSAGetLastError();
                else {
                    uint nonblocking = 1;
                    if (ioctlsocket(connection, 0x8004667e, ref nonblocking) != 0) throw new Exception("Set bounded nonblocking socket failed");
                    var address = new SocketAddress { Family = 2, Port = (ushort)System.Net.IPAddress.HostToNetworkOrder((short)port), Address = 0x0100007f };
                    int result = connect(connection, ref address, Marshal.SizeOf(address));
                    socketError = result == 0 ? 0 : WSAGetLastError();
                    if (socketError == 10035) {
                        var poll = new [] { new PollSocket { Handle = connection, Events = 0x10 } };
                        int ready = WSAPoll(poll, 1, 1500);
                        if (ready > 0) { int size = 4; if (getsockopt(connection, 0xffff, 0x1007, out socketError, ref size) != 0) socketError = WSAGetLastError(); }
                        else socketError = ready == 0 ? 10060 : WSAGetLastError();
                    }
                    reached = socketError == 0;
                }
            } finally {
                if (connection != new IntPtr(-1)) closesocket(connection);
                if (impersonating && !RevertToSelf()) Environment.FailFast("Restricted probe could not revert trusted broker thread");
                if (started) WSACleanup();
                Marshal.FreeHGlobal(data);
            }
            Console.WriteLine("Restricted trusted-thread access controls: bundle_read_error=" + bundle + "; outside_read_error=" + outside + "; system_kernel32_read_error=" + systemDll + "; controlled_socket_error=" + socketError + "; reached=" + reached);
            if (socketError == 10106) Console.WriteLine("Socket provider initialization failed; this is not an OS egress-denial proof");
            if (bundle != 0 || outside != 5 || reached) throw new Exception("Strict token object-access control did not pass; no execution support inferred");
        }
    }
    public static void VerifyWindowStationControl(string name) {
        var attributes = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)) };
        // Microsoft permits explicit station names only for Administrators.
        // CWF_CREATE_ONLY refuses an existing auto-named station; never take it over.
        IntPtr control = CreateWindowStation(null, 1, 0xf037f, ref attributes);
        if (control == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "Default-security empty window station control: " + Marshal.GetLastWin32Error());
        if (!CloseWindowStation(control)) throw new Win32Exception();
        Console.WriteLine("Empty default-security window station control created and closed; no child used it");
    }
    [StructLayout(LayoutKind.Sequential)] struct SidAttributes { public IntPtr Sid; public uint Attributes; }
    [StructLayout(LayoutKind.Sequential)] struct DefaultDacl { public IntPtr Acl; }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool CreateRestrictedToken(IntPtr existing, uint flags, uint disableCount, IntPtr disable, uint privilegeCount, IntPtr privileges, uint restrictCount, IntPtr restrict, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool IsTokenRestricted(IntPtr token);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl, uint revision, out IntPtr descriptor, out uint size);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetSecurityDescriptorDacl(IntPtr descriptor, out bool present, out IntPtr dacl, out bool defaulted);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetSecurityDescriptorSacl(IntPtr descriptor, out bool present, out IntPtr sacl, out bool defaulted);
    [DllImport("advapi32.dll")] static extern uint SetSecurityInfo(IntPtr handle, int kind, uint information, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int kind, ref DefaultDacl value, int size);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int kind, ref SidAttributes value, int size);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertStringSidToSid(string value, out IntPtr sid);
    [DllImport("advapi32.dll")] static extern uint GetLengthSid(IntPtr sid);
    [DllImport("advapi32.dll")] static extern bool IsValidSid(IntPtr sid);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr pointer);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateWindowStation(string name, uint flags, uint access, ref SecurityAttributes attributes);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, ref SecurityAttributes attributes);
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetUserObjectInformation(IntPtr handle, int kind, StringBuilder value, uint size, out uint needed);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetProcessWindowStation(IntPtr station);
    [DllImport("user32.dll", SetLastError = true)] static extern bool CloseWindowStation(IntPtr station);
    [DllImport("user32.dll", SetLastError = true)] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessAsUser(IntPtr token, string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInfo process);

    sealed class RestrictedLaunchContext : IDisposable {
        public IntPtr Token;
        public IntPtr StartupToken;
        public string DesktopName;
        IntPtr station, desktop, descriptor;
        public RestrictedLaunchContext(string name) {
            try {
                IntPtr original;
                if (!OpenProcessToken(GetCurrentProcess(), 0xab, out original)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Open own token");
                try {
                    var restricting = new SidAttributes { Sid = PlaywrightAppContainerProbe.Sid, Attributes = 0 };
                    Console.WriteLine("Restricting SID valid=" + IsValidSid(restricting.Sid) + "; bytes=" + GetLengthSid(restricting.Sid) + "; struct=" + Marshal.SizeOf(restricting) + "; parent_restricted=" + IsTokenRestricted(original));
                    IntPtr restrictingArray = Marshal.AllocHGlobal(Marshal.SizeOf(restricting));
                    try {
                        Marshal.StructureToPtr(restricting, restrictingArray, false);
                        if (!CreateRestrictedToken(original, 1, 0, IntPtr.Zero, 0, IntPtr.Zero, 1, restrictingArray, out Token)) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateRestrictedToken: " + Marshal.GetLastWin32Error());
                    } finally { Marshal.FreeHGlobal(restrictingArray); }
                    if (Bootstrap == ProbeBootstrapMode.TrustedVersionOnly) {
                        IntPtr privilegesDropped;
                        if (!CreateRestrictedToken(original, 1, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out privilegesDropped)) throw new Win32Exception();
                        try { ApplyLowIntegrity(privilegesDropped); if (!DuplicateToken(privilegesDropped, 2, out StartupToken)) throw new Win32Exception(); }
                        finally { CloseHandle(privilegesDropped); }
                    }
                } finally { CloseHandle(original); }
                string sid = new SecurityIdentifier(Sid).Value;
                string owner = WindowsIdentity.GetCurrent().User.Value;
                uint size;
                if (!ConvertStringSecurityDescriptorToSecurityDescriptor("D:(A;;GA;;;" + sid + ")(A;;GA;;;" + owner + ")", 1, out descriptor, out size)) throw new Win32Exception();
                bool present, defaulted;
                IntPtr acl;
                if (!GetSecurityDescriptorDacl(descriptor, out present, out acl, out defaulted) || !present) throw new Win32Exception();
                var defaultAcl = new DefaultDacl { Acl = acl };
                if (!SetTokenInformation(Token, 6, ref defaultAcl, Marshal.SizeOf(defaultAcl))) throw new Win32Exception(Marshal.GetLastWin32Error(), "Set restricted token default DACL");
                ApplyLowIntegrity(Token);
                if (UiIsolation == ProbeUiIsolationMode.Win32kDisabledWithJobUi) {
                    Console.WriteLine("Strict token prepared for mandatory Win32k-disabled/all-job-UI diagnostic; no desktop ACL grant or mutation");
                    return;
                }
                var security = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = descriptor };
                if (UiIsolation == ProbeUiIsolationMode.PrivateDesktopWithJobUi) {
                    var existingStationName = new StringBuilder(128);
                    uint required;
                    if (!GetUserObjectInformation(GetProcessWindowStation(), 2, existingStationName, 256, out required)) throw new Win32Exception();
                    string privateDesktopName = name + "-desktop";
                    desktop = CreateDesktop(privateDesktopName, IntPtr.Zero, IntPtr.Zero, 0, 0xf01ff, ref security);
                    if (desktop == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "Create private desktop without station ACL mutation: " + Marshal.GetLastWin32Error());
                    LabelLow(desktop);
                    DesktopName = existingStationName + "\\" + privateDesktopName;
                    Console.WriteLine("Strict token/private desktop prepared; existing station ACL unchanged; all job UI restrictions required before resume");
                    return;
                }
                station = CreateWindowStation(null, 1, 0xf037f, ref security);
                if (station == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "Create task private window station: " + Marshal.GetLastWin32Error());
                var stationNameBuffer = new StringBuilder(128);
                uint needed;
                if (!GetUserObjectInformation(station, 2, stationNameBuffer, 256, out needed)) throw new Win32Exception();
                string stationName = stationNameBuffer.ToString();
                LabelLow(station);
                IntPtr saved = GetProcessWindowStation();
                if (!SetProcessWindowStation(station)) throw new Win32Exception();
                try {
                    desktop = CreateDesktop("probe", IntPtr.Zero, IntPtr.Zero, 0, 0xf01ff, ref security);
                    if (desktop == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "Create task private desktop");
                    LabelLow(desktop);
                } finally {
                    if (!SetProcessWindowStation(saved)) throw new Win32Exception(Marshal.GetLastWin32Error(), "Restore broker window station");
                }
                DesktopName = stationName + "\\probe";
                Console.WriteLine("Strict token: unique restricting SID, low integrity, maximum privileges disabled, private desktop; no global ACL change");
            } catch { Dispose(); throw; }
        }
        static void ApplyLowIntegrity(IntPtr token) {
            IntPtr lowSid;
            if (!ConvertStringSidToSid("S-1-16-4096", out lowSid)) throw new Win32Exception();
            try {
                var label = new SidAttributes { Sid = lowSid, Attributes = 0x20 };
                if (!SetTokenInformation(token, 25, ref label, Marshal.SizeOf(label) + (int)GetLengthSid(lowSid))) throw new Win32Exception(Marshal.GetLastWin32Error(), "Set low integrity token");
            } finally { LocalFree(lowSid); }
        }
        static void LabelLow(IntPtr handle) {
            IntPtr label;
            uint size;
            if (!ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;;NW;;;LW)", 1, out label, out size)) throw new Win32Exception();
            try {
                bool present, defaulted;
                IntPtr acl;
                if (!GetSecurityDescriptorSacl(label, out present, out acl, out defaulted) || !present) throw new Win32Exception();
                uint error = SetSecurityInfo(handle, 7, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, acl);
                if (error != 0) throw new Win32Exception((int)error, "Label task window object low: " + error);
            } finally { LocalFree(label); }
        }
        public void Dispose() {
            if (desktop != IntPtr.Zero) { if (!CloseDesktop(desktop)) throw new Win32Exception(); desktop = IntPtr.Zero; }
            if (station != IntPtr.Zero) { if (!CloseWindowStation(station)) throw new Win32Exception(); station = IntPtr.Zero; }
            if (Token != IntPtr.Zero) { CloseHandle(Token); Token = IntPtr.Zero; }
            if (StartupToken != IntPtr.Zero) { CloseHandle(StartupToken); StartupToken = IntPtr.Zero; }
            if (descriptor != IntPtr.Zero) { LocalFree(descriptor); descriptor = IntPtr.Zero; }
        }
    }
}
