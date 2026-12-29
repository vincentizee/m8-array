// Follows playback by keeping the M8's time: 24 ticks per beat, each step lasting as many ticks as its groove
// says.
const E = 0xff;

export class Playback {
  // model: chainAt/chainStep/chainLength; fx(phrase, step) -> ['HOP04', ...]; groove(n) -> [6, 6, ...]
  // first: the song's own groove
  constructor({ model, fx, groove, first = () => 0 }) {
    Object.assign(this, { model, fx, groove, first });
    this.tracks = null;
  }
  stop() {
    this.tracks = null;
  }

  // only: null for all tracks, or { track, loop: 'chain' | 'phrase' } when the M8 plays just one
  start(row, chain = 0, only = null, delay = 0) {
    this.only = only;
    this.tracks = Array.from({ length: 8 }, (_, t) => {
      // a shorter chain has gone round by then (tried out on 6.5.2: from step 7, a chain of 6 phrases plays
      // its step 1)
      const n = this.length(row, t);
      const h = {
        track: t,
        row,
        chain: n ? chain % n : 0,
        step: 0,
        groove: this.first(),
        beat: 0,
        left: delay,
        wrong: 0,
        on: n > 0 && (!only || only.track === t)
      };
      if (h.on) this.enter(h, 0);
      return h;
    });
  }

  length(row, t) {
    const m = this.model();
    return row < 0 || row > 255 ? 0 : m.chainLength(m.chainAt(row, t));
  }
  phrase(h) {
    const m = this.model();
    return m.chainStep(m.chainAt(h.row, h.track), h.chain).phrase;
  }

  enter(h, step, hops = 0) {
    h.step = step;
    for (const f of this.fx(this.phrase(h), step)) {
      const name = f.slice(0, 3),
        v = parseInt(f.slice(3), 16);
      if (name === 'GRV') {
        h.groove = v;
        h.beat = 0;
      }
      if (name === 'HOP') {
        if (v === E || hops > 16) {
          h.on = false;
          return;
        }
        this.nextPhrase(h);
        return this.enter(h, v & 15, hops + 1);
      }
      // Hops to a song row counted from this one, at once and to its first step. The M8 ignores 00 and empty
      // rows.
      if (name === 'SNG' && v) {
        // With one phrase or chain looping, where it lands cannot be told: wait for the M8's markers.
        if (this.only || hops > 16) {
          h.on = false;
          return;
        }
        const row = this.hopRow(h, v);
        if (row !== null) {
          h.row = row;
          h.chain = 0;
          return this.enter(h, 0, hops + 1);
        }
      }
    }
    const g = this.groove(h.groove);
    h.left += g[h.beat++ % g.length];
  }

  hopRow(h, v) {
    const row = (h.row + v) & 255;
    return this.length(row, h.track) ? row : null;
  }

  nextPhrase(h) {
    if (this.only?.loop === 'phrase') return;
    if (h.chain + 1 < this.length(h.row, h.track)) {
      h.chain++;
      return;
    }
    h.chain = 0;
    if (this.only) return;
    if (this.length(h.row + 1, h.track)) h.row++;
    else while (this.length(h.row - 1, h.track)) h.row--; // back to the top of the block
  }

  advance(ms, bpm) {
    if (!this.tracks) return;
    this.rate = (bpm * 24) / 60000; // ticks per ms
    const ticks = ms * this.rate;
    for (const h of this.tracks) {
      if (!h.on) continue;
      h.left -= ticks;
      while (h.on && h.left <= 0) {
        if (h.step < 15) this.enter(h, h.step + 1);
        else {
          this.nextPhrase(h);
          this.enter(h, 0);
        }
      }
    }
  }

  // The M8's screen shows this track at `seen` ({ row }, { chain } or { step }). moved: it just got there.
  // A short disagreement is only display delay; a lasting one means the clock is off.
  check(t, seen, moved, now) {
    const h = this.tracks?.[t];
    if (!h) return;
    const key = Object.keys(seen)[0],
      v = seen[key];
    if (h.on && h[key] === v) {
      h.wrong = 0;
      h.fix = null;
      return;
    }
    if (moved || h.fix?.v !== v) h.fix = { v, at: now, exact: moved };
    if (!h.wrong) h.wrong = now;
    if (now - h.wrong < 150) return;
    h.wrong = 0;
    const late = (now - h.fix.at) * this.rate; // it has been there this long already
    if (key === 'step') {
      if (h.on) {
        h.left = 0;
        h.beat = Math.max(0, h.beat - 1) + ((v - h.step + 16) % 16);
        this.enter(h, v);
        h.left -= late;
      }
      return;
    }
    // joined partway: wait for its next change
    if (!h.fix.exact) {
      h.on = false;
      return;
    }
    Object.assign(h, { on: true, left: 0, step: 0, chain: 0, [key]: v });
    if (this.phrase(h) === E) {
      h.on = false;
      return;
    }
    this.chase(h);
    this.enter(h, 0);
    h.left -= late;
  }

  // Joined partway: the groove in force is the last GRV earlier on this track.
  chase(h) {
    let { row, chain } = h,
      steps = 0;
    h.groove = this.first();
    h.beat = 0;
    for (let n = 0; n < 256; n++) {
      if (--chain < 0) {
        if (this.only || !this.length(--row, h.track)) break;
        chain = this.length(row, h.track) - 1;
      }
      const p = this.phrase({ row, chain, track: h.track }),
        all = Array.from({ length: 16 }, (_, s) => this.fx(p, s));
      const end = all.findIndex(f =>
          f.some(
            x =>
              x.startsWith('HOP') ||
              (x.startsWith('SNG') &&
                x !== 'SNG00' &&
                this.hopRow({ row, track: h.track }, parseInt(x.slice(3), 16)) !== null)
          )
        ),
        played = end < 0 ? 16 : end;
      for (let s = played - 1; s >= 0; s--) {
        const g = all[s].find(x => x.startsWith('GRV'));
        if (g) {
          h.groove = parseInt(g.slice(3), 16);
          h.beat = steps + played - s;
          return;
        }
      }
      steps += played;
    }
    h.beat = steps;
  }

  // Playback seen on the phrase screen: this track has just reached this step. Tracks run together unless
  // they drifted.
  seat(track, row, chain, step, alone) {
    this.start(row, chain, alone ? { track, loop: 'phrase' } : null);
    // where a shorter chain is by now depends on where the song was started
    for (const h of this.tracks) if (chain >= this.length(row, h.track)) h.on = false;
    for (const h of this.tracks)
      if (h.on) {
        h.left = 0;
        this.chase(h);
        for (let s = 0; s < step; s++)
          for (const f of ['', ...this.fx(this.phrase(h), s)])
            if (f === '') h.beat++;
            else if (f.startsWith('GRV')) {
              h.groove = parseInt(f.slice(3), 16);
              h.beat = 1;
            }
        this.enter(h, step);
      }
  }

  // Something is playing that was not started from here.
  join() {
    this.start(0);
    for (const h of this.tracks) h.on = false;
  }
}
