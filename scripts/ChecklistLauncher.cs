using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// A GUI host keeps the scheduled server off the interactive desktop.
internal static class ChecklistLauncher
{
    [STAThread]
    private static int Main(string[] args)
    {
        string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
        try
        {
            var start = new ProcessStartInfo {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true
            };
            if (args.Length == 1 && args[0] == "--start-task")
            {
                start.FileName = Path.Combine(Environment.SystemDirectory, "schtasks.exe");
                start.Arguments = @"/Run /TN \MyChecklist";
            }
            else if (args.Length == 0)
            {
                start.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
                start.Arguments = @"dist\server\index.js";
                foreach (string line in File.ReadLines(Path.Combine(root, ".env"), Encoding.UTF8))
                {
                    string entry = line.Trim();
                    int split = entry.IndexOf('=');
                    if (!entry.StartsWith("#") && split > 0)
                        start.EnvironmentVariables[entry.Substring(0, split).Trim()] = entry.Substring(split + 1);
                }
                start.EnvironmentVariables["HOST"] = "127.0.0.1";
                start.EnvironmentVariables["NODE_ENV"] = "production";
            }
            else return 2;

            using (var job = CreateChildJob())
            using (Process child = Process.Start(start))
            {
                if (!AssignProcessToJobObject(job, child.Handle) && !child.HasExited)
                {
                    child.Kill();
                    throw new InvalidOperationException("Cannot supervise child");
                }
                child.WaitForExit();
                if (child.ExitCode != 0) Log(root, "Child exited with code " + child.ExitCode);
                return child.ExitCode;
            }
        }
        catch (Exception error) { Log(root, error.GetType().Name); return 1; }
    }

    // Closing the scheduled launcher also stops its Node process, releasing the port.
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int infoClass, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll")]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);

    private static SafeFileHandle CreateChildJob()
    {
        var job = CreateJobObject(IntPtr.Zero, null);
        var limits = new ExtendedLimits();
        limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (job.IsInvalid || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))))
        {
            job.Dispose();
            throw new InvalidOperationException("Cannot configure child job");
        }
        return job;
    }

    private static void Log(string root, string reason)
    {
        try
        {
            string dir = Path.Combine(root, "logs");
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "launcher.log"), DateTimeOffset.Now.ToString("o") + " " + reason + Environment.NewLine);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
