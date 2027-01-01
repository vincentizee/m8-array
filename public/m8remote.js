// Knows where the M8 is, and moves it. Only makeUnique, page (to cut) and cloneDeep change the song;
// everything else is navigation.
const U = 0x40,
  D = 0x20,
  L = 0x80,
  R = 0x04,
  SHIFT = 0x10,
  OPT = 0x02,
  EDIT = 0x01;

const wait = ms => new Promise(r => setTimeout(r, ms));
const E = 0xff;

export class M8Remote {
  // model: { chainAt, chainStep, chainLength, setRow, setChain, unread, first } plus onPhrase(p); send(mask)
  // resolves once written
  constructor(screen, { send, model, onPhrase, onMove, onSongPage }) {
    Object.assign(this, { screen, send, model, onPhrase, onMove, onSongPage });
    this.gap = 1;
    this.reset();
  }

  reset() {
    this.at = { row: 0, chain: 0, track: 0, sure: false };
    this.busy = false;
    this.sig = '';
    this.touched = -1;
    this.since = 0;
    this.kind = null;
    this.rowSure = false;
    this.seen = null;
    this.going = null;
    this.likely = false;
  }

  // Plain Up/Down on the phrase screen: past the first or last step it goes to the next phrase in the chain.
  predictStep(button) {
    const at = this.at,
      chain = at.chain;
    if (at.step == null) return;
    const to = at.step + (button === D ? 1 : -1);
    if (to >= 0 && to < 16) {
      at.step = to;
      return;
    }
    this.predict(button);
    if (at.chain !== chain) at.step = to < 0 ? 15 : 0;
  }

  // Option+Up/Down on the Chain screen moves between song rows.
  predictRow(button) {
    const to = this.at.row + (button === D ? 1 : -1);
    if (to >= 0 && to < 256 && this.model().chainAt(to, this.at.track) !== E) this.at.row = to;
  }
  // Which arrow was pressed last, and so which way the position can change. Kept after it is let go: the
  // screen lags behind.
  heading(mask) {
    if (mask)
      this.going = mask & 0x60 && !(mask & ~0x62) ? { dir: mask & D ? 1 : -1, steps: !(mask & OPT) } : null;
  }

  // Going up or down a chain that uses a phrase more than once, the phrase number does not tell the step of
  // the chain. The cursor does: running on into the next phrase, it jumps from the last step to the first, or
  // the other way round. Returns the step of the chain, or null when the screen says nothing new (or is half
  // drawn).
  passed(v) {
    const { at, seen, going } = this;
    if (!seen || !going || this.busy || v.track !== at.track || v.step === null) return null;
    const fits = i => i >= 0 && i < 16 && this.phraseId({ ...at, chain: i }) === v.id,
      { dir } = going;
    const jumped = going.steps && (v.step - seen.step) * dir < 0;
    if (!jumped && v.id === seen.id) {
      seen.step = v.step;
      seen.odd = 0;
      return null;
    }
    let to = seen.chain + dir;
    if (!going.steps) while (to >= 0 && to < 16 && !fits(to)) to += dir;
    else if (!jumped || !fits(to)) {
      // number and cursor are drawn one after the other, so wait for both; or a whole phrase was missed
      if ((seen.odd = (seen.odd ?? 0) + 1) < 4) return null;
      while (to >= 0 && to < 16 && !fits(to)) to += dir;
    }
    if (!fits(to)) return null;
    this.seen = { id: v.id, step: v.step, chain: to };
    return to;
  }

  repeats() {
    // does this chain use a phrase more than once, so that its number does not tell the step?
    const m = this.model(),
      c = m.chainAt(this.at.row, this.at.track),
      ids = Array.from({ length: m.chainLength(c) }, (_, i) => m.chainStep(c, i).phrase);
    return new Set(ids).size < ids.length;
  }

  lost() {
    this.at.sure = this.rowSure = false;
  }

  view() {
    return this.screen.phrase() ?? this.screen.chain() ?? this.screen.song() ?? this.screen.groove();
  }

  touch() {
    // call on every chunk of screen data. The M8 keeps sending, also when nothing changes
    if (this.touched === this.screen.version) return false;
    this.touched = this.screen.version;
    const v = this.view(),
      sig = v ? JSON.stringify(v) : '';
    this.kind = v?.kind ?? null;
    if (sig !== this.sig) {
      this.sig = sig;
      this.since = performance.now();
      return true;
    }
    return false;
  }

  // Does a finished screen fit the known position, so that it can be taken in at once? pressed: a button may
  // still have to show its effect, so the step has to be the expected one too.
  agrees(pressed) {
    const v = this.view(),
      at = this.at,
      m = this.model();
    if (!v || v.track === null) return false;
    if (v.kind === 'song')
      return v.cursor !== null && v.rows.every(r => r.chains.every((c, t) => c === m.chainAt(r.row, t)));
    if (v.kind === 'chain') return this.rowSure && v.cursor !== null && m.chainAt(at.row, v.track) === v.id;
    return (
      v.kind === 'phrase' &&
      at.sure &&
      v.step !== null &&
      this.phraseId({ ...at, track: v.track }) === v.id &&
      (!pressed || v.track !== at.track || v.step === at.step)
    );
  }

