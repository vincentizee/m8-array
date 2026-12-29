// JSON as JavaScript reads and writes it, so that the .m8a files stay the same to the last byte.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

// Keys in JavaScript's order: whole numbers first, from low to high, then the others as they were added.
class Obj {
  readonly SortedDictionary<uint, object> numbers = new SortedDictionary<uint, object>();
  readonly Dictionary<string, object> others = new Dictionary<string, object>(StringComparer.Ordinal);
  readonly List<string> order = new List<string>();

  static bool Whole(string k, out uint n) {
    n = 0;
    if (k.Length == 0 || k.Length > 10 || k[0] == '0' && k.Length > 1)
      return false;
    ulong u = 0;
    foreach (var c in k) {
      if (c < '0' || c > '9')
        return false;
      u = u * 10 + (ulong)(c - '0');
    }
    if (u >= uint.MaxValue)
      return false;
    n = (uint)u;
    return true;
  }

  public object this[string k] { // null as well when it is not there: see Has
    get {
      uint n;
      object v;
      return (Whole(k, out n) ? numbers.TryGetValue(n, out v) : others.TryGetValue(k, out v)) ? v : null;
    }
    set {
      uint n;
      if (Whole(k, out n))
        numbers[n] = value;
      else {
        if (!others.ContainsKey(k))
          order.Add(k);
        others[k] = value;
      }
    }
  }

  public bool Has(string k) {
    uint n;
    return Whole(k, out n) ? numbers.ContainsKey(n) : others.ContainsKey(k);
  }

  public void Remove(string k) {
    uint n;
    if (Whole(k, out n))
      numbers.Remove(n);
    else if (others.Remove(k))
      order.Remove(k);
  }

  public int Count {
    get { return numbers.Count + order.Count; }
  }

  public List<string> Keys {
    get {
      var l = new List<string>(Count);
      foreach (var n in numbers.Keys)
        l.Add(n.ToString(CultureInfo.InvariantCulture));
      l.AddRange(order);
      return l;
    }
  }

  public IEnumerable<object> Values {
    get {
      foreach (var k in Keys)
        yield return this[k];
    }
  }

  // as Object.assign
  public Obj Take(Obj from) {
    if (from != null)
      foreach (var k in from.Keys)
        this[k] = from[k];
    return this;
  }

  public Obj Set(string k, object v) {
    this[k] = v;
    return this;
  }

  // stays away when it is away there
  public Obj Same(string k, Obj from) {
    if (from.Has(k))
      this[k] = from[k];
    return this;
  }
}

// Values: null, bool, double, string, List<object> or Obj.
class Json {
  readonly string s;
  int i;
  Json(string text) { s = text; }
  public static object Parse(string text) {
    var j = new Json(text);
    var v = j.Value(0);
    j.Space();
    if (j.i < text.Length)
      throw j.Bad();
    return v;
  }

