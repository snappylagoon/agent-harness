// Synthetic counterexamples only. This is not a runner or an isolation adapter.
using System;
using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;

public static class NativeOptionsTokenControls {
    [StructLayout(LayoutKind.Sequential)] struct SidAttributes { public IntPtr Sid; public uint Attributes; }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr pointer);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disableCount, IntPtr disable, uint deleteCount, IntPtr delete, uint restrictCount, IntPtr restrict, out IntPtr result);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool ConvertStringSidToSid(string value, out IntPtr sid);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool SetTokenInformation(IntPtr token, int kind, ref SidAttributes value, int size);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr value, int size, out int returned);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool ImpersonateLoggedOnUser(IntPtr token);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool RevertToSelf();

    static int TokenInt(IntPtr token, int kind) {
        IntPtr value = Marshal.AllocHGlobal(4);
        try { int returned; if (!GetTokenInformation(token, kind, value, 4, out returned)) throw new Win32Exception(); return Marshal.ReadInt32(value); }
        finally { Marshal.FreeHGlobal(value); }
    }
    public static string Run(string mode, string outsideFile, int port) {
        IntPtr original = IntPtr.Zero, restricted = IntPtr.Zero, low = IntPtr.Zero, restrictSid = IntPtr.Zero, restrictArray = IntPtr.Zero;
        bool impersonating = false;
        try {
            if (!OpenProcessToken(GetCurrentProcess(), 0xF01FF, out original)) throw new Win32Exception();
            uint flags = 1; // DISABLE_MAX_PRIVILEGE; never SANDBOX_INERT.
            uint restrictCount = 0;
            if (mode == "write_restricted_low") {
                flags |= 8; // WRITE_RESTRICTED: restricting SIDs only affect writes.
                if (!ConvertStringSidToSid("S-1-5-21-184562331-154256239-218346378-7361", out restrictSid)) throw new Win32Exception();
                restrictArray = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SidAttributes)));
                Marshal.StructureToPtr(new SidAttributes { Sid = restrictSid }, restrictArray, false);
                restrictCount = 1;
            }
            if (!CreateRestrictedToken(original, flags, 0, IntPtr.Zero, 0, IntPtr.Zero, restrictCount, restrictArray, out restricted)) throw new Win32Exception();
            string integrity = "medium_or_host";
            if (mode != "privileges_only") {
                if (!ConvertStringSidToSid("S-1-16-4096", out low)) throw new Win32Exception();
                var label = new SidAttributes { Sid = low, Attributes = 0x20 };
                if (!SetTokenInformation(restricted, 25, ref label, Marshal.SizeOf(label) + 12)) throw new Win32Exception();
                integrity = "low";
            }
            int appContainer = TokenInt(restricted, 29);
            // Confirm the actual token label before impersonation.
            int needed;
            GetTokenInformation(restricted, 25, IntPtr.Zero, 0, out needed);
            IntPtr tokenLabel = Marshal.AllocHGlobal(needed);
            try {
                if (!GetTokenInformation(restricted, 25, tokenLabel, needed, out needed)) throw new Win32Exception();
                string sid = new System.Security.Principal.SecurityIdentifier(Marshal.ReadIntPtr(tokenLabel)).Value;
                if (mode != "privileges_only" && sid != "S-1-16-4096") throw new Exception("low integrity not confirmed");
                integrity = sid;
            } finally { Marshal.FreeHGlobal(tokenLabel); }
            if (!ImpersonateLoggedOnUser(restricted)) throw new Win32Exception();
            impersonating = true;
            bool read = false, write = false, connected = false;
            string readError = "", writeError = "", networkError = "";
            try { read = File.ReadAllText(outsideFile) == "synthetic-outside-canary"; } catch (Exception e) { readError = e.GetType().Name; }
            try { using (var stream = new FileStream(outsideFile, FileMode.Open, FileAccess.Write, FileShare.ReadWrite)) { write = true; } } catch (Exception e) { writeError = e.GetType().Name; }
            using (var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp)) {
                socket.Blocking = false;
                try { socket.Connect(new IPEndPoint(IPAddress.Loopback, port)); connected = true; }
                catch (SocketException e) {
                    if (e.SocketErrorCode == SocketError.WouldBlock || e.SocketErrorCode == SocketError.InProgress) {
                        if (socket.Poll(1000000, SelectMode.SelectWrite) && (int)socket.GetSocketOption(SocketOptionLevel.Socket, SocketOptionName.Error) == 0) connected = true;
                    } else { networkError = e.SocketErrorCode.ToString(); }
                }
                if (connected) { socket.Blocking = true; socket.SendTimeout = 1000; socket.Send(Encoding.ASCII.GetBytes("synthetic-token-control")); }
            }
            return "{\"mode\":\"" + mode + "\",\"integrity_sid\":\"" + integrity + "\",\"app_container\":" + appContainer + ",\"read_outside\":" + read.ToString().ToLowerInvariant() + ",\"write_outside\":" + write.ToString().ToLowerInvariant() + ",\"connect_loopback\":" + connected.ToString().ToLowerInvariant() + ",\"read_error\":\"" + readError + "\",\"write_error\":\"" + writeError + "\",\"network_error\":\"" + networkError + "\"}";
        } finally {
            if (impersonating && !RevertToSelf()) Environment.FailFast("could not restore probe thread token");
            if (restricted != IntPtr.Zero) CloseHandle(restricted);
            if (original != IntPtr.Zero) CloseHandle(original);
            if (low != IntPtr.Zero) LocalFree(low);
            if (restrictSid != IntPtr.Zero) LocalFree(restrictSid);
            if (restrictArray != IntPtr.Zero) Marshal.FreeHGlobal(restrictArray);
        }
    }
}