  steady() {
    return this.sig && performance.now() - this.since > 30;
  }

  async until(ok, what, ms = 900) {
    for (const end = performance.now() + ms; performance.now() < end; await wait(5)) {
      this.touch();
      const v = this.steady() && this.view();
      if (v && ok(v)) return v;
    }
    throw new Error(`M8 did not reach ${what}`);
  }

  async tap(button, hold = 0) {
    if (hold) {
      await this.send(hold);
      await wait(this.gap);
    }
    await this.send(hold | button);
    await wait(this.gap);
    await this.send(hold);
    if (hold) {
      await wait(this.gap);
      await this.send(0);
    }
    await wait(this.gap);
  }

  // Press an arrow n times without looking; callers check where it landed and correct if needed.
  async burst(button, n, hold = 0) {
    for (let i = 0; i < n; i++) await this.tap(button, hold);
  }

  // Take in whatever a finished screen says. Returns false when the position is a guess.
  absorb(v = this.view()) {
    if (!v) return true;
    const at = this.at,
      was = at.track;
    if (v.kind === 'song') {
      this.onSongPage?.(v);
      const m = this.model();
      for (const r of v.rows) {
        m.setRow(r.row, r.chains);
        if (r.known) m.setMarks(r.row, (m.marks(r.row) & ~r.known) | r.marked);
      }
      if (v.cursor !== null) at.row = v.rows[v.cursor].row;
      if (v.track !== null) at.track = v.track;
      this.rowSure = v.cursor !== null;
    } else if (v.kind === 'groove') {
      this.model().setGroove(v.id, v.ticks);
    } else if (v.kind === 'chain') {
      this.model().setChain(v.id, v.steps);
      if (v.track !== null) at.track = v.track;
      if (v.cursor !== null) at.chain = v.cursor;
      this.rowSure = this.rowSure && this.model().chainAt(at.row, at.track) === v.id;
      at.sure = this.rowSure;
    } else {
      this.onPhrase(v);
      if (v.track !== null) at.track = v.track;
      // On to a track whose chain was never read. From the first step of a chain the M8 always goes to the
      // first step, so the place is certain.
      if (at.sure && at.chain === 0) {
        const m = this.model(),
          c = m.chainAt(at.row, at.track);
        if (c !== E && !m.chainLength(c) && m.unread?.(c)) m.first(c, v.id);
      }
      if (at.sure && at.track === was) at.chain = this.passed(v) ?? at.chain;
      // Holding Up or Down runs on into the phrase above or below in the chain.
      // The song row never changes this way, so the phrase number usually tells which step it is.
      if (at.sure && this.phraseId(at) !== v.id) {
        const same = Array.from({ length: 16 }, (_, i) => i).filter(
          i => this.phraseId({ ...at, chain: i }) === v.id
        );
        const near =
          same.length === 1
            ? [same[0] - at.chain]
            : v.track !== was
              ? []
              : [-1, 1].filter(
                  d =>
                    at.chain + d >= 0 &&
                    at.chain + d < 16 &&
                    this.phraseId({ ...at, chain: at.chain + d }) === v.id
                );
        if (near.length) at.chain += near.length === 1 ? near[0] : v.step > 7 ? -1 : 1;
      }
      at.sure = at.sure && this.phraseId(at) === v.id;
      // Here the song row never changes, so a chain with this phrase on one step only tells the place.
      // likely: the chain was never read, so it can only be the same step as before, unless this chain is
      // shorter.
      this.likely = false;
      if (!at.sure && this.rowSure && v.track !== null) {
        const m = this.model(),
          c = m.chainAt(at.row, at.track),
          on = Array.from({ length: 16 }, (_, i) => i).filter(
            i => this.phraseId({ ...at, chain: i }) === v.id
          );
        if (c !== E && m.unread?.(c)) this.likely = !m.chainLength(c);
        else if (on.length === 1) {
          at.chain = on[0];
          at.sure = true;
        }
      }
      at.step = v.step ?? at.step;
      at.field = v.field ?? at.field;
    }
    this.seen =
      v.kind === 'phrase' && at.sure && v.step !== null ? { id: v.id, step: v.step, chain: at.chain } : null;
    this.onMove(at, v);
    return v.kind === 'song' || v.kind === 'groove' || at.sure;
  }

  // While a button is held the screen never settles, so go along with each phrase it passes. Only the
  // position is taken, and only when the track and phrase number on screen fit together: the rows may be half
  // drawn.
  follow() {
    const v = this.screen.phrase(),
      at = this.at;
    if (!v || v.track === null || !at.sure) return;
    const next = this.passed(v);
    if (next !== null) {
      // the press itself may have been counted already
      const moved = next !== at.chain;
      Object.assign(at, { chain: next, step: v.step, field: v.field ?? at.field });
      if (moved) this.onMove(at, v);
      return;
    }
    if (this.seen && this.going && v.track === at.track && this.repeats()) return;
    if (v.track === at.track && this.phraseId(at) === v.id) return;
    const to = { ...at, track: v.track },
      fits = i => this.phraseId({ ...to, chain: i }) === v.id;
    if (!fits(to.chain)) {
      // the number is still the last track's
      if (v.track !== at.track && v.id === this.phraseId(at)) return;
      const same = Array.from({ length: 16 }, (_, i) => i).filter(fits);
      if (same.length !== 1) return;
      to.chain = same[0];
    }
    Object.assign(at, to, { step: v.step ?? at.step, field: v.field ?? at.field });
    this.seen = v.step === null ? null : { id: v.id, step: v.step, chain: at.chain };
    this.onMove(at, v);
  }

