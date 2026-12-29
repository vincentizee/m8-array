// The M8 on USB. Only ever writes the same bytes m8c does: E/R/D (display on, redraw, off), C (button state)
// and K (a note).
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

class Link {
  public class Client { // a page that is listening
    readonly Stream to;
    public Client(Stream s) { to = s; }
    public void Send(string kind, string json) {
      var b = Encoding.UTF8.GetBytes("event: " + kind + "\ndata: " + json + "\n\n");
      lock (this) try { to.Write(b, 0, b.Length); } catch {
        // it is going away
      }
    }
  }

  // The M8 only acts on the first command in a USB packet, so commands go out one at a time with a gap.
  const int Gap = 10;
  class M8 {
    public Port Port;
    public string Name;
    public volatile bool Closing;
    public bool Sounding;
    // '' or what went wrong
    public readonly TaskCompletionSource<string> Ready = new TaskCompletionSource<string>();
    public readonly TaskCompletionSource<bool> Closed = new TaskCompletionSource<bool>();
    public readonly BlockingCollection<KeyValuePair<byte[], TaskCompletionSource<bool>>> Queue =
        new BlockingCollection<KeyValuePair<byte[], TaskCompletionSource<bool>>>();
    public Task Write(params byte[] b) {
      var t = new TaskCompletionSource<bool>();
      try {
        Queue.Add(new KeyValuePair<byte[], TaskCompletionSource<bool>>(b, t));
      } catch (InvalidOperationException) {
        t.TrySetResult(false);
      }
      return t.Task;
    }
  }

  readonly object one = new object();
  readonly HashSet<Client> clients = new HashSet<Client>();
  M8 m8;

  static void Run(Action work) {
    new Thread(() => {
      try {
        work();
      } catch { }
    }, 256 * 1024) { IsBackground = true }.Start();
  }

  void Tell(string kind, string json) {
    Client[] all;
    lock (one) {
      all = new Client[clients.Count];
      clients.CopyTo(all);
    }
    foreach (var c in all)
      c.Send(kind, json);
  }

  void Status(string k, string v) { Tell("status", Json.Write(new Obj().Set(k, v))); }

  public void Attach(Client c) {
    lock (one) clients.Add(c);
    Run(() => {
      M8 old;
      lock (one) old = m8;
      if (old != null && old.Closing)
        old.Closed.Task.Wait();
      M8 me;
      lock (one) {
        if (!clients.Contains(c))
          return;
        me = m8;
        if (me == null) {
          me = m8 = new M8();
          var it = me;
          Run(() => Open(it));
        }
      }
      var wrong = me.Ready.Task.Result;
      if (wrong != "") {
        Status("error", wrong);
        return;
      }
      lock (one) if (me.Closing || !clients.Contains(c)) return;
      Status("connected", me.Name);
      me.Write(0x52);
    });
  }

  public void Detach(Client c) {
    bool last;
    lock (one) last = clients.Remove(c) && clients.Count == 0;
    if (last)
      Release();
  }

  void Gone(M8 me) {
    lock (one) if (m8 == me) m8 = null;
    me.Closed.TrySetResult(true);
  }

  void Open(M8 me) {
    try {
      me.Name = Find();
      if (me.Name == null)
        throw new Exception("No M8 found. Is it plugged in?");
      try {
        me.Port = new Port(me.Name);
      } catch {
        throw new Exception("Could not open " + me.Name + ". Is m8c or another m8-array still open?");
      }
    } catch (Exception e) {
      Gone(me);
      me.Ready.TrySetResult(e.Message);
      return;
    }
    var lost = false;
    Run(() => { // everything the M8 sends goes on to the page, as much at a time as there is
      var b = new byte[65536];
      int n;
      while ((n = me.Port.Read(b)) >= 0)
        if (n > 0 && !me.Closing)
          Tell("data", "\"" + Convert.ToBase64String(b, 0, n) + "\"");
      if (me.Closing)
        return;
      lost = true;
      me.Closing = true;
      me.Queue.CompleteAdding();
    });
    // no buttons down: a program that was cut off could not let go of them
    Run(() => {
      me.Write(0x43, 0);
      me.Write(0x45).Wait();
      Thread.Sleep(500);
      me.Ready.TrySetResult("");
    });
    foreach (var w in me.Queue.GetConsumingEnumerable()) {
      if (!me.Closing) {
        me.Port.Write(w.Key);
        Thread.Sleep(Gap);
      }
      w.Value.TrySetResult(true);
    }
    if (!lost) { // its buttons up and its display off
      if (me.Sounding) {
        me.Port.Write(new byte[] { 0x4B, 0xFF });
        Thread.Sleep(2 * Gap);
      }
      me.Port.Write(new byte[] { 0x43, 0 });
      Thread.Sleep(30);
      me.Port.Write(new byte[] { 0x44 });
      Thread.Sleep(100);
    }
    me.Port.Close();
    Gone(me);
    me.Ready.TrySetResult("M8 disconnected");
    if (lost)
      Status("error", "M8 disconnected");
  }

