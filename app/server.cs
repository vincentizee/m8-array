// The page's own server, inside the program: its files, the songs (read only), the .m8a files and the M8.
// Only this computer can reach it.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

class Server {
  readonly string root, pages, songs, name;
  readonly TcpListener listener;
  readonly Library library;
  readonly Link link = new Link();
  public readonly int Port;
  // port: the one to use if it is free, so that the page keeps its settings.
  public Server(string root, string pages, string name, int port) {
    this.root = Path.GetFullPath(root).TrimEnd('\\');
    this.pages = Path.GetFullPath(pages).TrimEnd('\\');
    this.name = name;
    songs = Path.Combine(this.root, "Songs");
    Directory.CreateDirectory(songs);
    library = new Library(songs, Path.Combine(this.root, "Learned"));
    foreach (var p in new[] { port, 0 }) {
      var l = new TcpListener(IPAddress.Loopback, p) { ExclusiveAddressUse = true };
      try {
        l.Start();
        listener = l;
        Port = ((IPEndPoint)l.LocalEndpoint).Port;
        break;
      } catch (SocketException) { }
    }
    if (listener == null)
      throw new Exception("No free network port.");
    Run(() => {
      while (true) {
        var c = listener.AcceptTcpClient();
        Run(() => { using (c) Serve(c); });
      }
    });
  }

  // Lets go of the M8 first: its buttons up, its display off.
  public void Stop(int ms) {
    link.Release().Wait(ms);
    try {
      listener.Stop();
    } catch { }
  }

  static void Run(Action work) {
    new Thread(() => {
      try {
        work();
      } catch {
        // the page went away
      }
    }, 256 * 1024) { IsBackground = true }.Start();
  }

  class Ask {
    public string Method, Path, Query;
    public readonly Dictionary<string, string> Heads =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    public string Head(string k) {
      string v;
      return Heads.TryGetValue(k, out v) ? v : "";
    }
  }

  class Answer {
    public int Code = 200;
    public string Type = "text/plain", Policy;
    public byte[] Body = new byte[0];
  }

  static Answer Say(int code, string text) {
    return new Answer { Code = code, Body = Encoding.UTF8.GetBytes(text) };
  }

  static Answer Give(object v) {
    return new Answer { Type = "application/json", Body = Encoding.UTF8.GetBytes(Json.Write(v)) };
  }

  static readonly Answer Done = Say(204, "");

  void Serve(TcpClient c) {
    c.NoDelay = true;
    var s = c.GetStream();
    var inp = new BufferedStream(s, 16384);
    while (true) {
      var line = Line(inp);
      if (line == null)
        return;
      var first = line.Split(' ');
      if (first.Length != 3 || !first[2].StartsWith("HTTP/1."))
        return;
      var q = new Ask { Method = first[0] };
      var mark = first[1].IndexOf('?');
      q.Path = mark < 0 ? first[1] : first[1].Substring(0, mark);
      q.Query = mark < 0 ? "" : first[1].Substring(mark + 1);
      for (int n = 0;; n++) {
        line = Line(inp);
        if (line == null || n > 200)
          return;
        if (line == "")
          break;
        var i = line.IndexOf(':');
        if (i > 0)
          q.Heads[line.Substring(0, i).Trim()] = line.Substring(i + 1).Trim();
      }
      // Only pages served from here may reach the songs or the M8.
      var host = Regex.Replace(q.Head("Host"), ":[0-9]+$", "");
      var site = q.Head("Sec-Fetch-Site");
      var ours = (host == "localhost" || host == "127.0.0.1") &&
                 (site == "" || site == "same-origin" || site == "none");
      long size;
      if (!long.TryParse(q.Head("Content-Length") == "" ? "0" : q.Head("Content-Length"), out size) ||
          size < 0 || q.Head("Transfer-Encoding") != "" ||
          size > (!ours ? 0 : q.Path == "/api/log" ? 100000000 : 8000000)) {
        Send(s, Say(ours ? 413 : 403, "forbidden"), false);
        return;
      }
      if (ours && q.Path == "/api/live") {
        Live(s);
        return;
      }
      var body = new byte[size];
      for (int at = 0; at < size;) {
        var n = inp.Read(body, at, (int)size - at);
        if (n <= 0)
          return;
        at += n;
      }
      Answer a;
      if (!ours)
        a = Say(403, "forbidden");
      else
        try {
          a = Reply(q, body);
        } catch (Exception e) {
          a = Say(500, e.Message);
        }
      Send(s, a, true);
    }
  }