  phraseId({ row, chain, track }) {
    const c = this.model().chainAt(row, track);
    return c === E ? E : this.model().chainStep(c, chain).phrase;
  }

  // Only the first phrase of this chain is known, so where it ends is not.
  partial() {
    const at = this.at,
      m = this.model(),
      c = m.chainAt(at.row, at.track);
    return at.sure && c !== E && m.chainLength(c) > 0 && !!m.unread?.(c);
  }

  async fill() {
    // from a phrase to its chain and back. False: it is not the chain that should be here, and the M8 still
    // shows it
    await this.tap(L, SHIFT);
    this.absorb(await this.until(v => v.kind === 'chain', 'the chain screen'));
    if (!this.at.sure) return false;
    await this.into('phrase');
    return true;
  }

  // The user pressed Option+arrow on the phrase screen: same rules the M8 uses.
  predict(button) {
    const at = this.at,
      c = this.model().chainAt(at.row, at.track);
    if (button === U) at.chain = Math.max(0, at.chain - 1);
    if (button === D) at.chain = Math.min(Math.max(0, this.model().chainLength(c) - 1), at.chain + 1);
  }

  async run(job) {
    if (this.busy) return;
    this.busy = true;
    try {
      return await job();
    } finally {
      await this.send(0);
      this.busy = false;
    }
  }

  // The Groove screen sits above the Phrase screen.
  async leaveGroove() {
    if ((await this.until(() => true, 'a Song, Chain, Phrase or Groove screen')).kind !== 'groove') return;
    await this.tap(D, SHIFT);
    this.absorb(await this.until(v => v.kind === 'phrase', 'the phrase screen'));
  }

  // The first `count` grooves (32 is all), starting and ending on the Phrase screen.
  async groovesNow(count = 32) {
    const is = id => v => v.kind === 'groove' && (id === undefined || v.id === id);
    await this.tap(U, SHIFT);
    const first = (await this.until(is(), 'the groove screen')).id;
    await this.burst(L, first, OPT);
    for (let id = 0; id < count; id++) {
      if (id) await this.tap(R, OPT);
      this.absorb(await this.until(is(id), `groove ${id}`));
    }
    await this.burst(first < count ? L : R, Math.abs(count - 1 - first), OPT);
    await this.until(is(first), 'the first groove');
    await this.tap(D, SHIFT);
    this.absorb(await this.until(v => v.kind === 'phrase', 'the phrase screen'));
  }

  readGrooves(count) {
    return this.run(() => this.groovesNow(count));
  }

  async toSong() {
    await this.leaveGroove();
    for (let i = 0; i < 5; i++) {
      const v = await this.until(() => true, 'a Song, Chain or Phrase screen');
      if (v.kind === 'song') {
        this.absorb(v);
        return v;
      }
      await this.tap(L, SHIFT);
      const next = v.kind === 'phrase' ? 'chain' : 'song';
      this.absorb(await this.until(n => n.kind === next, `the ${next} screen`));
    }
  }

  async into(kind) {
    // Shift+Right: song -> chain -> phrase
    await this.tap(R, SHIFT);
    const v = await this.until(n => n.kind === kind, `the ${kind} screen`);
    this.absorb(v);
    return v;
  }

  // Look up the song's name on the Project screen, which sits above the Song screen, then return to where the
  // user was. known(info) picks the right song before anything more is read. Only Shift+arrows are pressed
  // here.
  identify(known) {
    return this.run(async () => {
      const start = (await this.until(() => true, 'a Song, Chain or Phrase screen')).kind;
      const v = await this.toSong();
      await this.tap(U, SHIFT);
      let info = null,
        same = 0;
      for (const end = performance.now() + 1200; same < 3 && performance.now() < end; await wait(15)) {
        const now = this.screen.project();
        same = now && now.name === info?.name && now.groove === info.groove ? same + 1 : 0;
        info = now;
      }
      await this.tap(D, SHIFT);
      const back = await this.until(x => x.kind === 'song', 'the song screen');
      if (same < 3) throw new Error('Could not read the song name.');
      await known({ ...info, rows: v.rows });
      this.absorb(back);
      if (start === 'song') return;
      await this.into('chain');
      if (start !== 'chain') await this.into('phrase');
    });
  }

  locate() {
    return this.run(() => this.locateNow());
  }

  async locateNow() {
    await this.leaveGroove();
    const v = await this.until(() => true, 'a Song, Chain or Phrase screen');
    if (v.kind === 'song') return this.absorb(v);
    // the song row is known, so the Chain screen is enough
    if (v.kind === 'phrase' && this.rowSure && (await this.fill())) return;
    await this.toSong();
    await this.into('chain');
    if (v.kind === 'chain') return;
    await this.into('phrase');
  }