  public Task Release() {
    M8 me;
    lock (one) {
      me = m8;
      if (me == null)
        return Task.FromResult(true);
      me.Closing = true;
    }
    try {
      me.Queue.CompleteAdding();
    } catch (ObjectDisposedException) { }
    return me.Closed.Task;
  }

  M8 Now {
    get { lock (one) return m8 != null && m8.Port != null && !m8.Closing ? m8 : null; }
  }

  // Comes back once the M8 has had time to take it, which also paces whoever is sending.
  public bool Send(params byte[] b) {
    var me = Now;
    if (me == null)
      return false;
    me.Write(b).Wait();
    return true;
  }

  // A note, as m8c's keyjazz sends it. The M8 puts it in the phrase when its cursor is in the note column.
  // 255 lets it go.
  public bool Note(byte n, byte velocity) {
    var me = Now;
    if (me == null)
      return false;
    me.Sounding = n != 0xFF;
    me.Write(me.Sounding ? new byte[] { 0x4B, n, velocity } : new byte[] { 0x4B, 0xFF }).Wait();
    return true;
  }

  public void Redraw() {
    var me = Now;
    if (me != null)
      me.Write(0x52);
  }

  // A note on over MIDI. On the song's cue channel it starts that song row on all tracks, whatever the M8 is
  // showing; letting it go stops the song.
  public string Cue(int channel, int row, bool on) {
    return Now == null ? "M8 is not connected"
        : Midi.Send((on ? 0x90 : 0x80) | channel - 1, row, on ? 0x7F : 0);
  }

  static string Find() {
    using (var all = new ManagementObjectSearcher(
               "SELECT Name, PNPDeviceID FROM Win32_PnPEntity WHERE PNPDeviceID LIKE " +
               "'USB%VID[_]16C0&PID[_]048%'")) foreach (var o in all.Get()) using (o) {
      var m = Regex.Match(o["Name"] as string ?? "", "\\((COM[0-9]+)\\)");
      if (m.Success && Regex.IsMatch((string)o["PNPDeviceID"], "PID_048[AB]", RegexOptions.IgnoreCase))
        return m.Groups[1].Value;
    }
    return null;
  }

  static class Midi {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    struct Caps {
      public ushort mid, pid;
      public uint ver;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
      public string name;
      public ushort tech, voices, notes, mask;
      public uint support;
    }

    [DllImport("winmm.dll")]
    static extern uint midiOutGetNumDevs();
    [DllImport("winmm.dll", CharSet = CharSet.Auto)]
    static extern uint midiOutGetDevCaps(UIntPtr id, ref Caps c, uint size);
    [DllImport("winmm.dll")]
    static extern uint midiOutOpen(out IntPtr h, uint id, IntPtr cb, IntPtr inst, uint flags);
    [DllImport("winmm.dll")]
    static extern uint midiOutShortMsg(IntPtr h, uint msg);
    [DllImport("winmm.dll")]
    static extern uint midiOutClose(IntPtr h);
    static readonly object one = new object();
    // The port is open only while a message goes out: Windows may let just one program at a time have it.
    public static string Send(int a, int b, int c) {
      lock (one) for (uint i = 0, n = midiOutGetNumDevs(); i < n; i++) {
        var caps = new Caps();
        midiOutGetDevCaps((UIntPtr)i, ref caps, (uint)Marshal.SizeOf(typeof(Caps)));
        if (!Regex.IsMatch(caps.name ?? "", "\\bM8\\b"))
          continue;
        IntPtr h;
        if (midiOutOpen(out h, i, IntPtr.Zero, IntPtr.Zero, 0) != 0)
          return "Another program is using the M8 over MIDI";
        var r = midiOutShortMsg(h, (uint)(a | b << 8 | c << 16));
        midiOutClose(h);
        return r == 0 ? "" : "MIDI error " + r;
      }
      return "The M8 has no MIDI port here";
    }
  }
}