  Exception Bad() { return new FormatException("Not valid JSON at position " + i); }
  void Space() {
    while (i < s.Length && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t'))
      i++;
  }
  char Next() {
    if (i >= s.Length)
      throw Bad();
    return s[i];
  }

  void Word(string w) {
    if (string.CompareOrdinal(s, i, w, 0, w.Length) != 0)
      throw Bad();
    i += w.Length;
  }

  object Value(int deep) {
    if (deep > 200)
      throw Bad();
    Space();
    switch (Next()) {
    case '{': {
      var o = new Obj();
      i++;
      Space();
      if (Next() == '}') {
        i++;
        return o;
      }
      while (true) {
        Space();
        if (Next() != '"')
          throw Bad();
        var k = Text();
        Space();
        if (Next() != ':')
          throw Bad();
        i++;
        o[k] = Value(deep + 1);
        Space();
        var c = Next();
        i++;
        if (c == '}')
          return o;
        if (c != ',')
          throw Bad();
      }
    }
    case '[': {
      var l = new List<object>();
      i++;
      Space();
      if (Next() == ']') {
        i++;
        return l;
      }
      while (true) {
        l.Add(Value(deep + 1));
        Space();
        var c = Next();
        i++;
        if (c == ']')
          return l;
        if (c != ',')
          throw Bad();
      }
    }
    case '"':
      return Text();
    case 't':
      Word("true");
      return true;
    case 'f':
      Word("false");
      return false;
    case 'n':
      Word("null");
      return null;
    default:
      return Number();
    }
  }

  bool Digits() {
    int from = i;
    while (i < s.Length && s[i] >= '0' && s[i] <= '9')
      i++;
    return i > from;
  }

  object Number() {
    int from = i;
    if (Next() == '-')
      i++;
    if (Next() == '0')
      i++;
    else if (!Digits())
      throw Bad();
    if (i < s.Length && s[i] == '.') {
      i++;
      if (!Digits())
        throw Bad();
    }
    if (i < s.Length && (s[i] == 'e' || s[i] == 'E')) {
      i++;
      if (Next() == '+' || s[i] == '-')
        i++;
      if (!Digits())
        throw Bad();
    }
    return double.Parse(s.Substring(from, i - from), NumberStyles.Float, CultureInfo.InvariantCulture);
  }

  string Text() {
    var b = new StringBuilder();
    i++;
    while (true) {
      var c = Next();
      i++;
      if (c == '"')
        return b.ToString();
      if (c < ' ')
        throw Bad();
      if (c != '\\') {
        b.Append(c);
        continue;
      }
      c = Next();
      i++;
      switch (c) {
      case '"':
      case '\\':
      case '/':
        b.Append(c);
        break;
      case 'b':
        b.Append('\b');
        break;
      case 'f':
        b.Append('\f');
        break;
      case 'n':
        b.Append('\n');
        break;
      case 'r':
        b.Append('\r');
        break;
      case 't':
        b.Append('\t');
        break;
      case 'u': {
        int n = 0;
        for (int k = 0; k < 4; k++) {
          var h = Next();
          i++;
          int v = h >= '0' && h <= '9' ? h - '0'
              : h >= 'a' && h <= 'f' ? h - 'a' + 10
              : h >= 'A' && h <= 'F' ? h - 'A' + 10
              : -1;
          if (v < 0)
            throw Bad();
          n = n * 16 + v;
        }
        b.Append((char)n);
        break;
      }
      default:
        throw Bad();
      }
    }
  }

  public static string Write(object v) {
    var b = new StringBuilder();
    Write(b, v);
    return b.ToString();
  }

  static void Write(StringBuilder b, object v) {
    var o = v as Obj;
    var l = v as List<object>;
    var t = v as string;
    if (v == null)
      b.Append("null");
    else if (t != null)
      Quote(b, t);
    else if (v is bool)
      b.Append((bool)v ? "true" : "false");
    else if (o != null) {
      b.Append('{');
      var first = true;
      foreach (var k in o.Keys) {
        if (!first)
          b.Append(',');
        first = false;
        Quote(b, k);
        b.Append(':');
        Write(b, o[k]);
      }
      b.Append('}');
    } else if (l != null) {
      b.Append('[');
      for (int n = 0; n < l.Count; n++) {
        if (n > 0)
          b.Append(',');
        Write(b, l[n]);
      }
      b.Append(']');
    } else
      b.Append(Number(Convert.ToDouble(v, CultureInfo.InvariantCulture)));
  }

  static string Number(double d) {
    if (double.IsNaN(d) || double.IsInfinity(d))
      return "null";
    if (d == Math.Floor(d) && Math.Abs(d) < 1e15)
      return ((long)d).ToString(CultureInfo.InvariantCulture);
    // The same digits as .NET's round trip, laid out the way JavaScript does it.
    var r = d.ToString("R", CultureInfo.InvariantCulture);
    var minus = r[0] == '-';
    if (minus)
      r = r.Substring(1);
    int e = r.IndexOf('E'), exp = e < 0 ? 0 : int.Parse(r.Substring(e + 1), CultureInfo.InvariantCulture);
    if (e >= 0)
      r = r.Substring(0, e);
    int dot = r.IndexOf('.');
    if (dot < 0)
      dot = r.Length;
    else
      r = r.Remove(dot, 1);
    var zeros = r.Length - r.TrimStart('0').Length;
    r = r.TrimStart('0').TrimEnd('0');
    int k = r.Length, n = dot - zeros + exp;
    string text = k <= n && n <= 21 ? r + new string('0', n - k)
        : 0 < n && n <= 21 ? r.Substring(0, n) + "." + r.Substring(n)
        : -6 < n && n <= 0 ? "0." + new string('0', -n) + r
        : r.Substring(0, 1) + (k > 1 ? "." + r.Substring(1) : "") + "e" + (n > 0 ? "+" : "-") +
                    Math.Abs(n - 1).ToString(CultureInfo.InvariantCulture);
    return minus ? "-" + text : text;
  }

  static void Quote(StringBuilder b, string t) {
    b.Append('"');
    for (int k = 0; k < t.Length; k++) {
      var c = t[k];
      if (c == '"' || c == '\\')
        b.Append('\\').Append(c);
      else if (c == '\b')
        b.Append("\\b");
      else if (c == '\f')
        b.Append("\\f");
      else if (c == '\n')
        b.Append("\\n");
      else if (c == '\r')
        b.Append("\\r");
      else if (c == '\t')
        b.Append("\\t");
      else if (char.IsHighSurrogate(c) && k + 1 < t.Length && char.IsLowSurrogate(t[k + 1]))
        b.Append(c).Append(t[++k]);
      else if (c < ' ' || char.IsSurrogate(c))
        b.Append("\\u").Append(((int)c).ToString("x4"));
      else
        b.Append(c);
    }
    b.Append('"');
  }
}