  async songCursor(row, track) {
    let v = await this.toSong();
    for (let n = 0; n < 300; n++) {
      const here = v.rows[v.cursor].row,
        dy = row - here,
        dx = track - v.track;
      if (!dy && !dx) {
        if (!n) return v;
        // The screen lags behind the buttons, so this may be a cell it is only passing. Look again before
        // trusting it.
        await wait(60);
        this.touch();
        const w = await this.until(x => x.kind === 'song' && x.cursor !== null, 'the song cursor');
        this.absorb(w);
        if (w.rows[w.cursor].row === row && w.track === track) return w;
        v = w;
        continue;
      }
      const page = Math.abs(dy) >= 16;
      const old = this.sig;
      if (page) await this.tap(dy > 0 ? D : U, OPT);
      else {
        await this.burst(dy > 0 ? D : U, Math.abs(dy));
        await this.burst(dx > 0 ? R : L, Math.abs(dx));
      }
      v = await this.until(
        x => x.kind === 'song' && x.cursor !== null && this.sig !== old,
        'the next song cell'
      );
      this.absorb(v);
    }
    throw new Error('M8 did not reach that song row');
  }

  async chainCursor(step) {
    // the chain screen remembers its cursor, which may sit below the end of a shorter chain
    for (let n = 0; n < 20; n++) {
      const v = await this.until(x => x.kind === 'chain' && x.cursor !== null, 'the chain cursor');
      this.absorb(v);
      if (v.cursor === step) return;
      const old = this.sig;
      await this.burst(v.cursor < step ? D : U, Math.abs(step - v.cursor));
      await this.until(() => this.sig !== old, 'the next chain step');
    }
    throw new Error('M8 did not reach that chain step');
  }

  async phraseMove(button, n = 1) {
    // Option+arrow n times, knowing what should appear at the end
    if (!n) return;
    for (let i = 0; i < n; i++)
      if (button === L || button === R) this.at.track += button === R ? 1 : -1;
      else this.predict(button);
    const want = { ...this.at },
      m = this.model(),
      id = this.phraseId(want),
      blind = id === E && !want.chain && m.unread?.(m.chainAt(want.row, want.track));
    await this.send(OPT);
    for (let i = 0; i < n; i++) {
      await this.send(OPT | button);
      await this.send(OPT);
    }
    await this.send(0);
    this.at.sure = true;
    this.absorb(
      await this.until(
        v => v.kind === 'phrase' && (blind || v.id === id) && v.track === want.track,
        'the next phrase'
      )
    );
  }

  // Is this Option+Up/Down press at the end of a chain, where the M8 itself would stop?
  atEdge(button) {
    const at = this.at,
      len = this.model().chainLength(this.model().chainAt(at.row, at.track));
    if (button === D && this.partial()) return false;
    return at.sure && len > 0 && (button === D ? at.chain >= len - 1 : button === U && at.chain <= 0);
  }

  // Option+arrow that carries on into the next or previous song row. next() hands over presses made
  // meanwhile.
  walk(button, next) {
    return this.run(async () => {
      for (let b = button; b; b = next()) {
        if (b === D && this.partial()) await this.fill();
        if (this.atEdge(b)) await this.cross(b);
        else await this.stepOne(b);
      }
    });
  }

  async stepOne(button) {
    const at = this.at,
      t = at.track + (button === R ? 1 : button === L ? -1 : 0);
    if (t < 0 || t > 7 || this.phraseId({ ...at, track: t }) === E) return;
    await this.phraseMove(button);
  }

  nextRow(dir) {
    // the next song row with a chain on this track, past any gaps, or -1
    let to = this.at.row + dir;
    while (to >= 0 && to < 256 && this.model().chainAt(to, this.at.track) === E) to += dir;
    return to > 255 ? -1 : to;
  }

  // Would plain Up or Down leave the chain here: the cursor on its very first or last step, with a song row
  // to go to?
  leaves(button) {
    const v = this.screen.phrase(),
      at = this.at,
      dir = button === D ? 1 : -1;
    if (
      !v ||
      this.busy ||
      v.step !== (dir > 0 ? 15 : 0) ||
      v.track !== at.track ||
      !(this.atEdge(button) || (button === D && this.partial())) ||
      v.id !== this.phraseId(at) ||
      v.col === null ||
      this.screen.selecting(v.step)
    )
      return false;
    if (button === D && this.partial()) return true;
    const to = this.nextRow(dir),
      m = this.model();
    return to >= 0 && (m.blank || m.chainLength(m.chainAt(to, at.track)) > 0);
  }