// A serial port, straight from Windows. .NET's own can take the whole program down when the plug is pulled.
class Port {
  [StructLayout(LayoutKind.Sequential)]
  struct Settings {
    public uint Size, Baud, Flags;
    public ushort Reserved, XonLim, XoffLim;
    public byte Bits, Parity, Stop, Xon, Xoff, Error, Eof, Evt;
    public ushort Reserved1;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct Timeouts {
    public uint ReadInterval, ReadMultiplier, ReadConstant, WriteMultiplier, WriteConstant;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sec, uint how, uint flags,
                                  IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetCommState(IntPtr h, ref Settings s);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetCommState(IntPtr h, ref Settings s);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetCommTimeouts(IntPtr h, ref Timeouts t);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetupComm(IntPtr h, uint into, uint outOf);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool ReadFile(IntPtr h, IntPtr b, int n, IntPtr done, IntPtr o);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool WriteFile(IntPtr h, IntPtr b, int n, IntPtr done, IntPtr o);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetOverlappedResult(IntPtr h, IntPtr o, out int n, bool wait);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CancelIoEx(IntPtr h, IntPtr o);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr h);
  const int Most = 65536;
  readonly string name;
  readonly IntPtr handle;
  readonly Lane into = new Lane(Most), outOf = new Lane(256);
  volatile bool closing;

  class Lane { // room for one read or write that Windows is busy with
    public readonly IntPtr Data, Over;
    public readonly ManualResetEvent Ready = new ManualResetEvent(false);
    public Lane(int size) {
      Data = Marshal.AllocHGlobal(size);
      Over = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(NativeOverlapped)));
    }

    public void Start() {
      Ready.Reset();
      Marshal.StructureToPtr(new NativeOverlapped { EventHandle = Ready.SafeWaitHandle.DangerousGetHandle() },
                             Over, false);
    }

    public void Free() {
      Marshal.FreeHGlobal(Data);
      Marshal.FreeHGlobal(Over);
      Ready.Dispose();
    }
  }

  public Port(string name) {
    this.name = name;
    handle = CreateFile("\\\\.\\" + name, 0xC0000000, 0, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
    if (handle == new IntPtr(-1))
      throw new IOException("in use");
    // 115200, 8 bits, no parity, 1 stop bit, DTR on
    var s = new Settings { Size = (uint)Marshal.SizeOf(typeof(Settings)) };
    // a read comes back as soon as there is anything, or after 2 seconds
    var t = new Timeouts { ReadInterval = uint.MaxValue, ReadMultiplier = uint.MaxValue, ReadConstant = 2000,
                           WriteConstant = 1000 };
    if (!GetCommState(handle, ref s)) {
      CloseHandle(handle);
      throw new IOException("not a serial port");
    }
    s.Baud = 115200;
    s.Flags = 0x11;
    s.Bits = 8;
    s.Parity = 0;
    s.Stop = 0;
    SetupComm(handle, 1 << 20, 4096);
    if (!SetCommState(handle, ref s) || !SetCommTimeouts(handle, ref t)) {
      CloseHandle(handle);
      throw new IOException("not a serial port");
    }
  }

  // How many bytes came in; -1 when the port is gone or closed.
  public int Read(byte[] b) {
    lock (into) {
      if (closing)
        return -1;
      into.Start();
      int n;
      if (!ReadFile(handle, into.Data, Math.Min(b.Length, Most), IntPtr.Zero, into.Over) &&
              Marshal.GetLastWin32Error() != 997 ||
          !GetOverlappedResult(handle, into.Over, out n, true))
        return -1;
      if (n == 0 && !There())
        return -1;
      Marshal.Copy(into.Data, b, 0, n);
      return n;
    }
  }

  // The M8 sends all the time. When nothing comes, see whether the port is still there, as not every
  // unplugging ends the read.
  bool There() {
    using (var k = Registry.LocalMachine.OpenSubKey("HARDWARE\\DEVICEMAP\\SERIALCOMM")) return k != null &&
        k.GetValueNames().Any(n => k.GetValue(n) as string == name);
  }

  public bool Write(byte[] b) {
    lock (outOf) {
      if (closing)
        return false;
      outOf.Start();
      Marshal.Copy(b, 0, outOf.Data, b.Length);
      int n;
      return (WriteFile(handle, outOf.Data, b.Length, IntPtr.Zero, outOf.Over) ||
              Marshal.GetLastWin32Error() == 997) &&
             GetOverlappedResult(handle, outOf.Over, out n, true) && n == b.Length;
    }
  }

  public void Close() {
    if (closing)
      return;
    closing = true;
    CancelIoEx(handle, IntPtr.Zero);
    lock (into) lock (outOf) {
      CloseHandle(handle);
      into.Free();
      outOf.Free();
    }
  }
}
