// Read-only metadata for processes proved to belong to the exact disposable job.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public sealed class PlaywrightProbeDiagnostics : IDisposable {
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr value, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder image, ref uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int returned);
    readonly Dictionary<uint, IntPtr> processes = new Dictionary<uint, IntPtr>();
    readonly Dictionary<uint, string> images = new Dictionary<uint, string>();
    readonly string log;
    readonly string root;
    double nextOutput;

    public PlaywrightProbeDiagnostics(string fixtureRoot, string scratch) {
        root = fixtureRoot;
        log = Path.Combine(scratch, "process-diagnostics.log");
        File.WriteAllText(log, "Owned job process metadata only; exit 259 means STILL_ACTIVE\n");
    }
    void Write(string line) {
        if (new FileInfo(log).Length > 65536) return;
        File.AppendAllText(log, line + "\n");
        Console.WriteLine(line);
    }
    public void Observe(IntPtr job, double elapsed, bool final) {
        IntPtr buffer = Marshal.AllocHGlobal(8 + 64 * IntPtr.Size);
        uint count;
        try {
            if (!QueryInformationJobObject(job, 3, buffer, (uint)(8 + 64 * IntPtr.Size), IntPtr.Zero))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Job PID metadata query");
            count = (uint)Marshal.ReadInt32(buffer, 4);
            if (count > 64) throw new Exception("Job PID diagnostic cap exceeded");
            for (int i = 0; i < count; i++) {
                uint pid = (uint)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64();
                if (processes.ContainsKey(pid)) continue;
                IntPtr process = OpenProcess(0x101000, false, pid);
                if (process == IntPtr.Zero) continue;
                bool member;
                if (!IsProcessInJob(process, job, out member) || !member) { CloseHandle(process); continue; }
                processes.Add(pid, process);
            }
        } finally { Marshal.FreeHGlobal(buffer); }
        if (!final && elapsed < nextOutput) return;
        nextOutput = elapsed + 2;
        Write(String.Format("[{0:F1}s] owned_job active={1} observed={2} final={3}", elapsed, count, processes.Count, final));
        foreach (var pair in processes) {
            var image = new StringBuilder(2048);
            uint size = 2048, exitCode;
            long created, exited, kernel, user;
            string executable = QueryFullProcessImageName(pair.Value, 0, image, ref size) ? image.ToString() : "image_unavailable";
            executable = executable.StartsWith(root, StringComparison.OrdinalIgnoreCase) ? "<fixture>" + executable.Substring(root.Length) : Path.GetFileName(executable);
            if (executable != "image_unavailable") images[pair.Key] = executable;
            else if (images.ContainsKey(pair.Key)) executable = images[pair.Key];
            GetExitCodeProcess(pair.Value, out exitCode);
            GetProcessTimes(pair.Value, out created, out exited, out kernel, out user);
            int appContainer = -1;
            IntPtr token;
            if (OpenProcessToken(pair.Value, 8, out token)) {
                try { int returned; GetTokenInformation(token, 29, out appContainer, 4, out returned); }
                finally { CloseHandle(token); }
            }
            string threads = "unavailable";
            if (exitCode == 259) {
                try {
                    using (var process = Process.GetProcessById((int)pair.Key)) {
                        var states = new List<string>();
                        foreach (ProcessThread thread in process.Threads) {
                            if (states.Count == 24) break;
                            states.Add(thread.ThreadState == System.Diagnostics.ThreadState.Wait ? thread.WaitReason.ToString() : thread.ThreadState.ToString());
                        }
                        threads = String.Join(",", states.ToArray());
                    }
                } catch { threads = "metadata_access_unavailable"; }
            }
            Write(String.Format("pid={0} image={1} created={2} app_container={3} exit=0x{4:X8} cpu_ms={5:F1} threads={6}", pair.Key, executable, created, appContainer, exitCode, (kernel + user) / 10000.0, threads));
        }
    }
    public void Dispose() {
        foreach (var process in processes.Values) CloseHandle(process);
        processes.Clear();
        images.Clear();
    }
}