  // Plain Up/Down past the end of a chain. The M8 opens the next chain with the cursor on the same step, and
  // it has to go to the other end. Running over into a neighbouring phrase and back with Option takes two
  // presses instead of 15.
  stepAcross(button) {
    return this.run(async () => {
      const back = button === D ? U : D,
        dir = button === D ? 1 : -1,
        goal = dir > 0 ? 0 : 15,
        m = this.model(),
        at = this.at;
      const size = row => m.chainLength(m.chainAt(row, at.track)),
        col = this.screen.phrase()?.col,
        field = at.field;
      const runOver = async () => {
        await this.tap(button);
        at.chain += dir;
        const id = this.phraseId(at);
        this.absorb(
          await this.until(v => v.kind === 'phrase' && v.id === id && v.step === goal, 'the next phrase')
        );
      };
      if (button === D && this.partial()) {
        // first see whether the chain goes on
        await this.fill();
        if (!this.atEdge(button)) return runOver();
        if (this.nextRow(dir) < 0) return;
      }
      if (size(at.row) > 1 && size(this.nextRow(dir)) === 1) {
        await this.phraseMove(back);
        await runOver();
      }
      await this.cross(button);
      if (this.view()?.step === 15 - goal && size(at.row) > 1) {
        await runOver();
        await this.phraseMove(back);
      }
      await this.cell(goal, field, col);
    });
  }

  // The next track to this side with something in this song row, or -1.
  sideTrack(dir) {
    const m = this.model();
    let t = this.at.track + dir;
    const c = () => m.chainAt(this.at.row, t);
    while (t >= 0 && t < 8 && (c() === E || (!m.chainLength(c()) && !m.unread?.(c())))) t += dir;
    return t < 8 ? t : -1;
  }

  // Would plain Left or Right go to the next track: the cursor on the first or last column? last: the last
  // one shown. col: where the cursor is by now, when the screen is behind.
  leavesSide(button, last = 8, col = this.screen.phrase()?.col) {
    const v = this.screen.phrase(),
      at = this.at;
    if (
      !v ||
      this.busy ||
      !at.sure ||
      v.track !== at.track ||
      v.id !== this.phraseId(at) ||
      v.step === null ||
      v.col === null ||
      col === null ||
      this.screen.selecting(v.step)
    )
      return false;
    return (button === R ? col >= last : col === 0) && this.sideTrack(button === R ? 1 : -1) >= 0;
  }

  sideAcross(button, last = 8) {
    return this.run(async () => {
      // same step, and the column on the near side of that track
      const at = this.at,
        m = this.model(),
        t = this.sideTrack(button === R ? 1 : -1),
        step = this.screen.phrase().step,
        col = button === R ? 0 : last;
      // a shorter chain: the M8 goes to its last phrase
      const unread = !!m.unread?.(m.chainAt(at.row, t)),
        chain = unread ? at.chain : Math.min(at.chain, m.chainLength(m.chainAt(at.row, t)) - 1);
      if (Math.abs(t - at.track) === 1 && !(unread && chain)) {
        at.chain = chain;
        await this.phraseMove(button);
        await this.cell(step, 0, col);
      } else
        await this.gotoNow({ row: at.row, chain, track: t, step, field: col < 3 ? col : 5 }).then(() =>
          this.cell(step, 0, col)
        );
    });
  }

  // Gives this step of the chain its own copy of the phrase: Shift+Left, then with Shift still down Option,
  // Edit and Right. Shift+Edit without the selection that Option starts would paste, so each step has to show
  // before the next press.
  makeUnique() {
    return this.run(async () => {
      const p = await this.until(v => v.kind === 'phrase' && v.step !== null, 'the phrase screen'),
        old = p.id;
      const press = async b => {
        await this.send(SHIFT | b);
        await wait(this.gap);
        await this.send(SHIFT);
        await wait(this.gap);
      };
      const back = async why => {
        await this.send(0);
        await this.tap(R, SHIFT);
        this.absorb(await this.until(v => v.kind === 'phrase', 'the phrase screen'));
        throw new Error(why);
      };
      await this.send(SHIFT);
      await wait(this.gap);
      await press(L);
      const v = await this.until(x => x.kind === 'chain' && x.cursor !== null, 'the chain screen'),
        i = v.cursor;
      this.absorb(v);
      if (v.steps[i][0] !== old || this.screen.selecting(i))
        return back('The chain does not show this phrase at the cursor, so nothing was changed.');
      await press(OPT);
      for (const end = performance.now() + 600; !this.screen.selecting(i) && performance.now() < end;)
        await wait(5);
      if (!this.screen.selecting(i)) return back('The M8 did not select the phrase, so nothing was changed.');
      await press(EDIT);
      const n = await this.until(x => x.kind === 'chain' && x.steps[i][0] !== old, 'a new phrase').catch(
        () => null
      );
      if (!n) return back('The M8 made no copy. Are there any unused phrases left?');
      this.absorb(n);
      const odd = n.steps.some((s, k) => k !== i && (s[0] !== v.steps[k][0] || s[1] !== v.steps[k][1])),
        id = n.steps[i][0];
      await press(R);
      await this.send(0);
      const q = await this.until(x => x.kind === 'phrase' && x.id === id, 'the new phrase');
      this.absorb(q);
      if (odd) throw new Error('Check the chain: more than this phrase changed in it.');
      return { old, id, chain: n.id, same: JSON.stringify(q.rows) === JSON.stringify(p.rows) };
    });
  }

