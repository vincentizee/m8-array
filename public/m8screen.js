// Decodes the M8 display stream, draws it, and keeps the screen as text.
import { pitch } from './m8song.js';

// The screen of each M8 model and the size of its letters, in the M8's own pixels, as it reports them in its
// system packet. Every model has 40 columns and 24 rows of letters, so only the size of a letter changes and the
// same words are read off them all. The same numbers as m8-sdk's engine/protocol.ts.
const MODELS = [
  { w: 320, h: 240, font: [[8, 10], [10, 12], [10, 12]] }, // Headless
  { w: 480, h: 320, font: [[12, 14], [12, 14], [15, 16]] }, // Beta M8
  { w: 320, h: 240, font: [[8, 10], [10, 12], [10, 12]] }, // M8 Model:01
  { w: 480, h: 320, font: [[12, 14], [12, 14], [15, 16]] } // M8 Model:02
];
const SCALE = 3;

export class M8Screen {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.cells = [];
    this.version = 0;
    this.read = {};
    this.wiped = new Map();
    this.seen = new Map();
    this.buf = [];
    this.esc = false;
    this.color = '0,0,0';
    this.bg = '0,0,0';
    this.inline = null;
    this.tiles = [];
    this.dirty = new Set();
    this.use(0, 0); // until the M8 says what it is: a headless one, with its small letters
  }

  // The model and the letters the M8 says it has, in its system packet: a Model:02 has a bigger screen and bigger
  // letters. Words sit in the same 40 columns and 24 rows on every model, so the rest of this file asks this for
  // the size of a letter rather than knowing it.
  use(model, font) {
    const m = MODELS[model] ?? MODELS[0],
      [cw, ch] = m.font[font] ?? m.font[0];
    if (this.w === m.w && this.cw === cw) return;
    Object.assign(this, {
      w: m.w,
      h: m.h,
      cw,
      ch,
      pad: Math.round(ch * 0.2), // where a letter's background starts below the top of its cell
      deep: Math.round(ch * 0.6), // how far into a cell a rectangle has to reach to wipe its letter
      scope: Math.round(ch * 2.5) // height of the waveform, at the top
    });
    this.canvas.width = m.w * SCALE;
    this.canvas.height = m.h * SCALE;
    this.g.scale(SCALE, SCALE);
    this.g.font = `bold ${Math.round(ch * 1.1)}px Consolas, monospace`;
    this.g.textBaseline = 'middle';
    this.g.textAlign = 'center';
    this.inline = null; // the copy in the grid was drawn at the old size
    this.reset();
    this.onSize?.();
  }

  // cells: the letters, by row * 40 + column. version goes up when one of them changes, so what was read from
  // them stays right until then: once() keeps it. Nothing may change what it returns. The M8 often wipes
  // letters and writes the same ones again. wiped: what was there, so that only what is different at the end
  // of the data counts.
  at(c, r) {
    return c < 40 ? this.cells[r * 40 + c] : undefined;
  }
  once(what, make) {
    if (this.read.version !== this.version) this.read = { version: this.version };
    return what in this.read ? this.read[what] : (this.read[what] = make());
  }

  // Letters stay inside the area the M8 clears when it writes over them, or their edges would be left behind.
  glyph(g, ch, cx, cy, fg, x, y, w, h, fill) {
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.fillStyle = fill ?? `rgb(${fg})`;
    g.fillText(ch, cx, cy);
    g.restore();
  }

  // A second copy of the screen drawn at the grid's own letter size, so a phrase lines up with its
  // neighbours. cw, lh: size of one character cell in CSS pixels. Does nothing when the size is unchanged.
  // The M8 draws in single pixels, which do not survive scaling one by one. So each character cell is kept
  // exactly as the M8 drew it (this.tiles) and painted afresh whenever something in it changes. over: a
  // see-through canvas of the same size that gets only the cursor, to lie on top of everything.
  // left, top: where the copy starts in the window. It lies on whole pixels and dx, dy are what is left over,
  // so that every letter gets the same pixels as in the grid. Returns the place on whole pixels.
  setInline(canvas, cw, lh, font, over, left, top) {
    const dpr = window.devicePixelRatio || 1,
      x = Math.floor(left * dpr + 0.01),
      y = Math.floor(top * dpr + 0.01),
      dx = Math.max(0, left * dpr - x),
      dy = Math.max(0, top * dpr - y),
      at = { left: x / dpr, top: y / dpr },
      key = [cw, lh, font, dpr, this.cw, this.ch, dx.toFixed(2), dy.toFixed(2)].join();
    if (this.inline?.key === key) return at;
    canvas.width = Math.ceil(40 * cw * dpr) + 1;
    canvas.height = Math.ceil(24 * lh * dpr) + 1;
    canvas.style.width = canvas.width / dpr + 'px';
    canvas.style.height = canvas.height / dpr + 'px';
    over.width = canvas.width;
    over.height = canvas.height;
    over.style.width = canvas.style.width;
    over.style.height = canvas.style.height;
    // without see-through parts its letters get the same smooth edges as the text of the grid
    const g = canvas.getContext('2d', { alpha: false }),
      kx = (cw * dpr) / this.cw,
      ky = (lh * dpr) / this.ch;
    g.font = `bold ${font * dpr}px Consolas, "Cascadia Mono", monospace`;
    const m = g.measureText('0'),
      up = Math.round(m.fontBoundingBoxAscent),
      below = Math.round(m.fontBoundingBoxDescent);
    this.inline = {
      key,
      g,
      over: over.getContext('2d'),
      kx,
      ky,
      dx,
      dy,
      // from the top of a line to the foot of its letters, as the browser does it for the grid
      base: up + Math.floor((lh * dpr - up - below) / 2)
    };
    for (let r = 0; r < 24; r++) for (let c = 0; c < 40; c++) this.dirty.add(r * 40 + c);
    this.paint();
    return at;
  }

  // Tiles start 2 pixels down, where the M8 starts a letter's background.
  tile(n) {
    return (this.tiles[n] ??= { bg: this.bg, ch: ' ', fg: this.bg, dots: new Map() });
  }

  tileRect(x, y, w, h, color) {
    const x1 = Math.min(this.w, x + w),
      y1 = Math.min(24 * this.ch + this.pad, y + h);
    y = Math.max(this.pad, y);
    for (let r = Math.floor((y - this.pad) / this.ch); r * this.ch + this.pad < y1; r++)
      for (let c = Math.floor(x / this.cw); c * this.cw < x1; c++) {
        const t = this.tile(r * 40 + c),
          tx = c * this.cw,
          ty = r * this.ch + this.pad;
        const ax = Math.max(x, tx) - tx,
          bx = Math.min(x1, tx + this.cw) - tx,
          ay = Math.max(y, ty) - ty,
          by = Math.min(y1, ty + this.ch) - ty;
        if (bx - ax === this.cw && by - ay === this.ch) {
          t.bg = color;
          t.ch = ' ';
          t.dots.clear();
        } else for (let j = ay; j < by; j++) for (let i = ax; i < bx; i++) t.dots.set(j * this.cw + i, color);
        this.dirty.add(r * 40 + c);
      }
  }

  tileChar(ch, x, y, fg, bg) {
    if (x % this.cw || y % this.ch || x >= this.w || y >= 24 * this.ch) return;
    const n = (y / this.ch) * 40 + x / this.cw,
      t = this.tile(n);
    if (fg !== bg) {
      t.bg = bg;
      for (const k of t.dots.keys()) if (k < (this.ch - 1) * this.cw) t.dots.delete(k);
    }
    t.ch = ch;
    t.fg = fg;
    this.dirty.add(n);
  }

  // The colour for a letter of a note on the phrase screen, from noteColor (pitch -> CSS colour or nothing),
  // if set. A note the cursor or a selection is on keeps the M8's own colour.
  noteFill(n) {
    const c = n % 40,
      r = Math.floor(n / 40),
      at = r * 40 + 3;
    if (!this.noteColor || c < 3 || c > 5 || r < 6 || r > 21 || this.tiles[n].fg === this.lit) return null;
    const p = pitch([0, 1, 2].map(i => this.tiles[at + i]?.ch).join(''));
    return p < 0 ? null : this.noteColor(p);
  }

  // beat: { every, color }, for the copy in the grid only: every so many steps have another background, as in
  // the rest of the grid.
  repaint() {
    for (let n = 0; n < 24 * 40; n++) this.dirty.add(n);
    this.paint();
  }

  paint() {
    const v = this.inline;
    if (!v || !this.dirty.size) return;
    if (this.noteColor) {
      const at = this.odd(Array.from({ length: 16 }, (_, i) => [1, 6 + i]));
      if (at !== null) this.lit = this.at(1, 6 + at).fg;
      // a note is three letters
      for (const n of [...this.dirty])
        if (n % 40 >= 3 && n % 40 <= 5) for (let c = 3; c <= 5; c++) this.dirty.add(n - (n % 40) + c);
    }
    for (const n of this.dirty) {
      const t = this.tile(n),
        x = (n % 40) * this.cw,
        y = Math.floor(n / 40) * this.ch + this.pad;
      const row = Math.floor(n / 40) - 6,
        lit = this.beat && row >= 0 && row < 16 && row % this.beat.every === 0,
        on = c => `rgb(${lit && c === this.bg ? this.beat.color : c})`;
      const px = i => Math.round(v.dx + i * v.kx),
        py = j => Math.round(v.dy + j * v.ky),
        x0 = px(x),
        y0 = py(y),
        x1 = px(x + this.cw),
        y1 = py(y + this.ch);
      v.g.fillStyle = on(t.bg);
      v.g.fillRect(x0, y0, x1 - x0, y1 - y0);
      if (t.ch !== ' ')
        this.glyph(
          v.g,
          t.ch,
          v.dx + x * v.kx,
          Math.round(v.dy + y * v.ky + v.base),
          t.fg,
          x0,
          y0,
          x1 - x0,
          y1 - y0,
          this.noteFill(n)
        );
      for (const same of [true, false])
        for (const [k, color] of t.dots) {
          // where several pixels share one, the coloured one shows
          if ((color === t.bg) !== same || (same && t.ch === ' ')) continue;
          const i = k % this.cw,
            j = Math.floor(k / this.cw),
            left = Math.min(x1 - 1, px(x + i)),
            top = Math.min(y1 - 1, py(y + j));
          v.g.fillStyle = on(color);
          v.g.fillRect(
            left,
            top,
            Math.max(1, Math.min(x1, px(x + i + 1)) - left),
            Math.max(1, Math.min(y1, py(y + j + 1)) - top)
          );
        }
    }
    this.dirty.clear();
    this.paintCursor(v);
  }

  // The cursor (four corners, or a box while selecting) reaches a little outside its step. It is all that is
  // drawn in loose pixels among the steps, and it pulses, so it is known by standing out from the background,
  // not by its colour.
  loose(t, color) {
    return color !== undefined && color !== t.bg && color !== this.bg;
  }

  paintCursor({ over: g, kx, ky, dx, dy }) {
    g.clearRect(0, 0, g.canvas.width, g.canvas.height);
    for (let r = 5; r < 23; r++)
      for (let c = 2; c < 32; c++)
        for (const [k, color] of this.tiles[r * 40 + c]?.dots ?? []) {
          if (!this.loose(this.tiles[r * 40 + c], color)) continue;
          g.fillStyle = `rgb(${color})`;
          const x = c * this.cw + (k % this.cw),
            y = r * this.ch + this.pad + Math.floor(k / this.cw),
            x0 = Math.round(dx + x * kx),
            y0 = Math.round(dy + y * ky);
          g.fillRect(
            x0,
            y0,
            Math.max(1, Math.round(dx + (x + 1) * kx) - x0),
            Math.max(1, Math.round(dy + (y + 1) * ky) - y0)
          );
        }
  }

  // Colours of the M8's theme: listed in full on its Theme Settings screen, else read off a phrase screen.
  theme() {
    if (this.title() === 'THEME SETTINGS') {
      // it can show hue, saturation and value instead
      if (!/^R  G  B/.test(this.text(15, 5, 7))) return {};
      const out = {},
        names = {
          BACKGROUND: 'bg',
          'TEXT:EMPTY': 'dim',
          'TEXT:INFO': 'mid',
          'TEXT:VALUE': 'pink',
          'TEXT:TITLES': 'purple',
          'PLAY MARKERS': 'teal',
          CURSOR: 'white'
        };
      for (let r = 6; r < 19; r++) {
        const k = names[this.text(1, r, 13).trim()],
          v = /^([0-9A-F]{2}) ([0-9A-F]{2}) ([0-9A-F]{2})$/.exec(this.text(15, r, 8));
        // the screen has 5, 6 and 5 bits
        if (k && v)
          out[k] = v
            .slice(1)
            .map((x, i) => parseInt(x, 16) & (i === 1 ? 0xfc : 0xf8))
            .join();
      }
      return out;
    }
    const out = {},
      fg = (c, r) => this.at(c, r)?.fg,
      at = this.odd(Array.from({ length: 16 }, (_, i) => [1, 6 + i]));
    // selected values are shown in the cursor's colour, not their own
    if (at !== null && this.selecting(at)) return {};
    out.bg = this.cleared ? this.bg : undefined; // the M8 clears the whole screen when it changes
    out.purple = fg(1, 3);
    if (at !== null) out.white = fg(1, 6 + at);
    for (let s = 0; s < 16; s++) {
      if (s === at) continue;
      out[this.text(3, 6 + s, 1) === '-' ? 'dim' : 'pink'] ??= fg(3, 6 + s);
      if (this.text(13, 6 + s, 1) === '-') out.mid ??= fg(16, 6 + s);
    }
    for (const m of this.seen.values()) if (m.color && performance.now() - m.last < 200) out.teal = m.color;
    // notes being played
    for (let t = 0; t < 8; t++) if (/[A-G]/.test(this.text(36, 7 + t, 1))) out.pink ??= fg(36, 7 + t);
    // tells bookmarks apart
    if (out.pink && out.pink !== this.valueColor) {
      this.valueColor = out.pink;
      this.version++;
    }
    return out;
  }

  feed(bytes) {
    for (const x of bytes) {
      if (x === 0xc0) {
        if (this.buf.length) this.packet(this.buf);
        this.buf = [];
        this.esc = false;
      } else if (this.esc) {
        this.buf.push(x === 0xdc ? 0xc0 : x === 0xdd ? 0xdb : x);
        this.esc = false;
      } else if (x === 0xdb) this.esc = true;
      else this.buf.push(x);
    }
    for (const [n, was] of this.wiped) {
      const now = this.cells[n];
      if (now?.ch !== was.ch || now.fg !== was.fg || now.bg !== was.bg) {
        this.version++;
        break;
      }
    }
    this.wiped.clear();
    this.paint();
  }

  // Everything it knows, as plain data, and back.
  save() {
    return {
      bg: this.bg,
      color: this.color,
      cleared: !!this.cleared,
      lines: this.lines ?? null,
      cells: this.cells.flatMap((c, n) =>
        c
          ? [
              [
                `${n % 40},${Math.floor(n / 40)}`,
                { ...c, x: (n % 40) * this.cw, y: Math.floor(n / 40) * this.ch }
              ]
            ]
          : []
      ),
      tiles: Object.entries(this.tiles).map(([n, t]) => [+n, t.bg, t.ch, t.fg, [...t.dots]])
    };
  }

  restore(o) {
    this.reset();
    Object.assign(this, { bg: o.bg, color: o.color, cleared: o.cleared, lines: o.lines });
    for (const [k, { ch, fg, bg }] of o.cells) {
      const [c, row] = k.split(',');
      this.cells[row * 40 + +c] = { ch, fg, bg };
    }
    for (const [n, bg, ch, fg, dots] of o.tiles) this.tiles[n] = { bg, ch, fg, dots: new Map(dots) };
    this.repaint();
  }

  packet(p) {
    this.onPacket?.(p);
    const u16 = i => p[i] | (p[i + 1] << 8),
      rgb = i => `${p[i]},${p[i + 1]},${p[i + 2]}`,
      n = p.length;
    if (p[0] === 0xfe && [5, 8, 9, 12].includes(n)) {
      if (n === 8) this.color = rgb(5);
      if (n === 12) this.color = rgb(9);
      const sized = n === 9 || n === 12;
      this.rect(u16(1), u16(3), sized ? u16(5) : 1, sized ? u16(7) : 1);
    } else if (p[0] === 0xfd && n === 12)
      this.char(String.fromCharCode(p[1]), u16(2), u16(4), rgb(6), rgb(9));
    else if (p[0] === 0xfc && n >= 4) this.wave(rgb(1), p.slice(4));
    // what the M8 is: its model, its firmware, and which of its letters it draws with (0 small, 1 bold, 2 large)
    else if (p[0] === 0xff && n === 6) this.use(p[1], p[5]);
  }

  rect(x, y, w, h) {
    if (!x && !y && w >= this.w && h >= this.h) {
      this.bg = this.color;
      this.cleared = true;
    }
    this.g.fillStyle = `rgb(${this.color})`;
    this.g.fillRect(x, y, w, h);
    this.tileRect(x, y, w, h, this.color);
    this.line(x, y, w, h);
    if (w < this.cw || h < this.ch) return;
    for (let r = Math.max(0, Math.ceil((y - this.deep) / this.ch)); r < 24 && r * this.ch + this.deep < y + h; r++)
      for (
        let c = Math.max(0, Math.ceil((x - this.cw / 2) / this.cw));
        c < 40 && c * this.cw + this.cw / 2 < x + w;
        c++
      )
        if (this.cells[r * 40 + c]) {
          const n = r * 40 + c;
          if (!this.wiped.has(n)) this.wiped.set(n, this.cells[n]);
          this.cells[n] = undefined;
        }
  }

  char(ch, x, y, fg, bg) {
    if (fg !== bg) {
      this.g.fillStyle = `rgb(${bg})`;
      this.g.fillRect(x, y + this.pad, this.cw, this.ch - 1);
    }
    if (ch !== ' ') {
      this.glyph(
        this.g,
        ch,
        x + this.cw / 2,
        y + this.pad + Math.round((this.ch - 1) / 2),
        fg,
        x,
        y + this.pad,
        this.cw,
        this.ch - 1
      );
    }
    this.tileChar(ch, x, y, fg, bg);
    if (ch === '>' && y >= 6 * this.ch && y < 22 * this.ch && x < 25 * this.cw) {
      const now = performance.now(),
        k = `${x / this.cw},${y / this.ch}`,
        m = this.seen.get(k);
      this.seen.set(k, {
        first: m && now - m.last < 200 ? m.first : now,
        last: now,
        color: fg !== bg && fg !== this.bg ? fg : m?.color
      });
    }
    if (x % this.cw || y % this.ch || x >= this.w || y >= 24 * this.ch) return;
    const n = (y / this.ch) * 40 + x / this.cw,
      was = this.cells[n];
    if (was?.ch !== ch || was.fg !== fg || was.bg !== bg) {
      this.cells[n] = { ch, fg, bg };
      if (!this.wiped.has(n)) this.version++;
    }
  }

  wave(color, data) {
    this.g.fillStyle = `rgb(${this.bg})`;
    this.g.fillRect(0, 0, this.w, this.scope);
    this.g.fillStyle = `rgb(${color})`;
    data
      .slice(0, this.w)
      .forEach((v, i) =>
        this.g.fillRect(this.w - Math.min(this.w, data.length) + i, Math.min(v, this.scope - 1), 1, 1)
      );
  }

  // Playback markers are redrawn about 30 times a second while playing.
  marks(now) {
    return [...this.seen]
      .filter(([, m]) => now - m.last < 200)
      .map(([k, m]) => ({ col: +k.split(',')[0], row: +k.split(',')[1] - 6, first: m.first }));
  }

  tempo() {
    return parseFloat(/^T.(\d+(\.\d+)?)/.exec(this.text(34, 5, 6))?.[1]) || null;
  }

  shows(row) {
    const h = row.toString(16).toUpperCase().padStart(2, '0');
    for (let i = 6; i < 22; i++) if (this.text(1, i, 2) === h) return true;
    return false;
  }

  sounding(except = -1) {
    for (let i = 0; i < 8; i++) if (i !== except && /[A-G]/.test(this.text(36, 7 + i, 1))) return true;
    return false;
  }

  reset() {
    this.cleared = false;
    this.lines = null;
    this.tiles = [];
    this.seen.clear();
    this.cells = [];
    this.wiped.clear();
    this.version++;
    this.buf = [];
    this.esc = false;
  }

  song() {
    return this.once('song', () => {
      if (this.text(1, 3, 5) !== 'SONG ') return null;
      const rows = [];
      for (let i = 0; i < 16; i++) {
        const m = /^([0-9A-F]{2})((?:[ >](?:--|[0-9A-F]{2})){8})/.exec(this.text(1, 6 + i, 26));
        if (!m) return null;
        rows.push({
          row: parseInt(m[1], 16),
          chains: m[2]
            .slice(1)
            .split(/[ >]/)
            .map(c => (c === '--' ? 255 : parseInt(c, 16)))
        });
      }
      // Bookmarked chains are in the title's purple. White cells (cursor, selection) say nothing either way.
      const cursor = this.odd(rows.map((_, i) => [1, 6 + i])),
        fg = (c, r) => this.at(c, r)?.fg,
        purple = fg(1, 3),
        white = cursor === null ? null : fg(1, 6 + cursor);
      rows.forEach((r, i) => {
        r.marked = r.known = 0;
        if (white && purple !== white && purple !== this.valueColor)
          for (let t = 0; t < 8; t++) {
            const c = fg(4 + 3 * t, 6 + i);
            if (c !== white) {
              r.known |= 1 << t;
              if (c === purple) r.marked |= 1 << t;
            }
          }
      });
      return {
        kind: 'song',
        rows,
        cursor,
        track: this.odd(Array.from({ length: 8 }, (_, i) => [4 + 3 * i, 5]))
      };
    });
  }

  chain() {
    return this.once('chain', () => {
      const head = /^CHAIN ([0-9A-F]{2})/.exec(this.text(1, 3, 10));
      if (!head) return null;
      const steps = [];
      for (let i = 0; i < 16; i++) {
        const m = /^[0-9A-F][ >](--|[0-9A-F]{2}) ([0-9A-F]{2})/.exec(this.text(1, 6 + i, 8));
        if (!m) return null;
        steps.push([m[1] === '--' ? 255 : parseInt(m[1], 16), parseInt(m[2], 16)]);
      }
      return {
        kind: 'chain',
        id: parseInt(head[1], 16),
        steps,
        cursor: this.odd(steps.map((_, i) => [1, 6 + i])),
        track: this.tracks()
      };
    });
  }

  // M or S beside each number of the track list: muted or soloed. null on screens without that list.
  mutes() {
    return this.text(34, 7, 1) === '1' && this.text(34, 14, 1) === '8'
      ? Array.from({ length: 8 }, (_, i) => this.text(33, 7 + i, 1).replace(/[^MS]/, ''))
      : null;
  }

  tracks() {
    return this.odd(Array.from({ length: 8 }, (_, i) => [34, 7 + i]));
  }

  text(col, row, len) {
    let s = '';
    for (let i = 0; i < len; i++) s += this.at(col + i, row)?.ch ?? ' ';
    return s;
  }

  // The highlighted entry is the one whose colour differs from all the others (works with any theme).
  odd(spots) {
    const cols = spots.map(([c, r]) => this.at(c, r)?.fg),
      hit = [];
    for (let i = 0; i < cols.length; i++)
      if (cols[i] && cols.indexOf(cols[i]) === i && cols.lastIndexOf(cols[i]) === i) hit.push(i);
    if (hit.length === 1 && spots.length > 2) this.cursorColor = cols[hit[0]];
    return hit.length === 1 ? hit[0] : null;
  }

  // The line the cursor is on in a file list, or null when that is not certain.
  listed() {
    const at = Array.from({ length: 18 }, (_, i) => 5 + i).filter(r => this.text(1, r, 1) !== ' '),
      own = at.map((r, i) => (this.at(1, r).fg === this.cursorColor ? i : -1)).filter(i => i >= 0);
    // of two lines both have a colour of their own
    const i = this.odd(at.map(r => [1, r])) ?? (own.length === 1 ? own[0] : null);
    return i === null ? null : this.text(1, at[i], 30).trim();
  }

  onNew() {
    // the cursor is on NEW, on the Project screen
    return (
      !!this.project() &&
      this.odd([
        [1, 11],
        [1, 13],
        [1, 14],
        [1, 15]
      ]) === 2 &&
      this.odd([
        [14, 14],
        [19, 14],
        [24, 14]
      ]) === 2
    );
  }

  project() {
    if (this.text(1, 3, 8) !== 'PROJECT ' || this.text(1, 13, 4) !== 'NAME') return null;
    const groove = parseInt(this.text(14, 7, 2), 16);
    return { ...this.projectName(), groove: isNaN(groove) ? 0 : groove };
  }

  // The M8 fills the name up with dashes, in the colour of things that are empty. A dash that was typed has
  // the colour of a value, like two of LOAD, SAVE and NEW at any time. With the cursor on a dash, which also
  // lights up NAME, the two look the same: then it counts as empty, and or is the name with that dash.
  projectName() {
    const fg = (c, r) => this.at(c, r)?.fg,
      all = this.text(14, 13, 12),
      words = [14, 19, 24].map(c => fg(c, 14)),
      value = words.find((c, i) => words.indexOf(c) !== i),
      lit = fg(1, 13) === fg(1, 14) ? null : fg(1, 13);
    let end = all.replace(/[-\s]+$/, '').length,
      or = null;
    for (let i = end; i < 12; i++) {
      if (all[i] !== '-') continue;
      const c = fg(14 + i, 13);
      if (c === lit) or = all.slice(0, i + 1).trim();
      else if (c === value) {
        end = i + 1;
        or = null;
      }
    }
    // a theme that gives both the same colour
    if (end === 12 && all.endsWith('--')) end = all.replace(/[-\s]+$/, '').length;
    return { name: all.slice(0, end).trim(), or };
  }

  // A groove as ticks per step at 24 per beat. The M8 shows ticks in hex, and at 192 PPQ each is an eighth as
  // long.
  groove() {
    return this.once('groove', () => {
      const head = /^GROOVE ([01][0-9A-F])/.exec(this.text(1, 3, 10));
      if (!head) return null;
      const ppq = parseInt(this.text(6, 6, 5), 10),
        ticks = [];
      if (!ppq) return null;
      let ended = false;
      for (let i = 0; i < 16; i++) {
        const t = this.text(3, 6 + i, 2);
        if (!/^(--|[0-9A-F]{2})$/.test(t)) return null;
        if (t === '--') ended = true;
        else if (!ended) ticks.push((parseInt(t, 16) * 24) / ppq);
      }
      return { kind: 'groove', id: parseInt(head[1], 16), ticks, track: this.tracks() };
    });
  }

  title() {
    return this.once('title', () => this.text(1, 3, 24).trim());
  }

  // Is there something to look at? The effect list (Edit+Up on an effect) has no title.
  filled() {
    if (this.title()) return true;
    let n = 0;
    for (let r = 6; r < 22; r++) n += this.text(1, r, 32).replace(/ /g, '').length;
    return n >= 40;
  }

  // On a phrase: are steps being selected? The normal cursor is four corners; a selection is a box with sides
  // all the way down.
  selecting(step) {
    const b = this.box();
    if (b && step >= b.from && step <= b.to) return true;
    for (let c = 2; c < 32; c++) {
      const t = this.tiles[(6 + step) * 40 + c];
      for (let i = 0; t && i < this.cw; i++) if (this.loose(t, t.dots.get(3 * this.cw + i))) return true;
    }
    return false;
  }

  // The box around a selection, from its first to its last step, and its left and right side in pixels. Null
  // without one.
  box() {
    const l = this.lines,
      { ch, pad } = this;
    return l?.end
      ? {
          from: Math.round((l.y - 6 * ch) / ch),
          to: Math.round((l.end - (7 * ch + pad)) / ch),
          left: l.x,
          right: l.x + l.w - 1
        }
      : null;
  }

  // The M8 draws that box as long thin lines, and draws over them in the background colour to remove it. Its
  // pixels do not tell: while a song plays, the playheads wipe pieces of the box that the M8 does not draw
  // again.
  line(x, y, w, h) {
    const l = this.lines,
      { cw, ch, pad } = this;
    // all of it cleared
    if (l && h > 1 && x <= l.x && x + w >= l.x + l.w && y <= l.y && y + h > l.y) this.lines = null;
    // a box round a selection: over the steps, from the first step row down to the last
    if (h !== 1 || w < cw * 1.5 || x < 2 * cw || x + w > 33 * cw || y < 6 * ch || y > 22 * ch + pad) return;
    const same = l && l.x === x && l.w === w;
    if (this.color === this.bg) {
      if (same && (y === l.y || y === l.end)) this.lines = null;
    } else if (same && y > l.y) l.end = y;
    else this.lines = { x, y, w, end: 0 };
  }

  phrase() {
    return this.once('phrase', () => {
      const head = /^PHRASE ([0-9A-F]{2})/.exec(this.text(1, 3, 10));
      if (!head) return null;
      const rows = [];
      for (let s = 0; s < 16; s++) {
        const m =
          /^(---|OFF|[A-G][-#][0-9A-F]) (--|[0-9A-F]{2}) (--|[0-9A-F]{2}) ([A-Z0-9?-]{3}[0-9A-F-]{2}) ([A-Z0-9?-]{3}[0-9A-F-]{2}) ([A-Z0-9?-]{3}[0-9A-F-]{2})$/.exec(
            this.text(3, 6 + s, 27)
          );
        if (!m) return null; // mid-redraw or covered by a popup
        rows.push(m.slice(1));
      }
      const step = this.odd(Array.from({ length: 16 }, (_, i) => [1, 6 + i]));
      // Cursor stops: note, velocity, instrument, then command and value for each effect.
      const lit = step === null ? null : this.at(1, 6 + step).fg;
      const col = [3, 7, 10, 13, 16, 19, 22, 25, 28].findIndex(c => lit && this.at(c, 6 + step)?.fg === lit);
      return {
        // *: twice or more in this chain only, ^: in another chain too, even one that is not in the song
        // (tried out on 6.5.2)
        kind: 'phrase',
        id: parseInt(head[1], 16),
        sign: this.text(10, 3, 1).trim(),
        rows,
        step,
        col: col < 0 ? null : col,
        track: this.tracks(),
        field: this.odd([
          [3, 5],
          [7, 5],
          [10, 5],
          [13, 5],
          [19, 5],
          [25, 5]
        ])
      };
    });
  }
}
