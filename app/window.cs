// The m8-array window: shows the page of its own server (server.cs) in WebView2, and lets go of the M8 when
// closed.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("m8-array")]
[assembly: AssemblyProduct("m8-array")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Program {
  public static readonly string Root = AppDomain.CurrentDomain.BaseDirectory, App = Path.Combine(Root, "app");
  // Versions side by side: NAME.exe shows the pages in the folder NAME beside it, if there is one. The songs,
  // notes, logs and settings are the same ones.
  public static readonly string Name = Path.GetFileNameWithoutExtension(Application.ExecutablePath);
#if TRIAL
  public static readonly string Pages = Path.Combine(Root, Name, "public");
#else
  public static readonly string Pages = Path.Combine(Root, "public");
#endif
  static readonly string id = "m8-array-" + Regex.Replace(Root.ToLowerInvariant(), "[^a-z0-9]", "_"),
                         key = id.Length > 200 ? id.Substring(id.Length - 200) : id;
  static EventWaitHandle version, closing;
  static bool There(string name) {
    EventWaitHandle h;
    if (!EventWaitHandle.TryOpenExisting(name, out h))
      return false;
    h.Dispose();
    return true;
  }

  public static void Closing() {
    if (closing == null)
      closing = new EventWaitHandle(false, EventResetMode.ManualReset, key + "-closing");
  }

  [STAThread]
  static void Main() {
    AppDomain.CurrentDomain.AssemblyResolve += (s, e) => {
      var file = Path.Combine(App, "webview2", new AssemblyName(e.Name).Name + ".dll");
      // Unsafe: also when Windows has marked the files as downloaded
      return File.Exists(file) ? Assembly.UnsafeLoadFrom(file) : null;
    };
    // Opened twice: bring up the one that is already running, or wait for it when it is just closing. One per
    // folder.
    bool first;
    var show = new EventWaitHandle(false, EventResetMode.AutoReset, key, out first);
    for (int n = 0; !first && n < 100 && There(key + "-closing"); n++) {
      show.Dispose();
      Thread.Sleep(100);
      show = new EventWaitHandle(false, EventResetMode.AutoReset, key, out first);
    }
    Application.EnableVisualStyles();
    if (!first) {
      AllowSetForegroundWindow(-1);
      show.Set();
      if (!There(key + "-" + Name))
        MessageBox.Show("Another version of m8-array is open. Close it first, then open " + Name + ".", Name,
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
      return;
    }
    version = new EventWaitHandle(false, EventResetMode.ManualReset, key + "-" + Name);
    Run(show);
    show.Dispose();
  }

  // apart, so that WebView2 loads after the handler above is set
  static void Run(EventWaitHandle show) { Application.Run(new Window(show)); }
  [DllImport("user32.dll")]
  static extern bool AllowSetForegroundWindow(int pid);
}

class Window : Form {
  readonly WebView2 view = new WebView2();
  readonly string place = Path.Combine(Program.App, "window.txt");
  Server server;
  bool closing, done, full, asking;
  FormWindowState before;
  Rectangle bounds;

  public Window(EventWaitHandle show) {
    Text = Program.Name;
    BackColor = Color.Black;
    MinimumSize = new Size(640, 400);
    AutoScaleMode = AutoScaleMode.None;
    try {
      Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    } catch { }
    Restore();
    view.Dock = DockStyle.Fill;
    view.DefaultBackgroundColor = Color.Black;
    view.KeyDown += Keys_;
    Controls.Add(view);
    HandleCreated += (s, e) => Caption("0,0,0 244,240,255"); // until the page says otherwise
    Load += async (s, e) => await Start();
    // even then, let go of the M8's buttons
    AppDomain.CurrentDomain.UnhandledException += (s, e) => StopServer(1000);
    FormClosing += Closing_;
    var t = new Thread(() => {
      while (true) {
        try {
          show.WaitOne();
          BeginInvoke((Action)Front);
        } catch {
          return;
        }
      }
    }) { IsBackground = true };
    t.Start();
  }

  async Task Start() {
    try {
      server = new Server(Program.Root, Program.Pages, Program.Name, 8818);
      var port = server.Port;
      CoreWebView2Environment.SetLoaderDllFolderPath(Path.Combine(Program.App, "webview2"));
      // lets a test script steer the page
      var test = Environment.GetEnvironmentVariable("M8_ARRAY_TEST_PORT");
      int testPort;
      var options = int.TryParse(test, out testPort)
                        ? new CoreWebView2EnvironmentOptions("--remote-debugging-port=" + testPort)
                        : null;
      var env =
          await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.App, "profile"), options);
      await view.EnsureCoreWebView2Async(env);
      var set = view.CoreWebView2.Settings;
      set.AreBrowserAcceleratorKeysEnabled = set.AreDefaultContextMenusEnabled = set.IsZoomControlEnabled =
          set.IsStatusBarEnabled = set.IsPinchZoomEnabled = false;
      set.IsGeneralAutofillEnabled = set.IsPasswordAutosaveEnabled = false;
      view.CoreWebView2.WebMessageReceived += (s, e) => {
        var m = e.TryGetWebMessageAsString();
        if (m.StartsWith("asking "))
          asking = m == "asking 1";
        else
          Caption(m);
      };
      view.CoreWebView2.NavigationStarting += (s, e) => {
        if (!e.Uri.StartsWith("http://localhost:" + port + "/") && e.Uri != "about:blank")
          e.Cancel = true;
      };
      view.CoreWebView2.NewWindowRequested += (s, e) => e.Handled = true;
      if (closing)
        return;
      view.CoreWebView2.Navigate("http://localhost:" + port + "/");
      view.Focus();
    } catch (WebView2RuntimeNotFoundException) {
      Fail("The Microsoft Edge WebView2 Runtime is missing. m8-array needs it to show its window (the Edge " +
           "browser itself is not needed).");
    } catch (Exception e) {
      if (!closing)
        Fail(e.Message);
    }
  }

  void Fail(string why) {
    if (done)
      return;
    MessageBox.Show(this, why, "m8-array", MessageBoxButtons.OK, MessageBoxIcon.Error);
    Close();
  }

  // Close: let the page save what it has, then let the server give the M8 back, then go.
  async void Closing_(object sender, FormClosingEventArgs e) {
    if (done)
      return;
    if (asking && !closing && e.CloseReason == CloseReason.UserClosing &&
        MessageBox.Show(
            this, "The M8 is asking OK or CANCEL. Answer it first, or it may get stuck.\n\nClose anyway?",
            "m8-array", MessageBoxButtons.YesNo, MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2) != DialogResult.Yes) {
      e.Cancel = true;
      return;
    }
    Remember();
    if (e.CloseReason == CloseReason.WindowsShutDown) {
      closing = done = true;
      Program.Closing();
      StopServer(2000);
      return;
    }
    e.Cancel = true;
    if (closing)
      return;
    closing = true;
    Program.Closing();
    Hide();
    try {
      if (view.CoreWebView2 != null) {
        var left = new TaskCompletionSource<bool>();
        view.CoreWebView2.NavigationCompleted += (s, a) => left.TrySetResult(true);
        view.CoreWebView2.Navigate("about:blank");
        await Task.WhenAny(left.Task, Task.Delay(1500));
        await Task.Delay(150);
      }
    } catch { }
    await Task.Run(() => StopServer(4000));
    done = true;
    Close();
  }

  void StopServer(int ms) {
    try {
      if (server != null)
        server.Stop(ms);
    } catch { }
  }

  void Keys_(object sender, KeyEventArgs e) {
    if (e.KeyCode != Keys.F11)
      return;
    e.Handled = true;
    full = !full;
    if (full) {
      before = WindowState;
      bounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
      WindowState = FormWindowState.Normal;
      FormBorderStyle = FormBorderStyle.None;
      Bounds = Screen.FromControl(this).Bounds;
    } else {
      FormBorderStyle = FormBorderStyle.Sizable;
      Bounds = bounds;
      WindowState = before;
    }
  }

  void Front() {
    if (closing)
      return;
    if (WindowState == FormWindowState.Minimized)
      WindowState = FormWindowState.Normal;
    Show();
    Activate();
    SetForegroundWindow(Handle);
  }

  // Size and position from last time, if that is still on a screen.
  void Restore() {
    var a = Screen.PrimaryScreen.WorkingArea;
    Size = new Size(a.Width * 85 / 100, a.Height * 85 / 100);
    StartPosition = FormStartPosition.CenterScreen;
    try {
      var n = File.ReadAllText(place).Split(' ').Select(int.Parse).ToArray();
      var r = new Rectangle(n[0], n[1], n[2], n[3]);
      if (!Screen.AllScreens.Any(s => {
            var i = Rectangle.Intersect(s.WorkingArea, r);
            return i.Width > 200 && i.Height > 100;
          }))
        return;
      StartPosition = FormStartPosition.Manual;
      Bounds = r;
      if (n[4] == 1)
        WindowState = FormWindowState.Maximized;
    } catch { }
  }

  void Remember() {
    var r = full ? bounds : WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
    var max = (full ? before : WindowState) == FormWindowState.Maximized;
    try {
      File.WriteAllText(place, string.Join(" ", new[] { r.X, r.Y, r.Width, r.Height, max ? 1 : 0 }));
    } catch { }
  }

  // The page sends its background and text colour as "r,g,b r,g,b" for the title bar.
  void Caption(string colours) {
    try {
      var c = colours.Split(' ').Select(x => x.Split(',').Select(int.Parse).ToArray()).ToArray();
      int back = c[0][0] | c[0][1] << 8 | c[0][2] << 16, text = c[1][0] | c[1][1] << 8 | c[1][2] << 16,
          dark = c[0].Sum() < 384 ? 1 : 0;
      DwmSetWindowAttribute(Handle, 20, ref dark, 4);
      DwmSetWindowAttribute(Handle, 35, ref back, 4);
      DwmSetWindowAttribute(Handle, 36, ref text, 4);
      BackColor = view.DefaultBackgroundColor = Color.FromArgb(c[0][0], c[0][1], c[0][2]);
    } catch { }
  }

  [DllImport("dwmapi.dll")]
  static extern int DwmSetWindowAttribute(IntPtr window, int what, ref int value, int size);
  [DllImport("user32.dll")]
  static extern bool SetForegroundWindow(IntPtr window);
}
