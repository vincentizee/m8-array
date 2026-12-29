// Recognises the song on the M8 among the .m8s backups (read only) and the .m8a files, and keeps the .m8a
// files. An .m8a is JSON: what the app has read off the M8 or seen change, on top of the backup it matched,
// if any. card: the file on the M8's card the song was last saved to or loaded from. since: how the parts
// that changed after that were then, null for what the app did not know. So when the M8 loads that file
// again, the .m8a can go back as well. doubt: the chains and phrases that can be different on the M8, until
// it shows them.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.VisualBasic.FileIO;
using List = System.Collections.Generic.List<object>;

class Library {
  const int Song = 0x2EE, Empty = 0xFF;
  static readonly string[] Parts = { "rows", "chains", "phrases", "grooves", "marks", "signs" };
  static readonly RegexOptions Any = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
  class Table {
    public double Time;
    public byte[] Rows;
  }

  readonly string songs, learned;
  // backup -> its song rows, so only new or changed files are read again
  readonly Dictionary<string, Table> tables = new Dictionary<string, Table>();
  public Library(string songs, string learned) {
    this.songs = songs;
    this.learned = learned;
  }

  static double Now() { return Math.Floor((DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds); }
  static List Of(object x) { return (List)x; }
  static bool True(object x) {
    return !(x == null || x is bool && !(bool)x || x is string && (string)x == "" ||
             x is double && ((double)x == 0 || double.IsNaN((double)x)));
  }

  static bool Whole(object x) { return x is double && Math.Floor((double)x) == (double)x; }
  static bool IsEmpty(object c) { return c is double && (double)c == Empty; }
  static bool Used(object rows) { return ((Obj)rows).Values.ToList().Any(r => Of(r).Any(c => !IsEmpty(c))); }
  static bool Sounds(object phrase) {
    return Of(phrase).Any(s => {
      if (s == null)
        throw new Exception("damaged");
      var l = s as List;
      return l == null || l.Count == 0 || l[0] as string != "---";
    });
  }

  static bool Alike(Obj a, Obj b, string k) { return a.Has(k) == b.Has(k) && Equals(a[k], b[k]); }

  // All files below Songs, the nearest first.
  List<string> Files() {
    var found = new List<string>();
    var next = new Queue<string>();
    next.Enqueue("");
    while (next.Count > 0) {
      var at = next.Dequeue();
      foreach (var e in Directory.GetFileSystemEntries(Path.Combine(songs, at)).Select(Path.GetFileName)) {
        var rel = at == "" ? e : at + "\\" + e;
        if (Regex.IsMatch(e, "\\.m8s$", Any))
          found.Add(rel.Replace('\\', '/'));
        if (Directory.Exists(Path.Combine(songs, rel)) && rel.Length < 1000)
          next.Enqueue(rel);
      }
    }
    return found;
  }

  List<string> Learned() {
    return Directory.Exists(learned) ? Directory.GetFileSystemEntries(learned)
                                           .Select(Path.GetFileName)
                                           .Where(f => Regex.IsMatch(f, "\\.m8a$", Any))
                                           .Select(f => f.Substring(0, f.Length - 4))
                                           .ToList()
                                     : new List<string>();
  }

  static bool IsBackup(string f) { return Regex.IsMatch(f, "(^|/)Backup/"); }
  static string Clean(object name) {
    return (name as string ?? "").Trim().ToUpperInvariant();
  }

  static string SongName(string f) {
    var n = Regex.Replace(f.Substring(f.LastIndexOf('/') + 1), "\\.m8s$", "", Any);
    n = Regex.Replace(n, "_[0-9]+h_[0-9]+m_[0-9]+s$", "");
    return Clean(n.Length > 12 ? n.Substring(0, 12) : n);
  }

  Table TableOf(string f) {
    var p = Path.Combine(songs, f.Replace('/', '\\'));
    var info = new FileInfo(p);
    if (!info.Exists)
      throw new FileNotFoundException(p);
    var time = (info.LastWriteTimeUtc - new DateTime(1970, 1, 1)).TotalMilliseconds;
    Table old;
    if (tables.TryGetValue(f, out old) && old.Time == time)
      return old;
    var b = new byte[2048];
    using (var s =
               new FileStream(p, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
      s.Position = Song;
      int n, at = 0;
      while (at < b.Length && (n = s.Read(b, at, b.Length - at)) > 0)
        at += n;
    }
    return tables[f] = new Table { Time = time, Rows = b };
  }

  string FileOf(string id) {
    if (string.IsNullOrEmpty(id))
      throw new Exception("bad name");
    var p = Path.Combine(learned, id + ".m8a");
    if (id.IndexOfAny(new[] { '\\', '/', ':' }) >= 0 || Path.GetDirectoryName(p) != learned)
      throw new Exception("bad name");
    return p;
  }

  public object Raw(string id) {
    var p = FileOf(id);
    return File.Exists(p) ? Json.Parse(Encoding.UTF8.GetString(File.ReadAllBytes(p))) : null;
  }

  Obj Read(string id) { return (Obj)Raw(id); }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool MoveFileEx(string from, string to, int flags);
  static void Move(string from, string to) {
    if (!MoveFileEx(from, to, 1))
      throw new IOException("Could not write " + Path.GetFileName(to), Marshal.GetHRForLastWin32Error());
  }

  void Write(string id, Obj data) { // in one step, so a crash never leaves half a file
    Directory.CreateDirectory(learned);
    var p = FileOf(id);
    File.WriteAllBytes(p + ".tmp", new UTF8Encoding(false).GetBytes(Json.Write(data)));
    Move(p + ".tmp", p);
  }

  // One spare copy, NAME.m8a.old, from before many notes change at once. To go back: remove NAME.m8a and take
  // the .old off this one.
  public void Keep(string id) {
    var p = FileOf(id);
    if (File.Exists(p))
      File.Copy(p, p + ".old", true);
  }

  string FreeId(string name) {
    var start = Regex.Replace(name == "" ? "UNTITLED" : name, "[<>:\"/\\\\|?*%\\x00-\\x1f]",
                              c => "%" + ((int)c.Value[0]).ToString("x2"));
    if (Regex.IsMatch(start, "^(con|prn|aux|nul|com[0-9]|lpt[0-9])$", Any))
      start += "_";
    var id = start;
    for (int n = 2; File.Exists(FileOf(id)); n++)
      id = start + " (" + n + ")";
    return id;
  }

  // Share of the used cells on this Song page that agree; null when the page is empty on both sides.
  static double? Share(List page, Func<int, int, double> at) {
    int used = 0, same = 0;
    foreach (Obj p in page) {
      var row = (int)(double)p["row"];
      var chains = Of(p["chains"]);
      for (int t = 0; t < chains.Count; t++) {
        double c = (double)chains[t], o = at(row, t);
        if (c != Empty || o != Empty) {
          used++;
          if (c == o)
            same++;
        }
      }
    }
    return used > 0 ? (double?)((double)same / used) : null;
  }

  static double Cell(object row, int t, Table below, int r) {
    var l = (List)row;
    if (l != null && t < l.Count && l[t] != null)
      return (double)l[t];
    return below != null && r * 8 + t < below.Rows.Length ? below.Rows[r * 8 + t] : Empty;
  }

  // Back to the last save or load. file: what the M8 has loaded now, null when it did not. sure: that is the
  // file the .m8a goes back to. back: what changed.
  public Obj Back(string id, string file) {
    var d = Read(id);
    if (d == null)
      throw new Exception("unknown song");
    var was = (Obj)d["since"] ?? new Obj();
    var list = Parts.SelectMany(k => ((Obj)was[k] ?? new Obj()).Keys.Select(n => (object)(k + n))).ToList();
    var known = d.Has("card");
    var card = d["card"];
    var sure = file == null || True(card) && (string)card == file;
    if (list.Count > 0)
      Keep(id);
    foreach (var k in Parts) {
      var w = (Obj)was[k];
      if (w == null)
        continue;
      foreach (var n in w.Keys)
        if (w[n] == null) {
          if (d[k] != null)
            ((Obj)d[k]).Remove(n);
        } else {
          if (d[k] == null)
            d[k] = new Obj();
          ((Obj)d[k])[n] = w[n];
        }
    }
    Func<object, string, bool> inWas = (n, k) => was[k] != null && ((Obj)was[k]).Has(Json.Write(n));
    if (d["guess"] != null)
      d["guess"] = Of(d["guess"]).Where(c => !inWas(c, "chains")).ToList();
    if (d["guess"] == null || Of(d["guess"]).Count == 0)
      d.Remove("guess");
    // how those were then is certain
    if (d["doubt"] != null)
      foreach (var k in new[] { "chains", "phrases" })
        ((Obj)d["doubt"]) [k] = Of(((Obj)d["doubt"])[k] ?? new List()).Where(n => !inWas(n, k)).ToList();
    d.Remove("since");
    d.Remove("dirty");
    if (file != null)
      d["card"] = file == "" ? null : file;
    if (list.Count > 0 || file != null) {
      d["saved"] = Now();
      Write(id, d);
    }
    var r = new Obj().Set("back", list).Set("sure", sure);
    if (known)
      r["was"] = card;
    return r;
  }

  // -> { id, name, base }: which .m8a to use (made if needed) and the backup under it.
  // loaded: the M8 has just loaded this file, or '' when it is not certain which. Then the .m8a goes back to
  // its last save as well.
  public Obj Match(Obj song) {
    var who = Find(song);
    var loaded = song["loaded"] as string;
    return loaded != null ? who.Take(Back((string)who["id"], loaded)) : who;
  }

  class Fit {
    public string File, Id;
    public Obj D;
    public object Name;
    public double Time;
    public double? Like;
    public double[] Rank;
  }

  Obj Find(Obj song) {
    var name = Clean(song["name"]);
    var rows = (List)song["rows"];
    if (name != "")
      foreach (var id in Learned()) {
        Obj d;
        try {
          d = Read(id);
        } catch {
          continue;
        }
        if (d != null && True(d["pinned"]) && d["name"] as string == name)
          return new Obj().Set("id", id).Set("name", name).Same("base", d).Set("pinned", true);
      }
    var all = new List<Fit>();
    foreach (var f in Files())
      try {
        var t = TableOf(f);
        all.Add(new Fit { File = f, Name = SongName(f), Time = t.Time,
                          Like = Share(rows, (r, k) => t.Rows[r * 8 + k]) });
      } catch {
        // unreadable file
      }
    foreach (var id in Learned())
      try {
        var d = Read(id);
        var b = d["base"] as string;
        var below = !string.IsNullOrEmpty(b) && all.Any(x => x.File == b) ? TableOf(b) : null;
        var have = (Obj)d["rows"];
        var was = d["since"] == null ? null : (Obj)((Obj)d["since"])["rows"];
        Func<Func<string, object>, double?> like = row =>
            Share(rows, (r, k) => Cell(row(r.ToString()), k, below, r));
        // the M8 can be back at the last save
        if (have == null)
          throw new Exception("no rows");
        var now = like(r => have[r]);
        var then = was != null ? like(r => was.Has(r) ? was[r] : have[r]) : now;
        all.Add(new Fit {
          Id = id, D = d, Name = d["name"],
          Time = d["saved"] is double ? (double)d["saved"] : double.NaN,
          Like = now == null || then == null
            ? null
            : (double?)Math.Max(now.Value, then.Value)
        });
      } catch {
        // damaged file: leave it alone
      }
    // The same name needs only a family resemblance, as the song may have been edited since; another name
    // must match closely.
    var fits = all.Where(x => {
      var same = x.Name as string == name;
      return x.Like == null
        ? same && (name != "" || x.Id != null)
        : x.Like >= (name != "" && same ? .4 : .9);
    }).ToList();
    foreach (var x in fits)
      x.Rank = new[] { x.Name as string == name ? 1 : 0,
                       Math.Floor((x.Like ?? 0) * 20 + .5),
                       x.Id != null ? 1 : 0,
                       x.File != null && IsBackup(x.File) ? 0 : 1,
                       x.Like ?? 0,
                       x.D != null ? ((Obj)x.D["phrases"]).Count : 0,
                       x.Time };
    fits = fits.OrderBy(x => x, Comparer<Fit>.Create((a, b) => {
                 for (int i = 0; i < a.Rank.Length; i++)
                   if (a.Rank[i] != b.Rank[i]) {
                     var by = b.Rank[i] - a.Rank[i];
                     return by > 0 ? 1 : by < 0 ? -1 : 0;
                   }
                 return 0;
               }))
               .ToList();
    var best = fits.FirstOrDefault();
    if (best != null && best.Id != null && best.Name as string == name)
      return new Obj().Set("id", best.Id).Set("name", name).Same("base", best.D);
    var data = new Obj()
                   .Set("app", "m8-array")
                   .Set("version", 1.0)
                   .Set("name", name)
                   .Set("base", best == null ? null : (object)best.File ?? best.D["base"])
                   .Set("saved", Now())
                   .Set("rows", new Obj())
                   .Set("chains", new Obj())
                   .Set("phrases", new Obj())
                   .Set("grooves", new Obj());
    // the song was renamed: carry over what is known
    if (best != null && best.Id != null)
      foreach (var k in Parts)
        data.Set(k, best.D[k] ?? new Obj()).Same("guess", best.D).Same("doubt", best.D);
    // A backup fits better than what was learned under this name, so the M8 went back to it. Keep the old one
    // aside.
    var stale =
        fits.FirstOrDefault(x => x.Id != null && x.Name as string == name && !x.Id.Contains(" until "));
    if (stale != null)
      Move(FileOf(stale.Id),
           FileOf(FreeId(
               name + " until " +
               DateTime.UtcNow.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture))));
    var to = FreeId(name);
    Write(to, data);
    return new Obj().Set("id", to).Set("name", name).Set("base", data["base"]);
  }

  // The song got another name on the M8. The old name may still be on its card, so that file stays, unless
  // the song had no name. Going back to an earlier name takes up that file again, with a spare copy of how it
  // was.
  public Obj Rename(string id, object newName) {
    var name = Clean(newName);
    var from = Read(id);
    if (from == null)
      throw new Exception("unknown song");
    if (from["name"] as string == name)
      return new Obj().Set("id", id).Set("name", name).Same("base", from).Same("pinned", from);
    var have = (Obj)from["rows"];
    if (have == null)
      throw new Exception("damaged file");
    var all = Enumerable.Range(0, 256)
                  .Select(r => (object) new Obj()
                                   .Set("row", (double)r)
                                   .Set("chains", have[r.ToString()] ??
                                                      Enumerable.Repeat((object)(double)Empty, 8).ToList()))
                  .ToList();
    var back = name == "" ? null : Learned().FirstOrDefault(x => {
      try {
        var d = Read(x);
        return x != id && d["name"] as string == name && Alike(d, from, "base") &&
               Share(all, (r, k) => Cell(((Obj)d["rows"])[r.ToString()], k, null, r)) >= .9;
      } catch {
        return false;
      }
    });
    if (back != null)
      Keep(back);
    var to = back ?? FreeId(name);
    var data = new Obj()
                   .Take(from)
                   .Set("name", name)
                   .Set("saved", Now())
                   .Set("pinned", back == null ? (object) false : Read(back)["pinned"]);
    if (!True(data["pinned"]))
      data.Remove("pinned");
    Write(to, data);
    if (!True(from["name"]))
      File.Delete(FileOf(id));
    return new Obj().Set("id", to).Set("name", name).Same("base", data).Same("pinned", data);
  }

  // The user's own choice for a song name: a backup (file) or an .m8a (id). It beats the automatic match
  // until released.
  public void Pin(Obj ask) {
    var name = Clean(ask["name"]);
    string file = ask["file"] as string, id = ask["id"] as string;
    if (name == "")
      throw new Exception("The song on the M8 has no name yet. Give it one on the Project screen first.");
    var from = string.IsNullOrEmpty(id) ? null : Read(id);
    if (!string.IsNullOrEmpty(id) ? from == null : !string.IsNullOrEmpty(file) && !Files().Contains(file))
      throw new Exception("That file is gone.");
    foreach (var other in Learned())
      try {
        var d = Read(other);
        if (d["name"] as string == name && True(d["pinned"])) {
          d.Remove("pinned");
          Write(other, d);
        }
      } catch {
        // damaged file
      }
    if (string.IsNullOrEmpty(id) && string.IsNullOrEmpty(file))
      return; // back to automatic
    if (from != null && from["name"] as string == name) {
      from["pinned"] = true;
      Write(id, from);
      return;
    }

    // A backup starts clean, and another song's .m8a is copied, so nothing already saved is overwritten.
    var data = new Obj()
                   .Set("app", "m8-array")
                   .Set("version", 1.0)
                   .Set("rows", new Obj())
                   .Set("chains", new Obj())
                   .Set("phrases", new Obj())
                   .Set("grooves", new Obj())
                   .Take(from)
                   .Set("name", name);
    if (file != null)
      data["base"] = file;
    else if (!from.Has("base"))
      data.Remove("base");
    data.Set("saved", Now()).Set("pinned", true);
    foreach (var k in new[] { "since", "card", "dirty" })
      data.Remove(k);
    Write(FreeId(name), data);
  }

  public void Add(string id, Obj delta) {
    var d = Read(id);
    if (d == null)
      throw new Exception("unknown song");
    if (True(delta["saved"])) {
      d.Remove("since");
      d.Remove("dirty");
      d["card"] = ((Obj)delta["saved"])["file"];
    }
    if (True(delta["dirty"]))
      d["dirty"] = delta["dirty"];
    if (delta.Has("card") && delta["card"] == null)
      d["card"] = null;
    if (True(delta["doubt"])) {
      var x = (Obj)delta["doubt"];
      d["doubt"] = x;
      if ((x["chains"] == null || Of(x["chains"]).Count == 0) &&
          (x["phrases"] == null || Of(x["phrases"]).Count == 0))
        d.Remove("doubt");
    }
    var before = (Obj)delta["since"];
    if (before != null)
      foreach (var k in Parts)
        if (before[k] != null) {
          if (d["since"] == null)
            d["since"] = new Obj();
          var s = (Obj)d["since"];
          if (s[k] == null)
            s[k] = new Obj();
          var was = ((Obj)s[k]).Take((Obj)before[k]);
          // false: the same again as it was
          foreach (var n in was.Keys)
            if (was[n] is bool && !(bool)was[n])
              was.Remove(n);
        }
    // null: not known after all
    foreach (var k in Parts) {
      if (d[k] == null)
        d[k] = new Obj();
      var o = ((Obj)d[k]).Take((Obj)delta[k]);
      foreach (var n in o.Keys)
        if (o[n] == null)
          o.Remove(n);
    }
    if (delta["guess"] is List)
      d["guess"] = Of(delta["guess"]).Where(Whole).ToList();
    if (d["guess"] == null || Of(d["guess"]).Count == 0)
      d.Remove("guess");
    if (Whole(delta["groove"]))
      d["groove"] = delta["groove"];
    if (delta.Has("start") && delta["start"] == null)
      d.Remove("start");
    else if (delta["start"] is List && Of(delta["start"]).Count == 2 && Of(delta["start"]).All(Whole))
      d["start"] = delta["start"];
    d["saved"] = Now();
    Write(id, d);
  }

  // For the list: when each was saved, and whether there is anything in it (a new, still empty song has
  // nothing to show).
  public List About() {
    var l = new List();
    foreach (var id in Learned())
      try {
        var d = Read(id);
        l.Add(new Obj()
                  .Set("id", id)
                  .Set("saved", d["saved"] ?? 0.0)
                  .Set("empty",
                       !True(d["base"]) && !Used(d["rows"]) && !((Obj)d["phrases"]).Values.Any(Sounds)));
      } catch {
        // damaged file
      }
    return l;
  }

  // Files the app has no more use for once `id` is the one for its song: others for a song of that name, and
  // those of songs without a name in which not one song row is known, so that they can never be matched to a
  // song again.
  public List Leftovers(string id) {
    var own = Read(id);
    var l = new List();
    if (own == null || !True(own["name"]))
      return l;
    foreach (var x in Learned())
      if (x != id)
        try {
          var d = Read(x);
          var notes = ((Obj)d["phrases"]).Values.Count(Sounds);
          if (Equals(d["name"], own["name"]) || !True(d["name"]) && !Used(d["rows"]))
            l.Add(new Obj().Set("id", x).Set("saved", d["saved"] ?? 0.0).Set("notes", (double)notes));
        } catch {
          // damaged file: leave it alone
        }
    return l;
  }

  // To the Recycle Bin, each with its spare copy. Only files that are leftovers next to `id`.
  public void Remove(string id, object ids) {
    var may = new HashSet<string>(Leftovers(id).Select(x => (string)((Obj)x)["id"]));
    var l = ids as List;
    if (l == null || l.Count == 0 || !l.All(x => x is string && may.Contains((string)x)))
      throw new Exception("These files have changed. Try again.");
    var files = l.SelectMany(x => new[] { FileOf((string)x), FileOf((string)x) + ".old" })
                    .Where(File.Exists)
                    .ToList();
    try {
      foreach (var f in files)
        FileSystem.DeleteFile(f, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
    } catch {
      // looked at below
    }
    if (files.Any(File.Exists))
      throw new Exception("Windows could not remove all of the files.");
  }

  public List<string> Sorted() {
    return Files().OrderBy(IsBackup).ThenBy(f => f, Comparer<string>.Create(ByName)).ToList();
  }

  // As a list of names is usually sorted: signs, digits, then letters, where capitals and accents only count
  // when all else is the same.
  const string Signs = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
  static int Weight(char c) {
    int s = Signs.IndexOf(c);
    return char.IsWhiteSpace(c) ? 1
        : s >= 0 ? 2 + s
        : c >= '0' && c <= '9' ? 100 + c
        : c < 128 ? 200 + char.ToLowerInvariant(c)
        : 1000 + char.ToLowerInvariant(c);
  }

  static int ByName(string a, string b) {
    Func<string, List<char>[]> split = t => {
      var l = new[] { new List<char>(), new List<char>() };
      foreach (var c in t.Replace("\u00df", "ss").Normalize(NormalizationForm.FormD))
        l[c >= 0x300 && c < 0x370 ? 1 : 0].Add(c);
      return l;
    };
    var x = split(a);
    var y = split(b);
    for (int i = 0; i < x[0].Count && i < y[0].Count; i++)
      if (Weight(x[0][i]) != Weight(y[0][i]))
        return Weight(x[0][i]) - Weight(y[0][i]);
    if (x[0].Count != y[0].Count)
      return x[0].Count - y[0].Count;
    var marks = string.CompareOrdinal(new string(x[1].ToArray()), new string(y[1].ToArray()));
    if (marks != 0)
      return marks;
    for (int i = 0; i < x[0].Count; i++)
      if (x[0][i] != y[0][i])
        return char.IsLower(x[0][i]) ? -1 : 1;
    return 0;
  }
}
