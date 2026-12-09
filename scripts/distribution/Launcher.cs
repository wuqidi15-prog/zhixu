using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Security.Principal;
using Microsoft.Win32;

internal static class Launcher
{
    const string AppName = "知序";
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string RunValue = "ZhixuPersonalChecklist";
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string OpenExe = Path.Combine(Root, "打开知序.exe");
    static readonly string AutoCommand = "\"" + OpenExe + "\" --background";

    [STAThread]
    static int Main(string[] args)
    {
        bool quiet = args.Length == 1 && args[0] == "--background";
        try {
            Application.EnableVisualStyles();
            if (Path.GetFileNameWithoutExtension(Application.ExecutablePath) == "管理知序") {
                Settings();
                return 0;
            }
            if (args.Length != 0 && !quiet) throw new InvalidOperationException("无法识别启动选项。");
            string url = Run("start");
            Uri address;
            if (!Uri.TryCreate(url, UriKind.Absolute, out address) || address.Scheme != "http"
                || address.Host != "127.0.0.1" || address.AbsolutePath != "/") {
                throw new InvalidOperationException("知序返回的本机地址无效。");
            }
            if (!quiet) Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true });
            return 0;
        } catch (Exception error) {
            if (!quiet) MessageBox.Show(error.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            else {
                try {
                    string logs = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "Zhixu", "logs");
                    Directory.CreateDirectory(logs);
                    File.AppendAllText(Path.Combine(logs, "launcher.log"), DateTime.Now.ToString("s") + " " + error.Message + Environment.NewLine);
                } catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            return 1;
        }
    }

    static string Run(string command)
    {
        string app = Path.Combine(Root, "application");
        string node = Path.Combine(app, "runtime", "node.exe");
        if (!File.Exists(node) || !File.Exists(Path.Combine(app, "scripts", "start-distribution.mjs"))) {
            throw new FileNotFoundException("请先完整解压知序压缩包，然后从解压后的文件夹双击打开知序。");
        }
        using (var gate = new Mutex(false, @"Local\ZhixuDistribution-" + WindowsIdentity.GetCurrent().User.Value)) {
            try {
                if (!gate.WaitOne(45000)) throw new TimeoutException("知序正在启动或停止，请稍后重试。");
            } catch (AbandonedMutexException) { }
            try {
                var info = new ProcessStartInfo(node, @"scripts\start-distribution.mjs " + command) {
                    WorkingDirectory = app, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardOutput = true, RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
                };
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                info.EnvironmentVariables.Remove("NODE_PATH");
                using (var process = Process.Start(info)) {
                    var output = process.StandardOutput.ReadToEndAsync();
                    var error = process.StandardError.ReadToEndAsync();
                    process.WaitForExit();
                    if (process.ExitCode != 0) {
                        string detail = error.Result.Trim();
                        throw new InvalidOperationException(detail.Length == 0 ? "启动器未能执行本次操作。" : detail);
                    }
                    return output.Result.Trim();
                }
            } finally { gate.ReleaseMutex(); }
        }
    }

    static void Settings()
    {
        using (var panel = new Form()) {
            panel.Text = "管理知序";
            panel.StartPosition = FormStartPosition.CenterScreen;
            panel.FormBorderStyle = FormBorderStyle.FixedDialog;
            panel.MinimizeBox = false;
            panel.MaximizeBox = false;
            panel.Font = SystemFonts.MessageBoxFont;
            panel.AutoScaleMode = AutoScaleMode.Dpi;
            panel.ClientSize = new Size(352, 130);
            try { panel.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (ArgumentException) { }
            var startup = new CheckBox { Text = "登录 Windows 后在后台启动知序", AutoSize = true, Left = 20, Top = 20 };
            using (var key = Registry.CurrentUser.OpenSubKey(RunKey)) {
                startup.Checked = key != null && string.Equals(key.GetValue(RunValue) as string, AutoCommand, StringComparison.OrdinalIgnoreCase);
            }
            startup.CheckedChanged += delegate {
                try {
                    using (var key = Registry.CurrentUser.CreateSubKey(RunKey)) {
                        if (startup.Checked) key.SetValue(RunValue, AutoCommand, RegistryValueKind.String);
                        else key.DeleteValue(RunValue, false);
                    }
                } catch (Exception error) {
                    MessageBox.Show(panel, error.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    panel.Close();
                }
            };
            var stop = new Button { Text = "停止后台服务", Left = 20, Top = 70, Width = 146, Height = 34 };
            stop.Click += delegate {
                try { Run("stop"); MessageBox.Show(panel, "知序后台服务已停止。", AppName); }
                catch (Exception error) { MessageBox.Show(panel, error.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning); }
            };
            var close = new Button { Text = "关闭", Left = 256, Top = 70, Width = 74, Height = 34, DialogResult = DialogResult.Cancel };
            panel.CancelButton = close;
            panel.Controls.AddRange(new Control[] { startup, stop, close });
            panel.ShowDialog();
        }
    }
}