  static string Line(Stream s) { // ends with \r\n; null at the end
    var b = new StringBuilder();
    while (true) {
      var c = s.ReadByte();
      if (c < 0 || b.Length > 32768)
        return null;
      if (c == '\n')
        return b.ToString().TrimEnd('\r');
      b.Append((char)c);
    }
  }

  static void Send(Stream s, Answer a, bool more) {
    var head = "HTTP/1.1 " + a.Code + " " + (HttpStatusCode)a.Code + "\r\nContent-Type: " + a.Type +
               "\r\nCache-Control: no-store\r\n" +
               (a.Policy == null ? "" : "Content-Security-Policy: " + a.Policy + "\r\n") +
               (a.Code == 204 ? "" : "Content-Length: " + a.Body.Length + "\r\n") +
               (more ? "" : "Connection: close\r\n") + "\r\n";
    var all = Encoding.ASCII.GetBytes(head).Concat(a.Code == 204 ? new byte[0] : a.Body).ToArray();
    s.Write(all, 0, all.Length);
  }

  void Live(NetworkStream s) { // what the M8 sends, for as long as the page is connected
    var head =
        Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: " +
                                "no-store\r\nConnection: close\r\n\r\n");
    s.Write(head, 0, head.Length);
    s.WriteTimeout = 10000;
    var me = new Link.Client(s);
    link.Attach(me);
    try {
      var b = new byte[64];
      while (s.Read(b, 0, b.Length) > 0) { }
    } catch { } finally {
      link.Detach(me);
    }
  }

  static string Decode(string t, bool plus) {
    var b = new MemoryStream();
    if (plus)
      t = t.Replace('+', ' ');
    for (int i = 0; i < t.Length; i++) {
      byte v;
      if (t[i] == '%' && i + 2 < t.Length &&
          byte.TryParse(t.Substring(i + 1, 2), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture,
                        out v)) {
        b.WriteByte(v);
        i += 2;
      } else {
        var c = Encoding.UTF8.GetBytes(t.Substring(i, 1));
        b.Write(c, 0, c.Length);
      }
    }
    return Encoding.UTF8.GetString(b.ToArray());
  }

  static string Part(string query, string k) {
    foreach (var p in query.Split('&')) {
      var i = p.IndexOf('=');
      if (Decode(i < 0 ? p : p.Substring(0, i), true) == k)
        return i < 0 ? "" : Decode(p.Substring(i + 1), true);
    }
    return "";
  }

  static int Number(string query, string k) {
    int n;
    return int.TryParse(Part(query, k), NumberStyles.None, CultureInfo.InvariantCulture, out n) ? n : -1;
  }

  static string Inside(string folder, string rel) {
    if (rel.IndexOf(':') >= 0)
      return null;
    var p = Path.GetFullPath(Path.Combine(folder, rel.Replace('/', '\\').TrimStart('\\')));
    return p.StartsWith(folder + "\\", StringComparison.OrdinalIgnoreCase) ? p : null;
  }

  Answer Reply(Ask q, byte[] body) {
    var post = q.Method == "POST";
    Func<string, string> part = k => Part(q.Query, k);
    Func<string, int> number = k => Number(q.Query, k);
    Func<object> sent = () => Json.Parse(Encoding.UTF8.GetString(body));
    switch (post ? q.Path : "GET " + q.Path) {
    case "/api/buttons": {
      var m = number("mask");
      return m < 0 || m > 255 ? Say(400, "bad mask") : link.Send(0x43, (byte)m) ? Done : Say(409, "");
    }
    case "/api/note": {
      int n = number("n"), v = number("v");
      return n < 0 || n > 127 && n != 255 || v < 0 || v > 127 ? Say(400, "bad note")
          : link.Note((byte)n, (byte)v) ? Done
          : Say(409, "");
    }
    case "/api/cue": {
      int ch = number("ch"), row = number("row");
      if (ch < 1 || ch > 16 || row < 0 || row > 127)
        return Say(400, "bad cue");
      var wrong = link.Cue(ch, row, part("on") == "1");
      return wrong == "" ? Done : Say(409, wrong);
    }
    case "/api/redraw":
      link.Redraw();
      return Done;
    case "/api/log":
      return Give(new Obj().Set("file", "Logs\\" + Log((Obj)sent())));
    }
    if (q.Path.StartsWith("/api/"))
      lock (library) switch (post ? q.Path : "GET " + q.Path) {
      case "/api/songs":
      case "GET /api/songs":
        return Give(new Obj()
                        .Set("files", library.Sorted().Select(f => (object)f).ToList())
                        .Set("learned", library.About()));
      case "/api/match":
        return Give(library.Match((Obj)sent()));
      case "/api/pin":
        library.Pin((Obj)sent());
        return Done;
      case "/api/back":
        return Give(library.Back(part("id"), null));
      case "/api/keep":
        library.Keep(part("id"));
        return Done;
      case "/api/rename":
        return Give(library.Rename(part("id"), ((Obj)sent())["name"]));
      case "GET /api/leftovers":
        return Give(library.Leftovers(part("id")));
      case "/api/leftovers":
        library.Remove(part("id"), sent());
        return Done;
      case "GET /api/learned": {
        var d = library.Raw(part("id"));
        return d == null ? Say(404, "not found") : Give(d);
      }
      case "/api/learned":
        library.Add(part("id"), (Obj)sent());
        return Done;
      case "/api/song":
      case "GET /api/song": {
        var f = Inside(songs, part("f"));
        return f == null || !f.EndsWith(".m8s", StringComparison.OrdinalIgnoreCase)
                   ? Say(400, "bad path")
                   : new Answer { Type = "application/octet-stream", Body = File.ReadAllBytes(f) };
      }
      }
    var p = Inside(pages, q.Path == "/" ? "index.html" : Decode(q.Path, false));
    if (p == null || !File.Exists(p))
      return Say(404, "not found");
    var a = new Answer {
      Body = File.ReadAllBytes(p),
      Type = p.EndsWith(".html") ? "text/html; charset=utf-8"
          : p.EndsWith(".js") ? "text/javascript; charset=utf-8"
          : "application/octet-stream"
    };
    if (p.EndsWith(".html"))
      a.Policy = OnlyOurs;
    return a;
  }

  // The page may run only its own scripts and talk only to this server, so nothing hidden in a file can run
  // or send anything out.
  const string OnlyOurs = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; " +
                          "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

  string Log(Obj sent) { // the debug console's file. BUILD tells which version of the app wrote it
    var song = sent["song"] as string;
    var kind = Regex.Replace(string.IsNullOrEmpty(song) ? "no song" : song, "[^A-Za-z0-9_ !#$&'()+=@-]", "_");
    var dir = Path.Combine(root, "Logs");
    var file = DateTime.Now.ToString("yyyy-MM-dd HH.mm.ss ", CultureInfo.InvariantCulture) +
               (kind.Length > 40 ? kind.Substring(0, 40) : kind).Trim() + ".txt";
    string build;
    using (var h = SHA256.Create()) {
      var all = new MemoryStream();
      foreach (var f in Directory.GetFiles(pages)
                   .OrderBy(x => x, StringComparer.Ordinal)
                   .Concat(new[] { System.Reflection.Assembly.GetExecutingAssembly().Location })) {
        var b = File.ReadAllBytes(f);
        all.Write(b, 0, b.Length);
      }
      all.Position = 0;
      build = string.Concat(h.ComputeHash(all).Take(5).Select(x => x.ToString("x2")));
    }
    var text = (string)sent["text"];
    var at = text.IndexOf("BUILD", StringComparison.Ordinal);
    if (at >= 0)
      text = text.Substring(0, at) + build + " (" + name + ")" + text.Substring(at + 5);
    Directory.CreateDirectory(dir);
    File.WriteAllBytes(Path.Combine(dir, file), Encoding.UTF8.GetBytes(text.Replace("\n", "\r\n")));
    return file;
  }
}
