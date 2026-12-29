// The debug console. While it is on it keeps what was pressed, what the M8 sent and showed, and what the app
// did and why, for the last ten minutes, and can save that as one text file: first the readable lines, then
// the data to play it all back with.
const KEEP = 10 * 60e3;

const BUTTONS = [
  [0x10, 'Shift'],
  [0x02, 'Option'],
  [0x01, 'Edit'],
  [0x08, 'Start'],
  [0x80, 'Left'],
  [0x40, 'Up'],
  [0x20, 'Down'],
  [0x04, 'Right']
];

const names = m =>
  BUTTONS.filter(([b]) => m & b)
    .map(x => x[1])
    .join('+');

const base64 = bytes => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.slice(i, i + 8192));
  return btoa(s);
};

const two = n => String(n).padStart(2, '0');

export const clock = ms => {
  const d = new Date(performance.timeOrigin + ms);
  return (
    `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.` +
    String(d.getMilliseconds()).padStart(3, '0')
  );
};

export class Log {
  // state() -> everything needed to start playing back from here; show(line, again) puts a line in the
  // console, or changes it
  constructor({ state, idle, show }) {
    this.on = false;
    this.state = state;
    this.idle = idle;
    this.show = show;
    this.clear();
  }

  clear() {
    this.lines = [];
    this.events = [];
    this.states = [];
    this.batch = [];
    this.mask = 0;
    this.down = null;
    this.alone = false;
    this.job = null;
  }

  start() {
    this.clear();
    this.on = true;
    this.check();
  }

  stop() {
    this.on = false;
    this.clear();
  }

  // who: you, m8 or app
  line(who, text) {
    if (!this.on) return null;
    const now = performance.now(),
      last = this.lines.at(-1);
    if (last?.who === who && last.text === text && now - last.last < 1500) {
      last.n++;
      last.last = now;
      this.show(last, true);
      return last;
    }
    const l = { t: now, last: now, who, text, n: 1 };
    this.lines.push(l);
    this.show(l, false);
    return l;
  }

  event(...what) {
    if (this.on) this.events.push([Math.round(performance.now() * 10) / 10, ...what]);
  }
  // The M8's drawing commands, without the ones for the waveform: those come all the time and say nothing.
  packet(p) {
    if (this.on && p[0] !== 0xfc && p.length < 256) this.batch.push(p.length, ...p);
  }

  data() {
    if (this.batch.length) {
      this.event('d', base64(this.batch));
      this.batch = [];
    }
  }

  // Buttons on their way to the M8. byApp: during a job, where only their number is of interest.
  send(m, byApp) {
    if (!this.on) return;
    this.event('b', m, byApp ? 1 : 0);
    const down = m & ~this.mask,
      up = this.mask & ~m;
    this.mask = m;
    if (byApp) {
      if (this.job && down) this.job.presses++;
      return;
    }
    if (this.down && up & this.down.bits) {
      const held = performance.now() - this.down.t;
      if (held > 250) {
        this.down.line.text += ` (held ${(held / 1000).toFixed(1)} s)`;
        this.show(this.down.line, true);
      }
      this.down = null;
    }
    if (down & ~0x12 || (down & 0x02 && m & 0x10) || (down & 0x10 && m & 0x02)) {
      this.alone = false;
      const line = this.line('you', names(m));
      this.down = { line, bits: down, t: performance.now() };
    } else if (down & 0x02) this.alone = true;
    else if (up & 0x02 && this.alone) {
      this.alone = false;
      this.line('you', 'Option');
    }
  }

  // The app is going to move the M8 or take over for a moment.
  begin(text, why) {
    if (this.on) {
      this.line('app', text.replace(/…$/, '') + (why ? `, because ${why}` : ''));
      this.job = { t: performance.now(), presses: 0, text };
    }
  }

  end(problem, news) {
    const j = this.job;
    this.job = null;
    if (!this.on || !j) return;
    this.line(
      'app',
      `${problem ? `Stopped: ${problem}` : 'Done'} (` +
        ((performance.now() - j.t) / 1000).toFixed(1) +
        ` s, ` +
        (j.presses ? `${j.presses} button presses by the app` : 'no buttons pressed') +
        `)${news ? `. Read ${news}` : ''}`
    );
  }

  // Every minute, and soon after another song has been recognised or the app has read a lot. Only in a quiet
  // moment: halfway through a job nothing can be played back.
  tick() {
    if (this.on && this.idle() && (this.due || performance.now() - this.states.at(-1).t > 60e3)) this.check();
  }

  // A point to start playing back from, kept as text so that nothing in it changes any more. Older ones go,
  // with everything before them.
  check() {
    if (!this.on) return;
    this.due = false;
    const now = performance.now();
    this.data();
    this.states.push({ t: Math.round(now * 10) / 10, text: JSON.stringify(this.state()) });
    while (this.states.length > 2 && this.states[1].t < now - KEEP) this.states.shift();
    const from = this.states[0].t;
    this.events = this.events.slice(
      Math.max(
        0,
        this.events.findIndex(e => e[0] >= from)
      )
    );
    this.lines = this.lines.filter(l => l.t >= from).slice(-5000);
  }

  async text(about, head) {
    this.data();
    const zip = new Blob([
      `{"format":1,"origin":${performance.timeOrigin},"saved":${performance.now()}` +
        `,"states":[` +
        this.states.map(s => `{"t":${s.t},"state":${s.text}}`).join() +
        `],"events":${JSON.stringify(this.events)}}`
    ])
      .stream()
      .pipeThrough(new CompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(zip).arrayBuffer());
    return [
      `What was odd: ${about || '(nothing written)'}`,
      head,
      '',
      ...this.lines.map(
        l => `${clock(l.t)}  ${l.who.toUpperCase().padEnd(3)}  ${l.text}${l.n > 1 ? `  x${l.n}` : ''}`
      ),
      '',
      '==== From here on it is data to play this back with. It includes the notes of the song. ====',
      base64(bytes),
      ''
    ].join('\n');
  }
}