  // Copy or cut everything on a Phrase or Chain screen. With Shift held, Option selects a cell, the column,
  // the row, then the page. Every press waits for the box to change, and nothing is copied or cut before it
  // goes around the whole page.
  page(cut) {
    return this.run(async () => {
      const good = x => (x.kind === 'phrase' ? x.step !== null : x.kind === 'chain' && x.cursor !== null);
      const v = await this.until(good, 'a phrase or chain'),
        box = () => this.screen.box(),
        cw = this.screen.cw,
        // the last column the whole page takes: a phrase is 27 letters from column 3, a chain 5 from column 1
        last = (v.kind === 'phrase' ? 29 : 7) * cw;
      const whole = b => b && b.from === 0 && b.to === 15 && b.left <= 3 * cw && b.right >= last;
      const change = async (ok, ms = 500) => {
        for (const end = performance.now() + ms; performance.now() < end; await wait(4))
          if (ok(box())) return true;
        return false;
      };
      if (box()) throw new Error('Finish the selection on the M8 first.');
      await this.send(SHIFT);
      await wait(this.gap);
      for (let i = 0; i < 5 && !whole(box()); i++) {
        const was = JSON.stringify(box());
        await this.send(SHIFT | OPT);
        await wait(this.gap);
        await this.send(SHIFT);
        if (!(await change(b => b && JSON.stringify(b) !== was))) break;
        await wait(20);
      }
      const ok = whole(box());
      await this.send(0);
      await wait(this.gap);
      if (!ok) {
        if (box()) await this.tap(OPT);
        throw new Error('The M8 did not select the whole page, so nothing was changed.');
      }
      await this.tap(cut ? OPT | EDIT : OPT);
      if (!(await change(b => !b, 900))) throw new Error('The M8 is still selecting. Check the page.');
      const n = await this.until(good, 'the page again');
      this.absorb(n);
      if (n.kind !== v.kind || n.id !== v.id) throw new Error('The M8 shows another page now. Check it.');
      const same = JSON.stringify(n.rows ?? n.steps) === JSON.stringify(v.rows ?? v.steps);
      const empty =
        n.kind === 'chain'
          ? n.steps.every(s => s[0] === E)
          : n.rows.every(
              r =>
                r[0] === '---' && r[1] === '--' && r[2] === '--' && r.slice(3).every(f => f.startsWith('---'))
            );
      if (cut ? !empty : !same)
        throw new Error(cut ? 'The page is not empty. Check it.' : 'The page looks different now. Check it.');
      // a paste starts at the cursor, and copying leaves it on the last step
      await (n.kind === 'phrase' ? this.cell(0, 0, 0) : this.chainCursor(0));
      return { kind: n.kind, id: n.id };
    });
  }

  // Song screen: the chain at the cursor becomes a new chain with new phrases (Shift + Option, then Edit
  // twice).
  cloneDeep() {
    return this.run(async () => {
      const v = await this.until(
          x => x.kind === 'song' && x.cursor !== null && x.track !== null,
          'the Song screen'
        ),
        i = v.cursor,
        old = v.rows[i].chains[v.track];
      if (old === E) throw new Error('There is no chain here to clone.');
      if (this.screen.selecting(i)) throw new Error('Finish the selection on the M8 first.');
      await this.send(SHIFT);
      await wait(this.gap);
      await this.send(SHIFT | OPT);
      await wait(this.gap);
      await this.send(SHIFT);
      for (const end = performance.now() + 600; !this.screen.selecting(i) && performance.now() < end;)
        await wait(5);
      if (!this.screen.selecting(i)) {
        await this.send(0);
        await this.tap(OPT);
        throw new Error('The M8 did not select the chain, so nothing was changed.');
      }
      for (let n = 0; n < 2; n++) {
        await this.send(SHIFT | EDIT);
        await wait(this.gap);
        await this.send(SHIFT);
        await wait(this.gap);
      }
      let deep = false;
      for (const end = performance.now() + 900; !deep && performance.now() < end; await wait(5))
        deep = this.screen.text(0, 23, 40).includes('CLONED CHAIN & PHRASES');
      await this.send(0);
      const n = await this.until(
        x => x.kind === 'song' && x.cursor === i && x.rows[i].chains[v.track] !== old,
        'a new chain'
      ).catch(() => null);
      if (!n) throw new Error('The M8 made no copy. Are there any unused chains and phrases left?');
      this.absorb(n);
      if (!deep)
        throw new Error('The chain was copied, but the M8 did not say that its phrases were too. Check it.');
      return { old, id: n.rows[i].chains[v.track] };
    });
  }

  async cross(button) {
    const { row, track } = this.at,
      dir = button === D ? 1 : -1,
      m = this.model(),
      to = this.nextRow(dir);
    if (to < 0) throw new Error(`No ${dir > 0 ? 'later' : 'earlier'} phrases on this track.`);
    const id = m.chainAt(to, track);
    if (to === row + dir) {
      await this.tap(L, SHIFT);
      this.absorb(await this.until(v => v.kind === 'chain', 'the chain screen'));
      await this.tap(button, OPT);
      const v = await this.until(v => v.kind === 'chain' && v.id === id, 'the next chain');
      this.at.row = to;
      this.rowSure = true;
      this.absorb(v);
    } else {
      await this.songCursor(to, track);
      await this.into('chain');
    }
    const len = m.chainLength(id);
    if (!len) throw new Error('The next chain is empty.');
    await this.chainCursor(dir > 0 ? 0 : len - 1);
    await this.into('phrase');
  }

