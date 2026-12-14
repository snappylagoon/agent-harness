// Executed inside the disposable AppContainer; never grants a host pipe ACL.
using System;
using System.Runtime.InteropServices;

public static class PlaywrightNamedPipeProbe {
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)] static extern IntPtr CreateNamedPipe(string name, uint access, uint mode, uint instances, uint outputSize, uint inputSize, uint timeout, IntPtr security);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int returned);
    public static int Main() {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), 8, out token)) return 2;
        int isContainer, returned;
        try {
            if (!GetTokenInformation(token, 29, out isContainer, 4, out returned) || isContainer != 1) return 3;
        } finally { CloseHandle(token); }
        Console.WriteLine("app_container=1");
        string unique = "agent-harness-playwright-probe-" + Guid.NewGuid().ToString("N");
        string[] names = { @"\\?\pipe\uv\" + unique, @"\\.\pipe\LOCAL\" + unique };
        string[] labels = { "libuv_namespace", "app_container_local" };
        for (int i = 0; i < names.Length; i++) {
            // Same inbound/overlapped/first-instance/WRITE_DAC flags as libuv stdio creation.
            IntPtr pipe = CreateNamedPipe(names[i], 0x400c0001, 0, 1, 65536, 65536, 0, IntPtr.Zero);
            int error = pipe == new IntPtr(-1) ? Marshal.GetLastWin32Error() : 0;
            Console.WriteLine(labels[i] + "_win32_error=" + error);
            if (pipe != new IntPtr(-1)) CloseHandle(pipe);
        }
        return 0;
    }
}