  goto(to) {
    return this.run(() => this.gotoNow(to));
  }

  async gotoNow({ row, chain, track, step, field }) {
    const m = this.model(),
      c = m.chainAt(row, track),
      unread = c !== E && !!m.unread?.(c);
    if (!unread && this.phraseId({ row, chain, track }) === E)
      throw new Error('There is no phrase there to open');
    const v = await this.until(() => true, 'a Song, Chain or Phrase screen');
    if (v.kind === 'phrase' && !this.at.sure) await this.locateNow();
    const lo = Math.min(track, this.at.track),
      hi = Math.max(track, this.at.track);
    // Option+Left/Right is only predictable when every track on the way has a phrase at this chain step.
    let direct = v.kind === 'phrase' && this.at.row === row && !unread;
    for (let t = lo; direct && t <= hi; t++)
      direct = this.phraseId({ row, chain: this.at.chain, track: t }) !== E;
    if (direct) {
      await this.phraseMove(this.at.track < track ? R : L, Math.abs(track - this.at.track));
    } else {
      await this.songCursor(row, track);
      await this.into('chain');
      if (unread) {
        if (!m.chainLength(c))
          throw new Error(`Chain ${c.toString(16).toUpperCase().padStart(2, '0')} is empty.`);
        chain = Math.min(chain, m.chainLength(c) - 1);
      }
      await this.chainCursor(chain);
      await this.into('phrase');
    }
    await this.phraseMove(this.at.chain < chain ? D : U, Math.abs(chain - this.at.chain));
    await this.cell(step, field);
  }

  // Go to a phrase, do something there, and come back to the same cell on the same screen.
  visit({ row, chain }, act) {
    return this.run(async () => {
      const kind = (await this.until(() => true, 'a Song, Chain or Phrase screen')).kind;
      if (kind === 'groove' || (kind !== 'song' && !this.at.sure)) await this.locateNow();
      const home = { step: 0, field: 0, ...this.at },
        has = t => this.phraseId({ row, chain, track: t }) !== E;
      const track = has(home.track) ? home.track : [0, 1, 2, 3, 4, 5, 6, 7].find(has);
      if (track === undefined) throw new Error('There is no phrase at the start point any more.');
      await this.gotoNow({ row, chain, track, step: home.step ?? 0, field: home.field ?? 0 });
      await act();
      if (kind === 'song' || kind === 'chain') {
        await this.songCursor(home.row, home.track);
        if (kind === 'chain') {
          await this.into('chain');
          await this.chainCursor(home.chain);
        }
      } else await this.gotoNow(home);
    });
  }

  async cell(step, field, col = field < 3 ? field : field * 2 - 3) {
    for (let n = 0; n < 40; n++) {
      const v = await this.until(
        x => x.kind === 'phrase' && x.step !== null && x.col !== null,
        'the phrase cursor'
      );
      this.absorb(v);
      const dy = step - v.step,
        dx = col - v.col;
      if (!dy && !dx) return;
      await this.burst(dy > 0 ? D : U, Math.abs(dy));
      await this.burst(dx > 0 ? R : L, Math.abs(dx));
      // The M8 can show these presses one by one, so wait for the last of them. Counting again on the way there
      // would press too often.
      await this.until(x => x.step === step && x.col === col, 'that step', 250).catch(() => {});
    }
    throw new Error('M8 did not reach that step');
  }

  // Read everything the song uses: all song pages, then every chain and phrase once.
  // Try a few times; a missed or late screen is not a reason to give up on a long read.
  async retry(job) {
    for (let n = 1; ; n++)
      try {
        return await job();
      } catch (e) {
        if (n === 3) throw e;
        await this.send(0);
        await wait(200);
      }
  }

  async rowsNow(track, progress = () => {}) {
    await this.songCursor(0, track);
    for (let page = 1; page < 16; page++) {
      progress(`song rows ${page * 16} of 256`);
      await this.songCursor(page * 16, track);
    }
    await this.songCursor(255, track);
  }

  // Only the Song screen, all of it, and back: rows can have changed out of the app's sight.
  readRows(progress) {
    return this.run(async () => {
      await this.locateNow();
      const { kind } = this.view(),
        home = { ...this.at };
      await this.retry(() => this.rowsNow(home.track, progress));
      if (kind === 'phrase') return this.gotoNow(home);
      await this.songCursor(home.row, home.track);
      if (kind === 'chain') {
        await this.into('chain');
        await this.chainCursor(home.chain);
      }
    });
  }

  async leaveSelection() {
    // the M8 copies it, as always
    if (!this.screen.box()) return;
    await this.tap(OPT);
    for (const end = performance.now() + 900; this.screen.box(); await wait(5))
      if (performance.now() > end) throw new Error('The M8 is still selecting.');
    this.absorb(await this.until(v => v.cursor !== null, 'the screen without a selection'));
  }

  // The phrases on these steps of the chain on the Chain screen, and back.
  readSteps(from, to, progress, stopped = () => false) {
    return this.run(async () => {
      const v = await this.until(x => x.kind === 'chain' && x.cursor !== null, 'the chain screen'),
        ids = v.steps.map(s => s[0]),
        end = ids.indexOf(E),
        last = Math.min(to, (end < 0 ? 16 : end) - 1);
      if (last < from) throw new Error('There are no phrases there.');
      await this.leaveSelection();
      if (!this.at.sure) await this.locateNow();
      if (this.view()?.id !== v.id || !this.at.sure)
        throw new Error('This chain is not in the song yet, so the app cannot go through it.');
      const home = this.at.chain,
        read = new Set(),
        at = this.at;
      await this.chainCursor(from);
      const first = (await this.into('phrase')).id;
      if (first !== ids[from]) throw new Error('The M8 opened a different phrase.');
      read.add(first);
      while (at.chain < last && !stopped() && ids.slice(at.chain + 1, last + 1).some(id => !read.has(id))) {
        const was = at.chain;
        progress(`phrase ${was - from + 2} of ${last - from + 1}`, (was - from + 2) / (last - from + 1));
        await this.phraseMove(D);
        if (at.chain === was) throw new Error('The M8 did not move along the chain.');
        read.add(ids[at.chain]);
      }
      const all = !ids.slice(from, last + 1).some(id => !read.has(id));
      await this.tap(L, SHIFT);
      this.absorb(await this.until(x => x.kind === 'chain' && x.id === v.id, 'the chain screen'));
      await this.chainCursor(home);
      return { chains: 0, phrases: read.size, stopped: !all };
    });
  }

  // area: { from, to, left, right }, only these song rows and tracks.
  // want: { chain(c), phrase(p) }, which of them to read; without it all of them. stopped(): the user does
  // not want to wait for the rest.
  readSong(progress, { area, want, grooves = false, stopped = () => false } = {}) {
    return this.run(async () => {
      if (area) {
        await this.leaveSelection();
        grooves = true;
      }
      await this.locateNow();
      const v0 = this.view(),
        home = { ...this.at },
        m = this.model();
      if (!area) await this.retry(() => this.rowsNow(home.track, progress));
      else
        for (let row = area.from; ; row = Math.min(row + 16, area.to)) {
          await this.retry(() => this.songCursor(row, area.left));
          if (row === area.to) break;
        }
      const chains = new Set(),
        phrases = new Set(),
        todo = new Map(),
        idsOf = c => Array.from({ length: m.chainLength(c) }, (_, i) => m.chainStep(c, i).phrase);
      const due = id => !phrases.has(id) && (!want || want.phrase(id));
      for (let row = area?.from ?? 0; row <= (area?.to ?? 255); row++)
        for (let t = area?.left ?? 0; t <= (area?.right ?? 7); t++) {
          const c = m.chainAt(row, t);
          if (c !== E && !todo.has(c)) todo.set(c, { row, track: t });
        }
      if (want) for (const c of [...todo.keys()]) if (!want.chain(c) && !idsOf(c).some(due)) todo.delete(c);
      let nth = 0;
      for (const [c, { row, track }] of todo) {
        if (stopped()) break;
        nth++;
        await this.retry(async () => {
          progress(`chain ${nth} of ${todo.size}, ${phrases.size} phrases read`, nth / todo.size);
          await this.songCursor(row, track);
          if ((await this.into('chain')).id !== c) throw new Error('The M8 opened a different chain.');
          chains.add(c);
          if (!grooves) {
            // the first phrase is as good a place as any to look at the grooves
            progress('grooves');
            await this.into('phrase');
            await this.groovesNow();
            grooves = true;
            await this.tap(L, SHIFT);
            this.absorb(await this.until(v => v.kind === 'chain', 'the chain screen'));
          }
          const ids = idsOf(c),
            len = ids.length;
          if (!ids.some(due)) return;
          if (this.at.chain >= len) await this.chainCursor(len - 1);
          const first = (await this.into('phrase')).id;
          if (first !== ids[this.at.chain]) throw new Error('The M8 opened a different phrase.');
          phrases.add(first);
          const sweep = async (button, end) => {
            while (
              this.at.chain !== end &&
              (button === U ? ids.slice(end, this.at.chain) : ids.slice(this.at.chain + 1)).some(due) &&
              !stopped()
            ) {
              const from = this.at.chain;
              await this.phraseMove(button);
              if (this.at.chain === from) throw new Error('The M8 did not move along the chain.');
              phrases.add(ids[this.at.chain]);
            }
          };
          await sweep(U, 0);
          await sweep(D, len - 1);
        });
      }
      progress('going back to where you were');
      if (v0.kind === 'phrase') await this.gotoNow(home);
      else await this.songCursor(home.row, home.track);
      if (v0.kind === 'chain') {
        await this.into('chain');
        await this.chainCursor(home.chain);
      }
      return {
        chains: chains.size,
        phrases: phrases.size,
        stopped:
          stopped() &&
          [...todo.keys()].some(c => (!chains.has(c) && (!want || want.chain(c))) || idsOf(c).some(due))
      };
    });
  }
}

export const BUTTONS = { U, D, L, R, SHIFT, OPT };
