// The app itself: everything the page does. What it leaves to other files:
//   m8screen.js  turns what the M8 sends into its picture and into text
//   m8remote.js  knows where the M8 is in the song, and moves it by pressing its buttons
//   m8song.js    reads .m8s files, and keeps the song
//   m8play.js    works out where each track is while the M8 plays
//   m8log.js     the debug console
//   m8clear.js   what Clear Unused Phrases on the M8 does to a song
//   m8clone.js   which numbers the M8 gives to cloned phrases

// The parts of this file have titles. Search for "// ----" to go through them.

import { parseSong, blankSong, noteName, pitch, hex, EMPTY } from './m8song.js';
import { M8Screen } from './m8screen.js';
import { clearUnused } from './m8clear.js';
import { M8Remote } from './m8remote.js';
import { Playback } from './m8play.js';
import { cloneSteps } from './m8clone.js';
import { Log, clock } from './m8log.js';
const $ = id => document.getElementById(id),
  grid = $('grid');
let songGroove = 0,
  song,
  showFx = true,
  shown = '';

const playback = new Playback({
  model: () => song?.forPlay ?? song,
  first: () => songGroove,
  groove: n => song.groove(n),
  fx: (p, s) => (p === EMPTY ? [] : (live.get(p)?.[s] ?? fileFields(p, s)).slice(3))
});

const signs = new Map(); // phrase number -> the M8's own sign for one that is used more than once: ^ or *
let mutes = []; // per track: M muted, S solo, as the M8 shows it
const live = new Map(); // phrase number -> rows read off the M8's screen; these win over the file
// part: of an effect, 0 is its name and 1 its number
const cur = { row: 0, chain: 0, step: 0, track: 0, field: 0, part: 0 };

// ---- debug console: see m8log.js. why: what the next job is for, in words, for its line there ----
let lostSong = '';
const log = new Log({ state: logState, idle: () => !mask && !remote.busy && !recognising, show: showLine });

let why = '',
  lostWhy = '',
  unread = '',
  changed = [],
  playingLine = false,
  workedOut = false;

const place = (at, t = at.track) => `${placeName(at)} track ${t + 1}`,
  plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

function logState() {
  const model = song && { rows: [], chains: [], marks: [], grooves: [] };
  if (model) {
    for (let r = 0; r < 256; r++) {
      const row = Array.from({ length: 8 }, (_, t) => song.chainAt(r, t));
      if (row.some(c => c !== EMPTY)) model.rows.push([r, row]);
      if (song.marks(r)) model.marks.push([r, song.marks(r)]);
    }
    for (let c = 0; c < EMPTY; c++) {
      const steps = stepsOfChain(c);
      if (steps.some(s => s[0] !== EMPTY)) model.chains.push([c, steps]);
    }
    if (song.groovesRead()) for (let n = 0; n < 32; n++) model.grooves.push([n, song.groove(n)]);
  }
  const sets = o =>
    o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v instanceof Set ? [...v] : v]));
  return {
    model,
    blank: !!song?.blank,
    live: [...live],
    signs: [...signs],
    have: sets(have),
    doubt: sets(doubt),
    guess: [...guess].map(([c, g]) => [c, { ...g, was: [...g.was], read: [...g.read] }]),
    identity,
    songGroove,
    startAt,
    rowsDue,
    passed,
    triedGrooves,
    ask,
    met: [...met],
    before: sets(before),
    parts: [...parts],
    since: [...since],
    seen: [...seen],
    dirty,
    card,
    folder,
    saveTo,
    loading,
    remote: {
      at: remote.at,
      rowSure: remote.rowSure,
      kind: remote.kind,
      seen: remote.seen,
      going: remote.going,
      sig: remote.sig
    },
    cur,
    still,
    left,
    look,
    picked,
    follow,
    mode,
    mutes,
    connected: !!source,
    sincePress: Math.round(performance.now() - lastPress),
    project,
    replaced,
    renamed,
    loaded: [...loaded],
    showFx,
    opens,
    noted,
    map: !$('map').hidden,
    mapIn,
    duplicate,
    corner: CORNER(),
    binds,
    window: [innerWidth, innerHeight],
    screen: screen.save()
  };
}

function showLine(l, again) {
  const box = $('lines'),
    low = box.scrollHeight - box.scrollTop - box.clientHeight < 30,
    text =
      `${clock(l.t).padEnd(14)}` +
      { you: 'You', m8: 'M8', app: 'App' }[l.who].padEnd(5) +
      `${l.text}${l.n > 1 ? `  ×${l.n}` : ''}`;
  if (again && l.div) l.div.textContent = text;
  else {
    l.div = document.createElement('div');
    l.div.className = l.who;
    l.div.textContent = text;
    box.append(l.div);
    while (box.children.length > 600) box.firstChild.remove();
  }
  if (low) box.scrollTop = box.scrollHeight; // stays put while reading further up
}

// Something was taken in from the M8's screen. During a job only counted, as there can be hundreds.
function took(kind, text) {
  if (!log.on) return;
  if (log.job) {
    const n = (log.job.took ??= {});
    n[kind] = (n[kind] ?? 0) + 1;
  } else log.line('app', text());
}

function setDebug(on) {
  if (on === log.on) return;
  $('lines').replaceChildren();
  $('debug').hidden = !on;
  $('debugger').setAttribute('aria-pressed', on);
  if (on) {
    log.start();
    log.line(
      'app',
      source
        ? `Logging. ` +
            (identity
              ? `Connected, song ${identity.name || 'without a name'}, file ${identity.id}`
              : 'Connected')
        : 'Logging. Not connected'
    );
  } else log.stop();
  try {
    localStorage.setItem('debug', on ? 'on' : 'off');
  } catch {
    /* until the app closes */
  }
  fit();
}

function smallDebug(on) {
  // one line high, so that it can stay on while working
  $('debug').classList.toggle('small', on);
  $('less').textContent = on ? 'Something odd?' : 'Smaller';
  $('lines').scrollTop = $('lines').scrollHeight;
  fit();
  try {
    localStorage.setItem('debugsmall', on ? 'on' : 'off');
  } catch {
    /* until the app closes */
  }
}

$('less').onclick = () => {
  const on = !$('debug').classList.contains('small');
  smallDebug(on);
  if (!on) $('odd').focus();
};

const toggleDebug = () => setDebug(!log.on);
$('debugger').onclick = toggleDebug;

$('debug').querySelector('form').onsubmit = async e => {
  e.preventDefault();
  const about = $('odd').value.trim(),
    out = $('logged');
  if (about) log.line('you', `Wrote: ${about}`);
  // the state at the end goes along too
  out.textContent = 'Saving…';
  log.check();
  const head =
    `Saved: ${new Date().toLocaleString()}   Song: ` +
    (identity ? `${identity.name || 'no name'} (${identity.id}.m8a)` : 'not recognised') +
    `   Build: BUILD   Window: ${innerWidth}x${innerHeight}`;
  const file = await log
    .text(about, head)
    .then(text => fetch('/api/log', { method: 'POST', body: JSON.stringify({ song: identity?.name, text }) }))
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
  out.textContent = file ? `Saved as ${file.file}` : 'Could not save the log.';
  if (file) {
    $('odd').value = '';
    $('odd').blur();
  }
};

setInterval(() => log.tick(), 250);
// the keys are the M8's again
$('odd').onkeydown = e => {
  if (e.key === 'Escape') $('odd').blur();
};
const LEAVE = 'To leave: Esc, or click the grid.';
$('odd').onfocus = () => {
  $('logged').textContent = LEAVE;
};
$('odd').onblur = () => {
  if ($('logged').textContent === LEAVE) $('logged').textContent = '';
};

// So does a click anywhere else. The grid and the map keep the browser from doing that by itself.
addEventListener(
  'mousedown',
  e => {
    const a = document.activeElement;
    if (/^(SELECT|TEXTAREA)$/.test(a?.tagName) && !a.contains(e.target)) a.blur();
  },
  true
);

addEventListener('error', e =>
  log.line('app', `ERROR ${e.message} (${(e.filename ?? '').split('/').pop()}:${e.lineno})`)
);
addEventListener('unhandledrejection', e => log.line('app', `ERROR ${e.reason?.stack ?? e.reason}`));

for (const type of ['keydown', 'keyup'])
  addEventListener(
    type,
    e => {
      if (!e.repeat && e.target.tagName !== 'TEXTAREA') log.event('k', type, e.code, +e.shiftKey, +e.ctrlKey);
    },
    true
  );

for (const type of ['mousedown', 'mouseup', 'click', 'wheel'])
  addEventListener(
    type,
    e => {
      if (!e.target.closest?.('#debug'))
        log.event('m', type, e.clientX, e.clientY, e.button, e.detail, e.deltaY ?? 0);
    },
    { capture: true, passive: true }
  );

const typing = e => /^(SELECT|TEXTAREA)$/.test(e.target.tagName); // these keep their keys for themselves
let shownLine = '',
  messageLine = '';

function logScreen() {
  // a finished picture: another page, or another message at the bottom
  if (!log.on) return;
  const v = remote.view(),
    message = screen.text(0, 23, 40).trim(),
    page = v
      ? `${v.kind[0].toUpperCase()}${v.kind.slice(1)}` +
        (v.id === undefined || v.kind === 'song' ? '' : ' ' + hex(v.id)) +
        (v.track != null ? `, track ${v.track + 1}` : '')
      : screen.title() || 'a screen without a title';
  if (page !== shownLine) {
    shownLine = page;
    if (!log.job)
      log.line(
        'm8',
        `Shows ${page}` +
          (v && v.kind !== 'song' && remote.at.sure && v.track === remote.at.track
            ? ` (at ${place(remote.at)})`
            : '')
      );
  }
  if (message !== messageLine) {
    messageLine = message;
    if (message) log.line('m8', `Says "${message}"`);
  }
}

function logCells(cells, places) {
  // what the grid shows as unread, and cells that change and change back
  if (!log.on || remote.busy) return;
  const now = performance.now(),
    ids = new Set();
  if (song.blank)
    for (const p of places)
      for (let t = 0; p && t < 8; t++) {
        const x = phraseAt(p, t);
        if (x.phrase !== EMPTY && !live.has(x.phrase)) ids.add(hex(x.phrase));
      }
  for (const p of places)
    for (let t = 0; p && t < 8; t++) {
      const x = phraseAt(p, t);
      if (x.unread) ids.add('chain ' + hex(x.c));
    }
  const list = [...ids].sort().join(' ');
  if (list !== unread) {
    unread = list;
    log.line(
      'app',
      list
        ? `Shows ??? for ${/^chain/.test(list) ? '' : 'phrase '}` +
            `${list.replace(/ (?=chain)/g, ', ')}: not seen on the M8 yet`
        : 'No ??? left on screen'
    );
  }
  cells.forEach((html, n) => {
    const was = changed[n],
      text = html.replace(/<[^>]*>/g, '');
    if (was?.text === text) return;
    if (was?.before === text && now - was.t < 400 && now - lastPress > 400 && n % 9)
      log.line(
        'app',
        `FLICKER: ` +
          (places[Math.floor(n / 9)] ? place(places[Math.floor(n / 9)], (n % 9) - 1) : 'a cell') +
          ` changed and changed back within ${Math.round(now - was.t)} ms`
      );
    changed[n] = { text, before: was?.text, t: now };
  });
}

// ---- colours: the M8's own theme, read off its screen and remembered for when it is not connected ----
let theme = {},
  themeAt = 0,
  themeSeen = '';

const light = c =>
  c
    .split(',')
    .map(v => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);

const contrast = (a, b) => {
  const [x, y] = [light(a), light(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
// Note colours: one for each letter, whatever the octave. A sharp has its letter's colour, darker.
const HUES = { C: 25, D: 60, E: 100, F: 145, G: 200, A: 265, B: 325 };

// Row highlight: the background a little lighter, or a little darker in a light theme.
const bandOf = (bg, dark) =>
  bg
    .split(',')
    .map(v => Math.round(dark ? +v + (255 - v) * 0.09 : v * 0.94))
    .join();

let shades = [],
  noted = false,
  repaint = () => {},
  band = bandOf('0,0,0', true);

function shade(dark) {
  shades = 'C C# D D# E F F# G G# A A# B'
    .split(' ')
    .map(n => `oklch(${n[1] ? (dark ? 0.58 : 0.32) : dark ? 0.84 : 0.5} .15 ${HUES[n[0]]})`);
  shades.forEach((c, i) => document.documentElement.style.setProperty('--n' + i, c));
}

shade(true);

function useTheme(seen) {
  const next = { ...theme },
    changed = ['bg', 'white', 'purple', 'mid'].some(k => seen[k] && theme[k] && seen[k] !== theme[k]);
  // the marker colour of the last theme; the new one shows once something plays
  if (changed && !seen.teal) delete next.teal;
  for (const [k, c] of Object.entries(seen)) if (c) next[k] = c;
  if (!next.bg || JSON.stringify(next) === JSON.stringify(theme)) return;
  theme = next;
  const { bg, white, purple, mid, pink, dim } = theme,
    dark = light(bg) < 0.18;
  // Text of the app itself has to stay readable, whatever the theme uses its colours for.
  const ink =
    [white, purple, pink, mid].find(c => c && contrast(c, bg) >= 4.5) ?? (dark ? '244,240,255' : '16,12,24');
  const teal = [theme.teal, dark ? '56,224,200' : '0,120,105'].find(c => c && contrast(c, bg) >= 2) ?? ink;
  for (const [k, c] of Object.entries({ bg, white, purple, mid, pink, dim, ink, teal }))
    if (c) document.documentElement.style.setProperty('--' + k, `rgb(${c})`);
  band = bandOf(bg, dark);
  shade(dark);
  repaint();
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  window.chrome?.webview?.postMessage(bg + ' ' + ink); // the title bar of m8-array.exe
  try {
    localStorage.setItem('theme', JSON.stringify(theme));
  } catch {
    /* not remembered, then */
  }
}

try {
  useTheme(JSON.parse(localStorage.getItem('theme')) ?? {});
} catch {
  /* starts with the built-in colours */
}

// A place is (song row, chain step). Tracks are aligned by place, so a shorter chain leaves a gap.
function move(place, dir) {
  let { row, chain } = place;
  if (dir > 0 && chain + 1 < song.rowLength(row)) return { row, chain: chain + 1 };
  if (dir < 0 && chain > 0) return { row, chain: chain - 1 };
  for (row += dir; row >= 0 && row < 256; row += dir) {
    const n = song.rowLength(row);
    if (n) return { row, chain: dir > 0 ? 0 : n - 1 };
  }
  return null;
}

// chains of which only the first phrase is known: the M8 showed that, but not the chain
const parts = new Set();
// 05.01: song row 05, chain step 1, as the M8 numbers them
const placeName = ({ row, chain }) => hex(row) + '.' + hex(chain);
let startAt = null; // where Ctrl+Space plays from
const isStart = p => startAt?.row === p.row && startAt.chain === p.chain;

const phraseAt = (place, t) => {
  const c = song.chainAt(place.row, t);
  if (c === EMPTY) return { c, phrase: EMPTY, transpose: 0 };
  // unread: there may be a phrase here, but the M8 has not shown the chain yet
  const s = song.chainStep(c, place.chain);
  return { c, ...s, unread: s.phrase === EMPTY && !!song.unread?.(c) };
};

const fileFields = (p, s) => {
  const x = song.step(p, s),
    h = v => (v === EMPTY ? '--' : hex(v));
  return [noteName(x.note), h(x.vel), h(x.inst), ...x.fx.map(([c, v]) => song.fxName(c, p, s) + hex(v))];
};

const UNREAD = ['???', '??', '??', '-----', '-----', '-----'];
// Text from a file goes into the page as text only, never as HTML.
const safe = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fields = (p, s, n) =>
  (live.get(p)?.[s] ?? (song.blank ? UNREAD : fileFields(p, s)))
    .slice(0, n)
    .map(t => [t, !/^(--|\?\?)/.test(t)]);
// How much of a step a track shows. The same for all tracks, whatever is in them, so that nothing in the grid
// moves while editing.
// lanes: how many effects all tracks show while the effects are hidden, see fit()
let lanes = 0;
const colsOf = () => (showFx ? 6 : 3 + lanes),
  widthOf = () => (showFx ? 27 : 9 + 6 * lanes); // fields, and letters
// with the effects hidden, the live phrase still shows the others while the M8's cursor is in there
function reach() {
  const col = screen.phrase()?.col ?? 0;
  return col > 2 ? 9 + 6 * Math.max(opens, Math.ceil((col - 2) / 2)) : 0;
}
// The phrase the M8 showed last, with its sign. On its other screens the sign cannot be seen, but it stays
// true until something is edited there.
let signed = null;

// Every place in the song where a phrase plays, as an edit changes them all. sure: false while parts of the
// song are unread.
function placesOf(phrase) {
  const steps = new Map(),
    at = [];
  let sure = !song.blank || have?.rows.size === 256;
  // Rows and chains can have been removed on the M8 out of the app's sight. For the phrase on its screen the
  // M8's sign is always right, and without ^ no other chain has it. The same goes for the phrase it has just
  // shown.
  const own = song.chainAt(cur.row, cur.track),
    on = source && (screen.phrase() ?? signed);
  const only =
    on &&
    on.id === phrase &&
    on.sign !== '^' &&
    own !== EMPTY &&
    song.chainStep(own, cur.chain).phrase === phrase
      ? own
      : null;
  for (let row = 0; row < 256; row++)
    for (let t = 0; t < 8; t++) {
      const c = song.chainAt(row, t);
      if (c === EMPTY || (only !== null && c !== only)) continue;
      if (!steps.has(c)) {
        steps.set(
          c,
          Array.from({ length: song.chainLength(c) }, (_, i) => i).filter(
            i => song.chainStep(c, i).phrase === phrase
          )
        );
        if (song.blank && !have?.chains.has(c)) sure = false;
      }
      for (const chain of steps.get(c)) at.push(`${placeName({ row, chain })} track ${t + 1}`);
    }
  // The M8's sign also counts chains that are not in the song. With all of the song read, ^ can only mean one
  // of those.
  const more = at.length < 2 && !!signs.get(phrase),
    read = have?.rows.size === 256 && [...steps.keys()].every(c => have.chains.has(c));
  return { at, sure, more, spare: more && read && signs.get(phrase) === '^' };
}

function badge(phrase, { at, sure, more, spare }) {
  // beside the phrase being edited: does an edit here change other places too?
  const n = at.length,
    many = n > 1;
  const narrow = !showFx,
    text = spare
      ? narrow
        ? '+CH'
        : '+unused CH'
      : more
        ? narrow
          ? '×1+'
          : 'shared'
        : narrow
          ? many || !sure
            ? `×${n}${sure ? '' : '+'}`
            : 'unique'
          : many || !sure
            ? `${n}${sure ? '' : '+'} places`
            : 'unique';
  const title =
    (many
      ? `Editing phrase ${hex(phrase)} changes ${n} places in the song:\n` +
        `${at.slice(0, 24).join('\n')}${n > 24 ? `\nand ${n - 24} more` : ''}`
      : spare
        ? `The song has phrase ${hex(phrase)} only here, so an edit changes nothing else you ` +
          `hear. A chain that is not in the song uses it too.`
        : more
          ? `The song has phrase ${hex(phrase)} only here, but the M8 marks it with ` +
            `${safe(signs.get(phrase))}: it is used somewhere else too, probably in a chain that ` +
            `is not in the song. An edit changes that as well.`
          : `Phrase ${hex(phrase)} is used only here in the song.`) +
    (sure
      ? ''
      : '\nParts of the song have not been read yet, so there may be more. Read full song finds them.');
  return (
    `<span class="uses` +
    (many || (more && !spare) ? ' many' : spare ? ' calm' : '') +
    `" style="left:${showFx ? 17.5 : 7.5}ch" title="${title}">${text}</span>`
  );
}

function cell(place, t, i, active) {
  const now = i === MID;
  const width = widthOf(),
    n = colsOf(),
    p = place && phraseAt(place, t),
    at = spot(),
    on = now && t === at.track && place.row === at.row && place.chain === at.chain;
  const has = p && p.phrase !== EMPTY,
    uses = has && on ? placesOf(p.phrase) : null;
  const head =
      (place && mutes[t]
        ? `<span class="ms ${mutes[t]}" title="${mutes[t] === 'M' ? 'Muted' : 'Solo'}">` +
          `${mutes[t]}</span>`
        : '') +
      (`<span class="h">` +
        (has
          ? `${t + 1} PH ${hex(p.phrase)}${guess.has(p.c) ? '?' : ''}` +
            (showFx ? ` CH ${hex(p.c)} T${parts.has(p.c) ? '??' : hex(p.transpose)}` : '')
          : p?.unread
            ? `${t + 1} PH ??${showFx ? ` CH ${hex(p.c)} T??` : ''}`
            : `${t + 1}`
        ).padEnd(width) +
        `</span>${uses ? badge(p.phrase, uses) : ''}\n`),
    lines = [];
  for (let s = 0; s < 16; s++) {
    const line =
      has || p?.unread
        ? (has ? fields(p.phrase, s, n) : UNREAD.slice(0, n).map(t => [t, false]))
            .map(([txt, set], f) => {
              const tag = on && s === cur.step && f === cur.field ? 'b' : set ? 'i' : 's',
                p = f || tag !== 'i' ? -1 : pitch(txt);
              if (p >= 0) return `<i class="n${p}">${safe(txt)}</i>`;
              if (tag === 'i' || f < 3) return `<${tag}>${safe(txt)}</${tag}>`;
              const half = (tag === 'b' ? [0, 1] : []).map(x => x === cur.part),
                [name, number] = [half[0] ? 'b' : set ? 'i' : 's', half[1] ? 'b' : set ? 'i' : 'u'];
              return `<${name}>${safe(txt.slice(0, 3))}</${name}><${number}>${safe(txt.slice(3))}</${number}>`;
            })
            .join(' ') + ' '.repeat(width - (6 * n - 9))
        : !place
          ? ' '.repeat(width)
          : `<${on && s === cur.step ? 'b' : 's'}>---</${on && s === cur.step ? 'b' : 's'}>` +
            ' '.repeat(width - 3);
    lines.push(`<span class="${now && s === cur.step ? 'l row' : 'l'}">${line}</span>`);
  }
  // the cursor's own place is no duplicate, also when the view has moved on
  const same =
    has && p.phrase === active && !(t === at.track && place.row === at.row && place.chain === at.chain);
  return {
    start:
      `<div data-i="${i}" data-t="${t}" class="cell${place && (t || !showFx) ? ' num' : ''}` +
      `${now ? ' now' : ''}${on ? ' on' : ''}` +
      (uses && (uses.at.length > 1 || (uses.more && !uses.spare)) ? ' shared' : '') +
      `${same ? ' same' : ''}">${head}`,
    lines,
    end: '\n</div>'
  };
}

const htmlOf = c => (typeof c === 'string' ? c : c.start + c.lines.join('\n') + c.end);

function write(e, c, was) {
  // e: this cell in the page, was: what is in it now
  if (typeof c === 'string' || typeof was === 'string' || c.start !== was.start) {
    if (htmlOf(c) !== htmlOf(was)) e.outerHTML = htmlOf(c);
    return;
  }
  let steps;
  c.lines.forEach((l, s) => {
    if (l !== was.lines[s]) (steps ??= [...e.getElementsByClassName('l')])[s].outerHTML = l;
  });
}

const MID = 2;

function places(mid = middle()) {
  // Past the end of the song come its next, still empty, rows.
  const down = p => p && (move(p, 1) ?? (p.row < 255 ? { row: p.row + 1, chain: 0 } : null));
  const a = move(mid, -1),
    z = down(mid);
  return [a && move(a, -1), a, mid, z, down(z)];
}

// The phrase shown in the middle: the cursor's, or the playing one when following.
let follow = false,
  look = null; // look: where the mouse wheel has taken the view
// On the M8's Song screen the cursor travels a lot while parts are rearranged, so there the view stays where
// the last phrase or chain left it. Only the map shows the cursor. still: that place, or null on the other
// screens; left: the last place edited.
let still = null,
  left = null;
const spot = () => still ?? cur;

function hold(kind) {
  if (kind === 'song') still ??= left ?? { row: cur.row, chain: cur.chain, track: cur.track };
  else if (kind) {
    still = null;
    left = { row: cur.row, chain: cur.chain, track: cur.track };
  }
}

function middle() {
  if (look) return look;
  const at = spot(),
    h =
      follow &&
      (playback.tracks?.[at.track]?.on ? playback.tracks[at.track] : playback.tracks?.find(h => h.on));
  return h ? { row: h.row, chain: h.chain } : { row: at.row, chain: at.chain };
}

const STEPS = [...'0123456789ABCDEF'].join('\n');
let built = []; // the cells in the grid as last written, so that only changed ones are written again

function render() {
  if (!song) return;
  const here = middle(),
    active = phraseAt(spot(), spot().track).phrase;
  const cells = places(here).flatMap((place, i) => [
    `<div class="cell${place ? ' steps' : ''}${i === MID ? ' now' : ''}` +
      (place?.chain === 0
        ? ' first'
        : place && (place.chain === 1 || place.chain === song.rowLength(place.row) - 1)
          ? ' edge'
          : '') +
      `">${place ? '<span class="beat"></span>' : ''}` +
      (!place
        ? ''
        : isStart(place)
          ? `<span class="start" title="Start point: Ctrl+Space plays from here">${placeName(place)}</span>`
          : placeName(place)) +
      `\n${showFx ? STEPS : ''}</div>`,
    ...Array.from({ length: 8 }, (_, t) => cell(place, t, i, active))
  ]);
  if (grid.children.length !== cells.length || built.length !== cells.length)
    grid.innerHTML = cells.map(htmlOf).join('');
  else cells.forEach((c, n) => write(grid.children[n], c, built[n]));
  built = cells;
  if (log.on) logCells(cells.map(htmlOf), places(here));
  shown = here.row + ',' + here.chain;
  redrawHeads();
  drawMap();
  $('pos').textContent =
    `song row ${hex(cur.row)} · chain step ${cur.chain.toString(16).toUpperCase()} · ` +
    `track ${cur.track + 1} · ` +
    (song.blank ? 'read from the M8' : 'fw ' + song.version);
  const at = spot(),
    now = [
      here.row,
      here.chain,
      at.row,
      at.chain,
      at.track,
      mode,
      showFx,
      lanes,
      reach(),
      picked && JSON.stringify(picked),
      CORNER(),
      follow,
      cur.row
    ].join();
  if (now !== lying || mapHtml !== lyingMap) {
    lying = now;
    lyingMap = mapHtml;
    fit();
  } else reveal();
}

// what the places of the M8's picture, the marked spot and the map depend on, besides the size of the window
let lying = '',
  lyingMap = '';
// ---- song map: every row of the song, small, with the current one marked ----
const map = $('map');
let mapHtml = '',
  mapAt = '';
// Where it is: in the corner over the grid, or on the side in full height. While Ctrl is held, the one in the
// corner reaches up over the grid.
const MAPS = ['corner', 'side', 'off'];
// The map and Corner view are remembered twice: for the tracks with their effects, and without.
let layouts = {};
try {
  layouts = JSON.parse(localStorage.getItem('layouts')) ?? {};
} catch {
  /* none yet */
}
function keepLayout() {
  layouts[showFx ? 'fx' : 'nofx'] = { map: mapIn, corner: CORNER() };
  try {
    localStorage.setItem('layouts', JSON.stringify(layouts));
  } catch {
    /* until the app closes */
  }
}

let mapIn = 'corner',
  peeking = false,
  peekSoon = 0;

try {
  mapIn = MAPS.find(m => m === (layouts.fx?.map ?? localStorage.getItem('map'))) ?? 'corner';
} catch {
  /* the corner, then */
}

function hasNotes(c) {
  // the M8's Song screen shows chains without notes in blue
  for (let i = 0; i < song.chainLength(c); i++) {
    const p = song.chainStep(c, i).phrase,
      rows = live.get(p);
    if (!rows && song.blank) return true; // not read yet
    for (let s = 0; s < 16; s++)
      if (rows ? /^[A-G]/.test(rows[s][0]) : song.step(p, s).note < 0x80) return true;
  }
  return false;
}

let stamp = 0,
  mapOf = ''; // stamp: goes up when something in the song changes

function drawMap() {
  if (!song || (mapIn === 'off' && !trip && !peeking)) {
    map.hidden = true;
    map.replaceChildren();
    mapHtml = '';
    return;
  }
  const now = [stamp, cur.row, startAt?.row].join();
  if (now === mapOf && !map.hidden && mapHtml) return markMap();
  mapOf = now;
  const kind = new Map(),
    rows = [];
  let last = 0;
  for (let r = 0; r < 256; r++) for (let t = 0; t < 8; t++) if (song.chainAt(r, t) !== EMPTY) last = r;
  for (let r = 0; r <= Math.max(last, cur.row); r++)
    rows.push(
      `<div data-r="${r}">${startAt?.row === r ? `<span class="start">${hex(r)}</span>` : hex(r)}` +
        Array.from({ length: 8 }, (_, t) => {
          const c = song.chainAt(r, t);
          if (c !== EMPTY && !kind.has(c)) kind.set(c, hasNotes(c) ? 'n' : 'q');
          return (
            ` <span data-t="${t}" class="` +
            (c === EMPTY ? 'none' : (song.marks(r) >> t) & 1 ? 'mark' : kind.get(c)) +
            `">${c === EMPTY ? '--' : hex(c)}</span>`
          );
        }).join('') +
        '</div>'
    );
  const html = rows.join('');
  if (html !== mapHtml) {
    map.innerHTML = mapHtml = html;
    mapAt = '';
    $('rows').textContent = `${last + 1} row${last ? 's' : ''}`;
  }
  map.hidden = false;
  markMap();
}

function markMap() {
  if (map.hidden || !song) return;
  const view = middle().row,
    on = playback.tracks?.filter(h => h.on) ?? [],
    key = [
      cur.row,
      cur.track,
      view,
      ...on.map(h => h.track + ':' + h.row),
      trip && 'to' + trip.to.track
    ].join();
  if (key === mapAt) return;
  const moved = mapAt.split(',')[0] !== String(cur.row) || mapAt.split(',')[2] !== String(view);
  mapAt = key;
  map
    .querySelectorAll('.here,.view,.at,.playing,.go')
    .forEach(e => e.classList.remove('here', 'view', 'at', 'playing', 'go'));
  map.children[view]?.classList.add('view');
  map.children[cur.row]?.classList.add('here');
  map.children[cur.row]?.querySelector(`[data-t="${cur.track}"]`)?.classList.add('at');
  for (const h of on) map.children[h.row]?.querySelector(`[data-t="${h.track}"]`)?.classList.add('playing');
  map.classList.toggle('trip', !!trip);
  if (trip) map.children[trip.to.row]?.querySelector(`[data-t="${trip.to.track}"]`)?.classList.add('go');
  if (moved) scrollMap();
}

function scrollMap() {
  // keep the row in view, with a few rows around it
  const e = map.children[trip ? trip.to.row : still && !follow ? cur.row : middle().row];
  if (!e) return;
  const lh = e.offsetHeight,
    top = e.offsetTop,
    room = Math.min(mapIn === 'side' ? 8 : 3, Math.floor(map.clientHeight / lh / 3)) * lh;
  if (top - room < map.scrollTop) map.scrollTop = top - room;
  else if (top + lh + room > map.scrollTop + map.clientHeight)
    map.scrollTop = top + lh + room - map.clientHeight;
}

function placeMap() {
  // below the middle phrases, on the right unless that hides the track being worked on
  if (map.hidden) return;
  if (mapIn === 'side') {
    map.style.cssText = '';
    return scrollMap();
  }
  const stage = $('stage').getBoundingClientRect(),
    mid = grid.querySelector(`[data-i="${MID}"][data-t="0"]`)?.getBoundingClientRect();
  if (!mid) return;
  const room = stage.bottom - mid.bottom - 24,
    size = Math.max(9, Math.min(Math.max(13, parseFloat(grid.style.fontSize) * 1.1), room / (8 * 1.22))),
    lh = size * 1.22;
  Object.assign(map.style, {
    fontSize: size + 'px',
    maxHeight:
      (peeking || trip
        ? Math.max(4, Math.floor((stage.height - 24) / lh))
        : Math.max(4, Math.min(8, Math.floor(room / lh)))) *
        lh +
      'px'
  });
  const c = grid.querySelector(`[data-i="${MID}"][data-t="${spot().track}"]`)?.getBoundingClientRect(),
    left = c && c.right > stage.right - map.offsetWidth - 20;
  map.style.left = left ? '12px' : 'auto';
  map.style.right = left ? 'auto' : '12px';
  scrollMap();
}

function showMap(to) {
  mapIn = to;
  const side = to === 'side';
  document.body.classList.toggle('map-side', side);
  $(side ? 'side' : 'stage').append(map);
  $('showmap').setAttribute('aria-pressed', to !== 'off');
  mapHtml = '';
  if (song) {
    drawMap();
    fit();
  }
}

function peek(on) {
  clearTimeout(peekSoon);
  if (on === peeking || (on && mapIn === 'side')) return;
  peeking = on;
  map.classList.toggle('peek', on);
  mapHtml = '';
  if (song) {
    drawMap();
    placeMap();
  }
}

const toggleMap = () => {
  showMap(MAPS[(MAPS.indexOf(mapIn) + 1) % 3]);
  keepLayout();
};

$('showmap').onclick = toggleMap;
// How the other places with the phrase under the cursor are marked: an edit changes them all.
const DUPLICATES = ['tint', 'frame', 'off'];
let duplicate = 'tint';

try {
  duplicate = DUPLICATES.find(d => d === localStorage.getItem('duplicate')) ?? 'tint';
} catch {
  /* tint, then */
}

const showDuplicates = () => {
  for (const d of DUPLICATES) document.body.classList.toggle('dup-' + d, d === duplicate);
  $('frame').textContent = `Duplicate ${duplicate}`;
  $('frame').setAttribute('aria-pressed', duplicate !== 'off');
};

const nextDuplicate = () => {
  duplicate = DUPLICATES[(DUPLICATES.indexOf(duplicate) + 1) % 3];
  showDuplicates();
  try {
    localStorage.setItem('duplicate', duplicate);
  } catch {
    /* until the app closes */
  }
};

$('frame').onclick = nextDuplicate;
showDuplicates();

// One click looks at that place and marks it; Enter or a double-click moves the M8 there, as in the grid.
map.addEventListener('mousedown', e => {
  e.preventDefault();
  const cell = e.target.closest('[data-t]'),
    line = e.target.closest('[data-r]');
  if (!line || !song) return;
  const row = +line.dataset.r;
  if (!song.rowLength(row)) return;
  const track =
    cell && song.chainAt(row, +cell.dataset.t) !== EMPTY
      ? +cell.dataset.t
      : song.chainAt(row, cur.track) !== EMPTY
        ? cur.track
        : [...Array(8).keys()].find(t => song.chainAt(row, t) !== EMPTY);
  const to = { row, chain: 0, track, step: 0, field: 0 };
  lookAt(to);
  if (source && e.detail === 2) goPicked();
});

function lookAt(to) {
  // the M8 itself stays where it is until Enter
  setFollow(false);
  if (source) {
    picked = to;
    look = { row: to.row, chain: to.chain };
  } else Object.assign(cur, to);
  render();
  reveal(to.track);
  placeMap();
  arrange();
  if (!source) grid.focus();
}

const CORNER = () => document.body.classList.contains('corner');
let fitted = '',
  relaid = false,
  wide = false; // wide: the tracks do not all fit, so the grid scrolls sideways

// One size for the letters, set by the window alone: the largest at which all 8 tracks fit across it, and the
// middle phrase plus most of its neighbours fit down. What is open beside or below the tracks takes room,
// never size: then they scroll sideways.
// With the effects hidden, one or two of them can stay in view on all tracks (opens, 3 means none). The letters
// may get up to a tenth smaller for that. As many as fit are shown, so that nothing has to scroll for them.
function roomFor(across, down, w) {
  if (showFx) return { size: sizeFor(27, across, down), fits: 0 };
  const e = grid.querySelector('[data-t]'),
    // the width of a letter, as part of its height
    ratio = e ? e.getBoundingClientRect().width / widthOf() / parseFloat(grid.style.fontSize) || 0.55 : 0.55,
    usual = sizeFor(9, across, down),
    sizeWith = n => Math.min(usual, (across - 24) / (lettersIn(9 + 6 * n) * ratio));
  let most = opens < 3 ? opens : 0;
  while (most && sizeWith(most) < usual * 0.9) most--;
  const size = most ? sizeWith(most) : usual;
  let fits = most;
  while (fits && lettersIn(9 + 6 * fits) * ratio * size + 20 > w + 1) fits--;
  return { size, fits };
}

const lettersIn = width => 5 + 8 * (width + 2.4);

function sizeFor(width, across, down) {
  const size = Math.max(8, Math.min(28, (across - 24) / (lettersIn(width) * 0.55), down / (44 * 1.22))),
    whole = (down - 26) / (51 * 1.22); // shows the phrases above and below completely
  return whole > size * 0.9 ? Math.max(8, Math.min(size, whole)) : size;
}

function fit() {
  // below the header
  const { clientWidth: w, clientHeight: h } = $('stage'),
    across = innerWidth,
    down = innerHeight - 30;
  // nothing else changes how much room the text has
  const key = [across, down, w, h, showFx, opens, window.devicePixelRatio, !!grid.children.length].join();
  if (key !== fitted) {
    const room = roomFor(across, down, w);
    if (room.fits !== lanes && !relaid) {
      lanes = room.fits;
      cur.field = Math.min(colsOf() - 1, cur.field);
      titles();
      // comes back here with the other number of columns
      if (song) {
        relaid = true;
        render();
        relaid = false;
        return;
      }
    }
    fitted = key;
    seenAt = '';
    const chars = lettersIn(widthOf());
    let { size } = room;
    grid.style.fontSize = size + 'px';
    // with letters wider than usual
    const needs = () =>
      20 + (chars * (grid.querySelector('[data-t]')?.getBoundingClientRect().width ?? 0)) / widthOf();
    for (let i = 0; i < 20 && size > 8 && needs() > across; i++)
      grid.style.fontSize = (size = Math.max(8, size - 0.1)) + 'px';
    const most = Math.floor($('stage').getBoundingClientRect().width);
    grid.style.setProperty('--w', most + 'px');
    // the row highlight runs on to the last track
    wide = grid.scrollWidth > w;
    grid.style.setProperty('--w', (wide ? grid.scrollWidth : most) + 'px');
    $('stage').classList.toggle('wide', wide);
  }
  reveal();
  placeMap();
  arrange();
}

// Brings the track being worked on into view, when its cursor moves or the room for the tracks changes; not
// after scrolling by hand.
let seenAt = '';

function reveal(track) {
  const at = spot(),
    key = [at.row, at.chain, at.track, cur.step, cur.field, cur.part].join();
  if (!wide) return;
  if (track === undefined) {
    if (look) {
      seenAt = '';
      return;
    }
    if (key === seenAt) return;
    seenAt = key;
    track = at.track;
  }
  const c = grid.querySelector(`[data-i="${MID}"][data-t="${track}"]`)?.getBoundingClientRect(),
    g = grid.getBoundingClientRect();
  if (!c) return;
  const gap = (2.4 * c.width) / widthOf(); // its step numbers are in there
  if (!track) grid.scrollLeft = 0;
  else if (c.left - gap < g.left) grid.scrollLeft -= g.left - c.left + gap;
  else if (c.right + gap > g.right) grid.scrollLeft += c.right - g.right + gap;
}

// Moving around while no M8 is connected: the same keys as on the M8, doing the same things.
const chainEnd = () => song.chainLength(song.chainAt(cur.row, cur.track));

// Up or down the chain, and past its end into the next song row of this track. Holding the key stops at the
// end.
function hop(dir, step, repeat) {
  const n = chainEnd(),
    to = Math.min(cur.chain, n) + dir;
  if (to >= 0 && to < n) {
    cur.chain = to;
    cur.step = step;
    return;
  }
  if (repeat) return;
  for (let row = cur.row + dir; row >= 0 && row < 256; row += dir) {
    const len = song.chainLength(song.chainAt(row, cur.track));
    if (len) {
      Object.assign(cur, { row, chain: dir > 0 ? 0 : len - 1, step });
      return;
    }
  }
}

function sideways(dir) {
  // to the next track that has something in this song row, on the same step and column
  for (let t = cur.track + dir; t >= 0 && t < 8; t += dir)
    if (song.chainLength(song.chainAt(cur.row, t))) {
      cur.track = t;
      cur.chain = Math.min(cur.chain, chainEnd() - 1);
      return true;
    }
  return false;
}

const down = new Set(); // Z and X, while they are held
addEventListener('keyup', e => down.delete(e.code));
addEventListener('blur', () => down.clear());

addEventListener('keydown', e => {
  if (!song || source || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'KeyZ' || e.code === 'KeyX') {
    down.add(e.code);
    return;
  }
  const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (!dir) return;
  e.preventDefault();
  if (e.shiftKey || down.has('KeyX')) return; // on the M8 these change screens and values
  const option = down.has('KeyZ'),
    upDown = e.key === 'ArrowDown' || e.key === 'ArrowUp';
  if (option) upDown ? hop(dir, cur.step, e.repeat) : sideways(dir);
  else if (!upDown) {
    // the stops the M8 has
    const last = showFx ? 8 : 2 + 2 * lanes,
      to = (cur.field < 3 ? cur.field : cur.field * 2 - 3 + cur.part) + dir;
    const stop = n => {
      cur.field = n < 3 ? n : (n + 3) >> 1;
      cur.part = n < 3 ? 0 : (n + 1) % 2;
    };
    if (to >= 0 && to <= last) stop(to);
    else if (!e.repeat && sideways(dir)) stop(dir > 0 ? 0 : last);
  } else if (cur.step + dir >= 0 && cur.step + dir < 16) cur.step += dir;
  else hop(dir, dir > 0 ? 0 : 15, e.repeat);
  setFollow(false);
  render();
});

const OPENS = [
  'no effects, Right goes from the instrument to the next track.',
  'the first effect on all tracks, Right goes to the next track after it.',
  'two effects on all tracks, Right goes to the next track after them.',
  'no effects on the tracks, Right opens all three at your cursor.'
];

function aboutHidden() {
  const start = showFx ? 'After Hide FX' : 'Hide FX',
    many = opens === 1 ? 'one effect' : 'two effects';
  if (showFx || opens === 3 || lanes === opens) return `${start}: ${OPENS[opens]}`;
  return lanes
    ? `${start}: two effects, but there is only room for one on all tracks. The other opens at your cursor.`
    : `${start}: ${many}, but there is no room on all tracks, so ${opens > 1 ? 'they open' : 'it opens'} at your cursor.`;
}

function toggleFx() {
  keepLayout();
  showFx = !showFx;
  document.body.classList.toggle('nofx', !showFx);
  const to = layouts[showFx ? 'fx' : 'nofx'];
  if (to && MAPS.includes(to.map) && to.map !== mapIn) showMap(to.map);
  if (to && !!to.corner !== CORNER()) toggleCorner();
  if (!showFx) cur.field = Math.min(colsOf() - 1, cur.field);
  $('fx').textContent = showFx ? 'Hide FX' : 'Show FX';
  render();
  titles();
}

// How many effects Right goes through while they are hidden, before it goes on to the next track. One or two
// also stay in view on all tracks.
let opens = 0;

function nextOpens() {
  opens = (opens + 1) % OPENS.length;
  store('opens', opens);
  log.line('you', `Ctrl+${labelOf(binds.fx)}: effects while they are hidden: ${opens}`);
  fit();
  titles();
  tell(aboutHidden());
}

$('fx').onclick = toggleFx;
// the M8's picture lies on top of the grid and has to move with it
addEventListener('resize', fit);
new ResizeObserver(fit).observe($('stage'));

const get = async url => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(await r.text());
  return r;
};

// A song is a backup file, an .m8a, or an .m8a on top of the backup it matched.
// new in the song and not seen yet, so older notes about them may be wrong
const doubt = { chains: new Set(), phrases: new Set() };
let have = null; // what has been read off the M8 for this song; with no .m8a, null
// An .m8a may come from someone else: drop whatever is not what this app writes. A dropped phrase counts as
// not read yet.
// ---- clones ----
// Of a cloned chain the M8 shows the number, not what is in it. But it is a copy, so the app fills it in from
// the original. guess: cloned chain -> { steps, rows, was, read }. Its notes are certain; the numbers of its
// phrases are worked out by the M8's own rule and get a ? until the M8 shows the chain, as chains the app has
// never seen can have taken some of them.
const guess = new Map();

const stepsOfChain = c =>
  Array.from({ length: 16 }, (_, i) => {
    const s = song.chainStep(c, i);
    return [s.phrase, s.transpose];
  });

const rowsOf = p =>
  live.get(p) ?? (song.blank ? null : Array.from({ length: 16 }, (_, s) => fileFields(p, s)));

function copyPhrase(p, rows, sign, certain) {
  // rows: null when the original has not been read either
  if (rows) {
    live.set(p, rows);
    learn('phrases', p, rows);
    signs.set(p, sign);
    learn('signs', p, sign);
  }
  if (rows && certain) {
    doubt.phrases.delete(p);
    have?.phrases.add(p);
  } else {
    doubt.phrases.add(p);
    have?.phrases.delete(p);
  }
}

function keepGuesses() {
  if (identity) {
    fresh.guess = [...guess.keys()];
    flushAt ||= setTimeout(flush, 700);
  }
}

function clonedChain(from, to, deep) {
  if (
    from === to ||
    (deep && guess.has(to)) ||
    (doubt.chains.has(from) && !guess.has(from)) ||
    (song.blank && !have?.chains.has(from) && !guess.has(from))
  )
    return;
  const old = stepsOfChain(from),
    rows = old.map(([p]) => (p === EMPTY || (doubt.phrases.has(p) && !guess.has(from)) ? null : rowsOf(p)));
  if (!deep) {
    // the same phrases, so nothing to work out, unless the original is a guess itself
    workedOut = true;
    song.setChain(to, old);
    workedOut = false;
    log.line('app', `Chain ${hex(to)} is a clone of ${hex(from)}, with the same phrases`);
    if (!guess.has(from)) return;
    guess.set(to, { ...guess.get(from), was: new Map() });
    doubt.chains.add(to);
    have?.chains.delete(to);
    return keepGuesses();
  }
  const inChain = new Set(),
    nothing = JSON.stringify(NOTHING);
  for (let c = 0; c < EMPTY; c++) if (c !== to) for (const [p] of stepsOfChain(c)) inChain.add(p);
  const made = cloneSteps(old, p => inChain.has(p) || (!!rowsOf(p) && JSON.stringify(rowsOf(p)) !== nothing));
  if (!made) return;
  const was = new Map([...made.copies.values()].map(p => [p, live.get(p)]));
  workedOut = true;
  song.setChain(to, made.steps);
  workedOut = false;
  made.steps.forEach(([p], i) => {
    if (p !== EMPTY) copyPhrase(p, rows[i], made.steps.filter(s => s[0] === p).length > 1 ? '*' : '', false);
  });
  guess.set(to, { steps: made.steps, rows, was, read: new Set() });
  doubt.chains.add(to);
  have?.chains.delete(to);
  keepGuesses();
  log.line(
    'app',
    `Worked out the clone: chain ${hex(from)} → ${hex(to)}, phrases ` +
      [...made.copies].map(([a, b]) => `${hex(a)} → ${hex(b)}`).join(', ') +
      `. The numbers get checked when the M8 shows the chain`
  );
}

// The M8 shows a chain that was a guess: put the notes under the numbers it really gave them.
function settleGuess(c, steps) {
  const g = guess.get(c);
  if (!g) return;
  if (JSON.stringify(g.steps) !== JSON.stringify(steps))
    log.line(
      'app',
      `Chain ${hex(c)}: the phrases worked out for it (` +
        g.steps
          .filter(s => s[0] !== EMPTY)
          .map(s => hex(s[0]))
          .join(' ') +
        `) have other numbers on the M8, so their notes move there`
    );
  guess.delete(c);
  keepGuesses();
  const real = new Set(steps.map(s => s[0])),
    same = steps.every(([p, t], i) => (p === EMPTY) === (g.steps[i][0] === EMPTY) && t === g.steps[i][1]);
  for (const [p, rows] of g.was)
    if (!g.read.has(p) && !(same && real.has(p))) {
      rows ? live.set(p, rows) : live.delete(p);
      learn('phrases', p, rows ?? null);
      have?.phrases.delete(p);
      doubt.phrases.add(p);
    }
  if (same)
    steps.forEach(([p], i) => {
      if (p !== EMPTY && !g.read.has(p))
        copyPhrase(p, g.rows[i], steps.filter(s => s[0] === p).length > 1 ? '*' : '', true);
    });
}

// Another song only gets on the M8 through LOAD or NEW on its Project screen, and it is back on that screen
// afterwards, which has the new name on it. So the song can be recognised from what is shown, without moving
// the M8. project: { name, groove } as last shown
let project = null,
  replaced = false,
  renamed = false,
  lastEdit = -1e9,
  recognising = false;

let shownProject = null; // the same, for a song that still has to be recognised

// With the cursor on a dash at the end of the name, the M8 does not show if it was typed. It was, if the song
// had that name before.
function projectNow() {
  const p = screen.project(),
    was = project?.name ?? identity?.name;
  return p?.or && p.or === was ? { ...p, name: was } : p;
}

// Another name on the Project screen, but nothing was loaded: still the same song, so its notes go along.
async function rename(name) {
  const who = identity;
  await flush();
  await saving;
  if (identity !== who) return;
  renaming = true;
  const r = await fetch('/api/rename?id=' + encodeURIComponent(who.id), {
      method: 'POST',
      body: JSON.stringify({ name })
    }).catch(() => null),
    to = r?.ok ? await r.json() : null;
  renaming = false;
  if (identity !== who) return;
  if (!to) {
    note = 'Could not save the notes under the new name.';
    return report();
  }
  identity = to;
  log.line('app', `The song has another name now: "${to.name}". Its notes go on in ${to.id}.m8a`);
  await listSongs();
  $('song').value = 'm8a:' + to.id;
  remember('m8a:' + to.id);
  offer();
}

async function recognise(info) {
  const v = remote.view();
  recognising = true;
  log.line(
    'app',
    `Recognising the song by its name on the Project screen: "${info.name}". The M8 does ` +
      `not have to move`
  );
  try {
    await known({ ...info, rows: v.rows });
  } catch (e) {
    note = e.message;
  } finally {
    recognising = false;
  }
  return readScreen();
}

// Shift+Edit while something is selected is a clone, and a second Edit with Shift still down copies the
// phrases too.
let copying = null,
  lastMask = 0; // copying: the page as it was before that press
let edited = null; // the same for Edit on its own: see takeNew

function watchCopy(m) {
  log.send(m, remote.busy);
  const now = performance.now(),
    down = m & ~lastMask;
  lastMask = m;
  if (down & 0x01) {
    lastEdit = now;
    const t = screen.title(),
      list = /^LOAD PROJECT/.test(t),
      on = list ? screen.listed() : null;
    if (list && on === null) setFolder('?' + Date.now()); // not certain, and it could have been a folder
    if (on?.startsWith('/')) browse(on);
    else if (list || screen.onNew()) {
      replaced = true;
      project = null;
      early = false;
      savedEarly = null;
      loading = t === 'PROJECT' ? null : { file: on ? `${folder}/${on.toUpperCase()}` : '', done: false };
    } else if (t === SAVING) saveTo = folderShown();
    else if (!question && (!t || /^(SONG|CHAIN|PHRASE|GROOVE)\b/.test(t))) changing();
    if (!/^(PHRASE|GROOVE)\b/.test(t)) signed = null;
  }
  if (m === 0x01 && down) {
    const v = !remote.busy && identity && remote.view();
    edited = v && ['song', 'chain'].includes(v.kind) ? { at: now, v } : null;
  } else if (down && m & 0x01) edited = null;
  if (down & 0x01 && (m & 0x11) === 0x11) {
    if (copying && !copying.end) {
      copying.at = now;
      copying.presses++;
      return;
    }
    const v = remote.view(),
      box =
        screen.box() ??
        (v?.cursor != null && screen.selecting(v.cursor) ? { from: v.cursor, to: v.cursor } : null);
    copying = null;
    if (box && v && identity && ['song', 'chain'].includes(v.kind))
      copying = { at: now, presses: 1, end: 0, v, box };
  } else if (copying && !copying.end && !(m & 0x10)) copying.end = now;
  else if (copying && m & 0xee) copying = null; // another press while Shift is still down
}

// ---- what the M8 has on its card ----
// LOAD puts the song back to how it was saved, and does not show what that changes. So for everything that
// changed after the last save or load, the .m8a keeps how it was then.
// since: 'rows5' -> that, as JSON, or null when the app did not know it. dirty: Edit was pressed since, so
// what is different now is a change; without that the notes were wrong, and the file has the same.
// 'renumbered': unread parts may have changed out of sight. card: the file it was saved to or loaded from,
// with its folder. folder: where LOAD and SAVE are on the card, with a ? while the app only knows how they
// moved. loading: { file, done } of a LOAD. early, savedEarly: an edit and a save before the song was
// recognised.
const SAVING = 'SELECT SAVE DIRECTORY',
  WENT_BACK = 'The notes went back to the last save too.',
  notes = new Map(),
  since = new Map(),
  seen = new Set();

let dirty = false,
  card = null,
  folder = '',
  saveTo = null,
  loading = null,
  early = false,
  savedEarly = null,
  lastTitle = '',
  lastSaid = '',
  otherFile = '';

function setFolder(to) {
  folder = to;
  try {
    localStorage.setItem('folder', to);
  } catch {
    /* until the app closes */
  }
}

try {
  folder = localStorage.getItem('folder') ?? '';
} catch {
  /* not known, then */
}

if (!/^[/?]/.test(folder)) folder = '?' + Date.now();

const browse = on =>
  setFolder(
    on !== '/..'
      ? folder + on
      : /^\?[^/]*(\/\.\.)*$/.test(folder)
        ? folder + on
        : folder.replace(/\/[^/]*$/, '')
  );

// null: too long to be shown in full
const folderShown = () => {
  const t = screen.text(1, 5, 39).trimEnd();
  return /^SAVE TO \//.test(t) && t.length < 37 ? t.slice(8).replace(/\/$/, '') : null;
};

function changing(how = true) {
  if (!identity) {
    early = true;
    return;
  }
  if (dirty === how || dirty === 'renumbered') return;
  if (note === WENT_BACK) note = '';
  dirty = fresh.dirty = how;
  flushAt ||= setTimeout(flush, 700);
}

// Did the song have this at the last save? Asked when the M8 shows something for the first time after a
// change.
function inFile(part, key) {
  if (dirty === 'renumbered' || part === 'signs') return false;
  if (part === 'grooves') return true;
  if (part === 'rows' || part === 'marks') return ![...since.keys()].some(k => k.startsWith('rows'));
  const chains = new Set(),
    then = (k, now) => (since.has(k) ? (JSON.parse(since.get(k)) ?? []) : now());
  for (let r = 0; r < 256; r++)
    for (const c of then('rows' + r, () => Array.from({ length: 8 }, (_, t) => song.chainAt(r, t))))
      if (c !== EMPTY) chains.add(c);
  return part === 'chains'
    ? chains.has(key)
    : [...chains].some(c =>
        then('chains' + c, () => (guess.has(c) ? [] : stepsOfChain(c))).some(s => s[0] === key)
      );
}

const partOf = k => {
  const [, part, n] = /^(\D+)(\d+)$/.exec(k);
  return [part, +n];
};

function mark(part, key, was) {
  // as JSON; null: not known, false: nothing to keep any more
  was === false ? since.delete(part + key) : since.set(part + key, was);
  ((fresh.since ??= {})[part] ??= {})[key] = was && JSON.parse(was);
}

function keepOld(part, key, old, text) {
  // old: undefined when the app did not know it
  const k = part + key,
    was = since.get(k);
  // changed before our eyes without Edit, recorded live for example
  if (old !== undefined && seen.has(k)) changing();
  if (!dirty) return;
  if (was !== undefined) {
    if (was === text) mark(part, key, false);
  } else if (old !== undefined) mark(part, key, old);
  else if (!inFile(part, key)) mark(part, key, null);
}

function saved(file) {
  // what the app knows now is what the file has
  since.clear();
  dirty = false;
  card = file;
  delete fresh.since;
  delete fresh.dirty;
  delete fresh.card;
  fresh.saved = { file };
  flushAt ||= setTimeout(flush, 700);
}

async function songSaved() {
  const p = projectNow() ?? project,
    where = saveTo;
  saveTo = null;
  if (!p) return;
  const file = where === null ? null : `${where}/${p.name.toUpperCase()}.M8S`;
  if (where !== null) setFolder(where);
  if (!identity) {
    savedEarly = { file };
    early = false;
    return;
  }
  if (p.name.toUpperCase() !== identity.name) {
    renamed = false;
    await rename(p.name);
    if (!identity) return;
  }
  const n = since.size;
  saved(file);
  log.line(
    'app',
    `The M8 saved the song as ` +
      (file ?? 'a file in a folder the app does not know') +
      `. ` +
      (n ? `${plural(n, 'part')} changed since the save before` : 'Nothing the app keeps had changed')
  );
  tell('Saved. If you load the song again, the notes here go back to this too.');
}

function watchCard() {
  // the M8 says when it has saved or loaded a song
  const said = screen.text(0, 23, 40).trim();
  if (said === lastSaid) return;
  lastSaid = said;
  if (said === 'SONG LOADED' && loading) loading.done = true;
  if (said === 'SONG SAVED') songSaved();
}

// The M8 turned out to be back at the last save without a LOAD, so it was turned off for example.
async function goBack() {
  const who = identity;
  await flush();
  await saving;
  if (!who || identity !== who) return;
  const r = await fetch('/api/back?id=' + encodeURIComponent(who.id), { method: 'POST' }).catch(() => null),
    d = r?.ok ? await r.json() : null;
  if (identity !== who) return;
  if (!d) {
    note = 'Could not change the .m8a file.';
    return report();
  }
  await reopen(who);
  if (identity !== who) return;
  remote.absorb();
  log.line(
    'app',
    `The M8 is back at the last save, so the notes are too: ` + `${plural(d.back.length, 'part')} went back`
  );
  note = WENT_BACK;
  render();
  report();
}

function takeCopy() {
  // the picture on the M8 is complete
  const c = copying,
    now = performance.now();
  if (!c || !identity) return;
  if (now - c.at > 1500 || (c.end && now - c.end > 300)) {
    copying = null;
    return;
  }
  const v = remote.view();
  if (!v || v.kind !== c.v.kind) return;
  let done = false;
  if (v.kind === 'song') {
    const text = screen.text(0, 23, 40),
      deep = c.presses > 1 && text.includes('CLONED CHAIN & PHRASES');
    if (!text.includes('CLONED CHAIN')) return;
    for (const r of v.rows) {
      const before = c.v.rows.find(x => x.row === r.row);
      if (!before) continue;
      r.chains.forEach((to, t) => {
        const from = before.chains[t];
        if (from === to || from === EMPTY || to === EMPTY) return;
        if (r.chains.some((x, k) => x !== song.chainAt(r.row, k))) song.setRow(r.row, r.chains);
        const known = c.done?.get(to);
        if (known === 'deep' || (known && !deep)) return;
        clonedChain(from, to, deep);
        (c.done ??= new Map()).set(to, deep ? 'deep' : 'chain');
        done = true;
      });
    }
  } else if (v.id === c.v.id) {
    // the same buttons paste once nothing is selected any more, and an older message stays
    const text = screen.text(0, 23, 40),
      said = /CLONED PHRASE ([0-9A-F]{2}) TO ([0-9A-F]{2})/.exec(text);
    if (!text.includes('CLONED')) return;
    const before = c.v.steps,
      pairs = [];
    v.steps.forEach(([to], i) => {
      const from = before[i][0];
      if (
        i >= c.box.from &&
        i <= c.box.to &&
        from !== to &&
        from !== EMPTY &&
        to !== EMPTY &&
        (!said || (hex(from) === said[1] && hex(to) === said[2]))
      )
        pairs.push([to, doubt.phrases.has(from) ? null : rowsOf(from)]);
    });
    if (!pairs.length) return;
    log.line(
      'app',
      `Worked out from the clone on the Chain screen: the new phrases ` +
        `${pairs.map(([to]) => hex(to)).join(' ')} have the notes of the old ones`
    );
    song.setChain(v.id, v.steps);
    for (const [to, rows] of pairs)
      copyPhrase(to, rows, v.steps.filter(s => s[0] === to).length > 1 ? '*' : '', true);
    c.v = v;
    done = true;
  }
  if (done) {
    showFile();
    render();
  }
}

// Edit on its own puts the last number in an empty place, and a second time it swaps that for the next free
// one. Nothing else makes one number into another without an arrow, and what is free is empty. So the app
// knows what is in it before the M8 has shown it.
function takeNew() {
  // the picture on the M8 is complete
  const e = edited;
  if (!e || !identity) return;
  if (performance.now() - e.at > 1000) {
    edited = null;
    return;
  }
  const v = remote.view();
  if (!v || v.kind !== e.v.kind || v.id !== e.v.id || e.v.cursor === null) return;
  const chain = v.kind === 'chain',
    list = x => (chain ? x.steps.map(s => s[0]) : x.rows.flatMap(r => r.chains)),
    row = r => v.rows.findIndex(x => x.row === r);
  if (!chain && row(e.v.rows[0].row) !== 0) return; // scrolled
  const was = list(e.v),
    now = list(v),
    at = now.map((n, i) => (n === was[i] ? -1 : i)).filter(i => i >= 0);
  if (!at.length) return;
  edited = null;
  const n = now[at[0]],
    spot = chain ? e.v.cursor : e.v.cursor * 8 + e.v.track;
  if (at.length > 1 || at[0] !== spot || n === EMPTY) return;
  // the first press. A quick second one can be on its way already
  if (was[spot] === EMPTY) {
    edited = { at: e.at, v };
    return;
  }
  // Something is known to be in it already: then that is old, or the M8 counts otherwise. Only its screen can
  // tell.
  for (let c = 0; c < EMPTY; c++)
    if (
      chain
        ? stepsOfChain(c).some(([p], i) => p === n && !(c === v.id && i === spot))
        : c === n && song.chainLength(c)
    )
      return;
  if (chain && rowsOf(n)?.some((s, i) => s.join() !== NOTHING[i].join())) return;
  log.line(
    'app',
    `${chain ? 'Phrase' : 'Chain'} ${hex(n)} is new and empty, because Edit on its own ` +
      `swapped ${hex(was[spot])} for it`
  );
  if (chain) {
    song.setChain(v.id, v.steps);
    copyPhrase(n, NOTHING, '', true);
  } else {
    const r = v.rows[e.v.cursor];
    workedOut = true;
    song.setRow(r.row, r.chains);
    song.setChain(n, FREE);
    workedOut = false;
  }
  showFile();
  render();
}

function check(d) {
  d.guess = Array.isArray(d.guess) ? d.guess.filter(c => Number.isInteger(c) && d.chains?.[c]) : [];
  const good = {
    signs: s => ['', '^', '*'].includes(s),
    phrases: p =>
      Array.isArray(p) &&
      p.length === 16 &&
      p.every(
        r =>
          Array.isArray(r) &&
          r.length === 6 &&
          r.every(t => typeof t === 'string' && /^[^&<>"']{2,5}$/.test(t))
      )
  };
  for (const [part, ok] of Object.entries(good))
    for (const [k, v] of Object.entries(d[part] ?? {})) if (!ok(v)) delete d[part][k];
  const ids = a => (Array.isArray(a) ? a.filter(n => Number.isInteger(n) && n >= 0 && n < EMPTY) : []);
  d.doubt = { chains: ids(d.doubt?.chains), phrases: ids(d.doubt?.phrases) };
  if (!(Array.isArray(d.start) && d.start.length === 2 && d.start.every(Number.isInteger))) delete d.start;
  return d;
}

async function open(file, id) {
  signed = null;
  const learned = id ? check(await (await get('/api/learned?id=' + encodeURIComponent(id))).json()) : null;
  file ??= learned?.base;
  let made = null;
  if (file)
    try {
      made = parseSong(await (await get('/api/song?f=' + encodeURIComponent(file))).arrayBuffer());
    } catch (e) {
      // the backup was moved or deleted: go by what was read off the M8
      if (!learned) throw e;
      file = null;
    }
  made ??= blankSong();
  for (const [row, chains] of Object.entries(learned?.rows ?? {})) made.setRow(+row, chains);
  for (const [c, steps] of Object.entries(learned?.chains ?? {})) made.setChain(+c, steps);
  for (const [n, ticks] of Object.entries(learned?.grooves ?? {})) made.setGroove(+n, ticks);
  for (const [row, bits] of Object.entries(learned?.marks ?? {})) made.setMarks(+row, bits);
  live.clear();
  for (const [p, rows] of Object.entries(learned?.phrases ?? {})) live.set(+p, rows);
  notes.clear();
  since.clear();
  seen.clear();
  dirty = learned?.dirty ?? false;
  card = learned?.card ?? null;
  for (const part of ['rows', 'chains', 'phrases', 'grooves', 'marks', 'signs']) {
    for (const [k, v] of Object.entries(learned?.[part] ?? {})) notes.set(part + k, JSON.stringify(v));
    for (const [k, v] of Object.entries(learned?.since?.[part] ?? {}))
      since.set(part + k, v && JSON.stringify(v));
  }
  signs.clear();
  for (const [p, sign] of Object.entries(learned?.signs ?? {})) signs.set(+p, sign);
  songGroove = learned?.groove ?? 0;
  startAt = learned?.start ? { row: learned.start[0], chain: learned.start[1] } : null;
  // Everything read from now on goes into the .m8a as well.
  // A chain or phrase number that is new in the song, after a clone for example, can hold something else than
  // when it was last seen. It counts as not read until the M8 shows it.
  const gone = new Map(),
    { setRow, setChain, rowLength } = made,
    all = [...Array(256).keys()];
  parts.clear();
  made.unread = c =>
    c !== EMPTY &&
    (parts.has(c) ||
      (!made.chainLength(c) &&
        !guess.has(c) &&
        (doubt.chains.has(c) || (!!made.blank && !have?.chains.has(c)))));
  // not saved: the chain itself still has to be read
  made.first = (c, p) => {
    stamp++;
    parts.add(c);
    setChain(c, [[p, 0], ...FREE.slice(1)]);
  };
  // so that a row of unread chains shows as well
  made.rowLength = row =>
    rowLength(row) || +[0, 1, 2, 3, 4, 5, 6, 7].some(t => made.unread(made.chainAt(row, t)));
  // no playhead where the end is not known
  made.forPlay = {
    chainAt: made.chainAt,
    chainStep: made.chainStep,
    chainLength: c => (parts.has(c) ? 0 : made.chainLength(c))
  };
  made.setRow = (row, to) => {
    const fresh = have?.rows.has(row) ? to.filter((c, t) => c !== EMPTY && c !== made.chainAt(row, t)) : [];
    const now = performance.now(),
      inSong = c => all.some(r => to.some((_, t) => made.chainAt(r, t) === c)),
      before = to.map((_, t) => made.chainAt(row, t));
    for (const c of fresh)
      if (!inSong(c) && !(now - gone.get(c) < 1000)) {
        doubt.chains.add(c);
        have.chains.delete(c);
        guess.delete(c);
        if (parts.delete(c)) setChain(c, FREE);
      }
    setRow(row, to);
    // rows are taken in one by one, so a chain that moves down is gone for a moment
    if (before.some((c, t) => c !== to[t]))
      for (const c of before) if (c !== EMPTY && !inSong(c)) gone.set(c, now);
    if (identity)
      meet('song row', row, () => (loaded.has(row) ? loaded.get(row) === to.join() : undefined), 'rows', to);
    learn('rows', row, to);
    if (log.on && identity && before.some((c, t) => c !== to[t]))
      took(
        'song row',
        () =>
          `Song row ${hex(row)}: ` +
          to
            .map((c, t) =>
              c === before[t]
                ? ''
                : `track ${t + 1} ${before[t] === EMPTY ? '--' : hex(before[t])} → ${c === EMPTY ? '--' : hex(c)}`
            )
            .filter(Boolean)
            .join(', ')
      );
    if (log.on && identity && !workedOut)
      for (const c of fresh)
        if (doubt.chains.has(c))
          took(
            'new chain',
            () =>
              `Chain ${hex(c)} is new in the song. What is in it is not known until the M8 shows ` +
              `it, or it turns out to be a clone`
          );
  };
  made.setChain = (c, to) => {
    const guessed = guess.has(c),
      old = (log.on || ask || tally) && identity ? stepsOfChain(c) : null,
      unseen = !have?.chains.has(c);
    if (identity && !workedOut)
      meet(
        'chain',
        c,
        () => (old && !unseen && !guessed ? JSON.stringify(old) === JSON.stringify(to) : undefined),
        'chains',
        to
      );
    if (tally && old && !unseen && !guessed && !workedOut && JSON.stringify(old) !== JSON.stringify(to))
      tally.chain.add(c);
    const fresh = have?.chains.has(c)
      ? to.filter(([p], i) => p !== EMPTY && p !== made.chainStep(c, i).phrase).map(([p]) => p)
      : [];
    for (const p of new Set(fresh))
      if (!all.some(o => o !== EMPTY && to.some((_, i) => made.chainStep(o, i).phrase === p))) {
        doubt.phrases.add(p);
        have.phrases.delete(p);
      }
    setChain(c, to);
    parts.delete(c);
    doubt.chains.delete(c);
    learn('chains', c, to);
    if (guessed) settleGuess(c, to);
    if (log.on && old && !workedOut && (unseen || JSON.stringify(old) !== JSON.stringify(to)))
      took('chain', () => {
        const n = steps =>
          steps
            .filter(s => s[0] !== EMPTY)
            .map(([p, t]) => hex(p) + (t ? `+${hex(t)}` : ''))
            .join(' ') || 'empty';
        return (
          `Chain ${hex(c)}: ` +
          (unseen
            ? `${n(to)}${guessed ? ' (checked, it was worked out)' : ' (first time seen)'}`
            : `${n(old)} → ${n(to)}`)
        );
      });
  };
  for (const [fn, part] of [
    ['setGroove', 'grooves'],
    ['setMarks', 'marks']
  ]) {
    const set = made[fn];
    made[fn] = (k, v) => {
      set(k, v);
      learn(part, k, v);
    };
  }
  doubt.chains.clear();
  doubt.phrases.clear();
  have = id
    ? {
        base: file ?? null,
        rows: new Set(Object.keys(learned.rows ?? {}).map(Number)),
        chains: new Set(Object.keys(learned.chains ?? {}).map(Number)),
        phrases: new Set(Object.keys(learned.phrases ?? {}).map(Number))
      }
    : null;
  for (const part of ['chains', 'phrases'])
    for (const n of learned?.doubt[part] ?? []) {
      doubt[part].add(n);
      have[part].delete(n);
    }
  playback.stop();
  song = made;
  stamp++;
  built = [];
  lying = '';
  guess.clear();
  copying = null;
  for (const c of learned?.guess ?? []) {
    const steps = stepsOfChain(c);
    guess.set(c, {
      steps,
      rows: steps.map(([p]) => (p === EMPTY ? null : rowsOf(p))),
      was: new Map(steps.filter(s => s[0] !== EMPTY).map(s => [s[0], undefined])),
      read: new Set()
    });
    doubt.chains.add(c);
    have?.chains.delete(c);
    for (const [p] of steps)
      if (p !== EMPTY) {
        doubt.phrases.add(p);
        have?.phrases.delete(p);
      }
  }
  unsure = notSure();
}

// How much of the song comes from the M8 itself.
function showFile() {
  const v = $('song').value,
    e = $('file'),
    mine = identity && v === 'm8a:' + identity.id;
  if (!have || !song || (source ? !mine : !v.startsWith('m8a:'))) {
    e.textContent = e.title = '';
    return;
  }
  const chains = new Set(),
    phrases = new Set();
  for (let r = 0; r < 256; r++)
    for (let t = 0; t < 8; t++) if (song.chainAt(r, t) !== EMPTY) chains.add(song.chainAt(r, t));
  for (const c of chains)
    for (let i = 0; i < song.chainLength(c); i++) phrases.add(song.chainStep(c, i).phrase);
  const left =
      [...phrases].filter(p => !have.phrases.has(p)).length +
      [...chains].filter(c => !have.chains.has(c)).length,
    all = !left && have.rows.size === 256;
  const state = all ? 'fully read' : have.base ? 'backup + changes' : 'partly read';
  e.textContent = (mine && identity.name ? `Default for ${identity.name}: ` : '') + state;
  e.title =
    (mine ? 'The app uses this file whenever this song is on the M8. ' : '') +
    (all
      ? 'Every chain and phrase in it was read from the M8.'
      : (have.base
          ? `What has not been read from the M8 yet comes from ${have.base}.`
          : 'Some of the song has not been read from the M8 yet.') + ' Read full song fills in the rest.');
}

const remember = v => {
  try {
    localStorage.setItem('song', v);
  } catch {
    /* opens the newest instead */
  }
};

async function load(value) {
  try {
    await flush();
    identity = null;
    tries = 0;
    triedGrooves = false;
    value.startsWith('m8a:') ? await open(null, value.slice(4)) : await open(value);
    remote.reset();
    note = '';
    let row = 0;
    while (row < 255 && !song.rowLength(row)) row++;
    if (!song.rowLength(row)) row = 0;
    Object.assign(cur, { row, chain: 0, step: 0, track: 0, field: 0 });
    remember(value);
    showFile();
    render();
    grid.focus();
    readScreen();
  } catch (e) {
    song = have = null;
    grid.textContent = '';
    showFile();
    drawMap();
    $('pos').textContent = e.message;
  }
}

// ---- live M8 ----
const screen = new M8Screen($('m8'));
screen.onPacket = p => log.packet(p);
// A Model:02 has a bigger screen: the stylesheet sizes it by --m8w and --m8h, 320x240 until it says otherwise.
screen.onSize = () => {
  document.documentElement.style.setProperty('--m8w', screen.w + 'px');
  document.documentElement.style.setProperty('--m8h', screen.h + 'px');
  arrange();
};

function showNotes() {
  document.body.classList.toggle('notes', noted);
  $('notes').setAttribute('aria-pressed', noted);
  screen.noteColor = noted ? p => shades[p] : null;
  screen.repaint();
}

const toggleNotes = () => {
  noted = !noted;
  showNotes();
  try {
    localStorage.setItem('notes', noted ? 'on' : 'off');
  } catch {
    /* until the app closes */
  }
};

try {
  noted = localStorage.getItem('notes') === 'on';
} catch {
  /* off, then */
}

// the row highlight; 0: none
let every = 2;

try {
  every = +(localStorage.getItem('beat') ?? 2);
} catch {
  /* every other row, then */
}

if (!Number.isInteger(every) || every < 2 || every > 15) every = 0;
$('beat').replaceChildren(
  new Option('Rows off', 0),
  ...[2, 3, 4, 5, 6, 7, 8, 12].map(n => new Option(`Rows ${n}`, n))
);
$('beat').value = every;

function showBeat() {
  document.body.classList.toggle('plain', !every);
  document.documentElement.style.setProperty('--every', every || 1);
  document.documentElement.style.setProperty('--beat', `rgb(${band})`);
  screen.beat = every ? { every, color: band } : null;
  screen.repaint();
}

$('beat').onchange = e => {
  every = +e.target.value;
  e.target.blur();
  showBeat();
  try {
    localStorage.setItem('beat', every);
  } catch {
    /* until the app closes */
  }
};

$('notes').onclick = toggleNotes;
repaint = showBeat;
showNotes();
showBeat();
showMap(mapIn);

let source = null,
  settle = 0,
  identity = null,
  tries = 0,
  note = '',
  loose = false;

let triedGrooves = false;
let loaded = new Map(); // the song rows as they were in the notes when this song was recognised
const rowText = r => Array.from({ length: 8 }, (_, t) => song.chainAt(r, t)).join();
// or 'load', 'scan' or 'clear': why the song rows have to be read again. They may have changed while the app
// could not see them
let rowsDue = false;
// Such a check locks the keys for some seconds, so it is only offered. go: the user wants it. passed: the user
// does not. strange: the first thing the M8 showed that is different from the notes.
let go = false,
  passed = false,
  strange = '';
function due(reason) {
  rowsDue = reason;
  go = passed = false;
  strange = '';
}

function drawOffer() {
  const show = !!source && !!identity && (rowsDue === 'load' || rowsDue === 'clear') && !go && !passed,
    because = !show
      ? ''
      : strange
        ? `${strange[0].toUpperCase() + strange.slice(1)} is not as the app knew it, so more may be different.`
        : rowsDue === 'clear'
          ? 'Phrases were cleared on the M8 before the app had read the whole song.'
          : otherFile
            ? `The notes here are from another file, ${otherFile}.`
            : `${identity.name || 'The song'} was loaded, and its file may have changed.`;
  if (because && because !== $('because').textContent) log.line('app', `Offers a check: ${because}`);
  $('offer').hidden = !show;
  $('because').textContent = because;
  $('because').title = because && `${because} The check reads the song rows and takes about 5 seconds.`;
}

$('check').onclick = () => {
  log.line('you', 'Check for changes');
  go = true;
  drawOffer();
  // no need to wait for a pause
  lastPress = Math.min(lastPress, performance.now() - 3000);
  if (['song', 'chain', 'phrase'].includes(remote.kind)) readScreen();
  else tell('That starts once the M8 shows the Song, Chain or Phrase screen.');
};
$('ignore').onclick = () => {
  log.line('you', 'Ignored the check');
  passed = true;
  drawOffer();
};
let lastPress = 0;
let adrift = ''; // the chain or phrase on the M8 that turned out not to be in the song
const shownId = () => {
  const v = remote.view();
  return v ? v.kind + v.id : '';
};
// ---- connecting: what changed since the app last had this song? ----
// Only the user knows whether it was edited somewhere else, so the app asks and reads nothing more by itself.
// ask: while the question is open, { fresh: a song the app knows nothing of, file: the backup when that is
// all it knows, odd: what turned out to be different from the notes }. met: every row, chain and phrase the
// M8 has shown since the song was recognised, so what is known of them is right. before: the chains and
// phrases the song used according to the notes.
let tally = null; // during a job: the chains and phrases that turned out different from the notes

const differences = () => {
  const list = ['chain', 'phrase']
    .filter(k => tally[k].size)
    .map(
      k =>
        `${k}${tally[k].size > 1 ? 's' : ''} ` +
        [...tally[k]].slice(0, 6).map(hex).join(', ') +
        (tally[k].size > 6 ? ` and ${tally[k].size - 6} more` : '')
    );
  return list.length ? `Different from before: ${list.join('; ')}.` : '';
};

let ask = null,
  connecting = false,
  sought = null,
  met = new Set(),
  before = { chains: new Set(), phrases: new Set() };

// back: how many of those are as they were at the last save.
function meet(kind, id, same, part, value) {
  // same(): is it as in the notes? undefined when they do not have it
  const k = kind + ' ' + hex(id);
  if (met.has(k)) return;
  if (sought?.[kind]?.(id)) sought.found[kind]++;
  met.add(k);
  if (!(ask || rowsDue) || same() !== false) return;
  if (rowsDue) {
    strange ||= k;
    drawOffer();
  }
  if (ask) {
    ask.odd.push(k);
    if (since.get(part + id) === JSON.stringify(value)) ask.back = (ask.back ?? 0) + 1;
    if (!$('ask').hidden) drawAsk();
  }
}

const atSave = () => !!ask?.back && ask.back === ask.odd.length;

function drawAsk() {
  const [p, q] = $('ask').querySelectorAll('p'),
    name = identity?.name || 'this song',
    odd = ask.odd,
    list = odd.slice(0, 4).join(', ') + (odd.length > 4 ? ` and ${odd.length - 4} more` : '');
  p.textContent = atSave()
    ? `${name === 'this song' ? 'This song' : name} is back at its last save. Go back to ` + `that here too?`
    : ask.fresh
      ? `${name === 'this song' ? 'This song' : name} is new here. Read it now?`
      : ask.file
        ? `Is ${name} the same as its backup?`
        : `Is ${name} still as you left it here?`;
  q.textContent = atSave()
    ? `The M8 does not have your later changes any more: ${list}.`
    : ask.fresh
      ? 'If not, it fills in as you go through it.'
      : odd.length
        ? `Already different on the M8: ${list}.`
        : ask.file
          ? `The app only knows it from the file ${ask.file}. If the song was changed after ` +
            `that, the notes here are out of date.`
          : `If it was edited without this app` +
            (since.size || !card ? ', or the M8 was turned off before you saved' : '') +
            `, the notes here are out of date.`;
  $('yes').textContent = ask.fresh ? 'Read it (Enter)' : 'Yes (Enter)';
  $('no').textContent = ask.fresh ? 'Not now (N)' : 'No, find the changes (N)';
}

function openAsk() {
  if (!ask || !identity) return;
  drawAsk();
  $('ask').hidden = false;
  log.line('app', `Asks: ${[...$('ask').querySelectorAll('p')].map(p => p.textContent).join(' ')}`);
}

function closeAsk() {
  ask = null;
  $('ask').hidden = true;
}

function answer(yes) {
  if (!ask || $('ask').hidden) return;
  const { fresh } = ask,
    read = yes === fresh,
    back = yes && atSave();
  log.line('you', `Answered: ${$(yes ? 'yes' : 'no').textContent}`);
  closeAsk();
  if (back) return void goBack();
  if (!read) return;
  // no need to wait for a pause
  sought = null;
  rowsDue = 'scan';
  lastPress = Math.min(lastPress, performance.now() - 3000);
  if (['song', 'chain', 'phrase'].includes(remote.kind)) readScreen();
  else tell('That starts once the M8 shows the Song, Chain or Phrase screen.');
}

$('yes').onclick = () => answer(true);
$('no').onclick = () => answer(false);

addEventListener(
  'keydown',
  e => {
    if (e.code === 'Escape' && locked && stoppable) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!stopping) log.line('you', 'Esc: stop reading');
      stopping = true;
      return;
    }
    if (
      !ask ||
      $('ask').hidden ||
      asking ||
      typing(e) ||
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.target.closest?.('#keybox')
    )
      return;
    // the letter N, wherever it is on this keyboard
    const yes = /Enter$/.test(e.code) && !picked && e.target.tagName !== 'BUTTON',
      no = /^[a-z]$/i.test(e.key) ? /n/i.test(e.key) : e.code === 'KeyN';
    if (!yes && !no) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    answer(yes);
  },
  true
);

// The song rows, and after them only the chains and phrases that are new in the song or that the app has
// never seen.
async function scan() {
  const chain = c =>
    !met.has('chain ' + hex(c)) &&
    (doubt.chains.has(c) ||
      (song.blank && !have.chains.has(c)) ||
      !before.chains.has(c) ||
      since.has('chains' + c));
  const phrase = p =>
    !met.has('phrase ' + hex(p)) &&
    (doubt.phrases.has(p) ||
      (song.blank && !have.phrases.has(p)) ||
      !before.phrases.has(p) ||
      since.has('phrases' + p));
  const [p] = $('checking').querySelectorAll('p'),
    text = p.textContent.replace(/…$/, '');
  sought = { chain, phrase, found: { chain: 0, phrase: 0 } };
  const had = [...since.keys()];
  const n = await remote.readSong(
    (at, part) => {
      p.textContent = `${text}: ${at}`;
      const row = /^song rows (\d+)/.exec(at);
      lock(true, row ? (row[1] / 256) * 0.3 : part ? 0.3 + part * 0.7 : 1);
    },
    { want: { chain, phrase }, grooves: !song.blank || song.groovesRead(), stopped: () => stopping }
  );
  const rows = [...loaded].filter(([r, was]) => rowText(r) !== was).length,
    { found } = sought,
    more = ['chain', 'phrase']
      .filter(k => found[k])
      .map(k => plural(found[k], k))
      .join(' and ');
  sought = null;
  note = [
    n.stopped && 'Stopped.',
    !loaded.size
      ? 'Read the song rows.'
      : rows
        ? `${plural(rows, 'song row')} changed.`
        : 'The song rows are the same.',
    more && `Read ${more} that the app did not know.`,
    differences(),
    loaded.size &&
      !n.stopped &&
      'A change inside an older phrase shows when you open it, or with Read full song.'
  ]
    .filter(Boolean)
    .join(' ');
  // Changed after the last save, and now all as it was then: the M8 is back at that save. Other changes: its
  // file may have changed too.
  if (n.stopped) return;
  const chains = new Set([...Array(2048).keys()].map(i => song.chainAt(i >> 3, i & 7))),
    phrases = new Set([...chains].flatMap(c => (c === EMPTY ? [] : stepsOfChain(c).map(s => s[0]))));
  if (
    had.some(k => !since.has(k)) &&
    ![...since].some(([k, was]) => {
      const [part, id] = partOf(k);
      return (
        was &&
        (part === 'rows' || (part === 'chains' && chains.has(id)) || (part === 'phrases' && phrases.has(id)))
      );
    })
  ) {
    // the M8 has just shown it
    for (const [k, was] of [...since]) {
      const [part, id] = partOf(k),
        kind = { rows: 'song row', chains: 'chain', phrases: 'phrase' }[part];
      if (!was && kind && met.has(`${kind} ${hex(id)}`)) mark(part, id, false);
    }
    return goBack();
  }
  if (card && (rows || tally?.chain.size || tally?.phrase.size)) {
    card = fresh.card = null;
    flushAt ||= setTimeout(flush, 700);
  }
}

// ---- which song, and remembering it ----
// identity: { id, name, base } of the song on the M8 once recognised. Nothing is remembered before that.
let fresh = {},
  sent = new Map(),
  flushAt = 0;

function learn(part, key, value) {
  const k = part + key,
    text = JSON.stringify(value),
    old = !have?.[part] || have[part].has(+key) ? notes.get(k) : undefined;
  have?.[part]?.add(+key);
  if (old !== text) stamp++;
  if (!identity) return;
  if (old !== text) keepOld(part, key, old, text);
  seen.add(k);
  value === null ? notes.delete(k) : notes.set(k, text);
  if (sent.get(k) === text) return;
  sent.set(k, text);
  (fresh[part] ??= {})[key] = value;
  flushAt ||= setTimeout(flush, 700);
}

let saving = Promise.resolve(),
  renaming = false,
  unsure = ''; // unsure: doubt as it is in the .m8a

const notSure = () =>
  JSON.stringify({
    chains: [...doubt.chains].sort((a, b) => a - b),
    phrases: [...doubt.phrases].sort((a, b) => a - b)
  });

async function flush() {
  clearTimeout(flushAt);
  flushAt = 0;
  // what comes in meanwhile goes to the new file
  if (renaming) {
    flushAt = setTimeout(flush, 200);
    return;
  }
  if (!identity) return;
  const now = notSure();
  if (now !== unsure) fresh.doubt = JSON.parse((unsure = now));
  if (!Object.keys(fresh).length) return;
  const data = fresh,
    id = identity.id;
  fresh = {};
  if (log.on && !log.job)
    log.line(
      'app',
      `Saved to ${id}.m8a: ` +
        Object.entries(data)
          .map(([k, v]) =>
            ['rows', 'chains', 'phrases', 'grooves', 'marks', 'signs'].includes(k)
              ? `${Object.keys(v).length} ${k}`
              : k === 'since'
                ? 'how that was at the last save'
                : k === 'doubt'
                  ? 'what is not certain'
                  : k
          )
          .join(', ')
    );
  const r = await (saving = fetch('/api/learned?id=' + encodeURIComponent(id), {
    method: 'POST',
    body: JSON.stringify(data),
    keepalive: JSON.stringify(data).length < 60000
  }).catch(() => null));
  if (!r?.ok) {
    note = 'Could not save the .m8a file.';
    sent.clear();
    unsure = '';
    report();
    // with whatever is saved next
    if (data.saved) fresh.saved ??= data.saved;
    if (dirty) fresh.dirty = dirty;
    for (const [k, was] of since) mark(...partOf(k), was);
  }
  showFile();
}

addEventListener('pagehide', () => {
  flush();
});

async function keep() {
  // a spare copy of the .m8a as it is now
  await flush();
  // better without a copy than not at all
  if (identity)
    await fetch('/api/keep?id=' + encodeURIComponent(identity.id), { method: 'POST' }).catch(() => {});
}

async function reopen(who) {
  identity = null;
  await open(who.base, who.id);
  fresh = {};
  sent.clear();
  loaded = new Map(
    [...Array(256).keys()].filter(r => have.rows.has(r) || !song.blank).map(r => [r, rowText(r)])
  );
  identity = who;
  closeAsk();
  met = new Set();
  before = { chains: new Set(), phrases: new Set() };
  for (const text of loaded.values())
    for (const c of text.split(',').map(Number))
      if (c !== EMPTY && !before.chains.has(c)) {
        before.chains.add(c);
        for (const [p] of stepsOfChain(c)) if (p !== EMPTY) before.phrases.add(p);
      }
}

async function known({ name, groove, rows }) {
  // the M8 has told us its song
  await flush();
  await saving;
  const load = loading?.done ? loading : null,
    stored = savedEarly;
  loading = savedEarly = null;
  otherFile = '';
  const r = await fetch('/api/match', {
    method: 'POST',
    body: JSON.stringify({ name, rows, loaded: load?.file })
  });
  if (!r.ok) throw new Error(await r.text());
  const { back = [], sure: same, was, ...who } = await r.json();
  await reopen(who);
  if (stored) saved(stored.file);
  if (early) {
    early = false;
    changing();
  }
  if (load && !same && /^\//.test(was ?? '') && /^\//.test(load.file)) otherFile = was;
  // the file the notes went back to
  const sure = same && rows.every(x => x.chains.every((c, t) => c === song.chainAt(x.row, t)));
  if (!sure)
    for (const k of back) {
      // the most likely, but it has to be seen
      const [part, id] = partOf(k);
      if (part !== 'chains' && part !== 'phrases') continue;
      doubt[part].add(id);
      have[part].delete(id);
    }
  const unknown = !before.chains.size,
    empty = rows.every(r => r.chains.every(c => c === EMPTY));
  if (!connecting) due(sure && have.rows.size === 256 ? false : 'load');
  else {
    rowsDue = false;
    if (!(unknown && empty))
      ask = { fresh: unknown, file: !unknown && !have.rows.size && !live.size ? who.base : null, odd: [] };
  }
  connecting = false;
  log.line(
    'app',
    `Song "${name}": using ${who.id}.m8a${who.pinned ? ', chosen by you' : ''}` +
      (who.base ? `, on top of the backup ${who.base}` : '')
  );
  songGroove = groove;
  fresh.groove = groove;
  flushAt ||= setTimeout(flush, 700);
  await listSongs();
  $('song').value = 'm8a:' + who.id;
  remember('m8a:' + who.id);
  offer();
  log.due = true;
  if (load)
    log.line(
      'app',
      sure
        ? `The M8 loaded ${load.file} again, so the notes went back to the last save: ` +
            (back.length ? plural(back.length, 'part') : 'nothing') +
            ` had changed`
        : `The M8 loaded ${load.file || 'a file'}. The app cannot be sure that is the one it ` +
            `knows, so it offers to check the rows` +
            (otherFile ? `. The notes are from ${otherFile}` : '') +
            (back.length ? ` and ${plural(back.length, 'changed part')} count as not seen` : '')
    );
  note = sure && back.length ? WENT_BACK : '';
}

const forget = because => {
  closeAsk();
  if (identity && because) log.line('app', `Has to recognise the song again, because ${because}`);
  lostSong = because ?? '';
  still = left = null;
  flush();
  identity = null;
  tries = 0;
  offer();
};

// While connected, picking another file offers to tie it to the song on the M8.
function offer() {
  const v = $('song').value,
    other = !!identity && !!v && v !== 'm8a:' + identity.id;
  $('auto').hidden = other || !identity?.pinned;
  $('use').hidden = !identity?.name || (!other && identity.pinned);
  if (identity) $('use').textContent = `Always use this for ${identity.name}`;
  showFile();
  countUnused();
}

// Other .m8a files for this song pile up when it was not recognised. Once one is chosen, the rest can go.
let unused = [];

async function countUnused() {
  const id = identity?.pinned ? identity.id : null,
    found = id
      ? await fetch('/api/leftovers?id=' + encodeURIComponent(id)).then(
          r => (r.ok ? r.json() : []),
          () => []
        )
      : [];
  if (id !== (identity?.pinned ? identity.id : null)) return; // another song meanwhile
  unused = found;
  const n = unused.length;
  $('tidy').hidden = !n;
  $('tidy').textContent = `Remove ${n} unused file${n === 1 ? '' : 's'}`;
  $('tidy').title = unused.map(x => x.id).join('\n');
}

async function tidy() {
  await countUnused();
  if (!unused.length || !identity) return;
  const { id, name } = identity,
    list = unused,
    n = list.length,
    day = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const lines = list
    .slice(0, 20)
    .map(
      x =>
        `${x.id}   (` +
        (x.notes ? `${x.notes} phrase${x.notes === 1 ? '' : 's'} with notes` : 'no notes') +
        `, ${day(x.saved)})`
    );
  if (
    !confirm(
      `${name} uses the file "${id}". Remove ` +
        (n === 1 ? 'this other file' : `these ${n} other files`) +
        `?\n\n${lines.join('\n')}${n > 20 ? `\nand ${n - 20} more` : ''}\n\n` +
        `${n === 1 ? 'It goes' : 'They go'} to the Recycle Bin. Nothing changes on the M8 or ` +
        `in your backups.`
    )
  )
    return;
  $('tidy').disabled = true;
  say('Removing the files…');
  const r = await fetch('/api/leftovers?id=' + encodeURIComponent(id), {
    method: 'POST',
    body: JSON.stringify(list.map(x => x.id))
  }).catch(() => null);
  $('tidy').disabled = false;
  await listSongs();
  await countUnused();
  tell(
    r?.ok ? `Removed ${n} unused file${n === 1 ? '' : 's'}.` : (await r?.text()) || 'Lost the local server'
  );
}

$('tidy').onclick = tidy;

async function tidyLater() {
  // after a choice, once the song has been recognised again and the M8 is back where it was
  for (let i = 0; i < 200 && source && !(identity?.pinned && !remote.busy && !locked && !mask); i++)
    await new Promise(r => setTimeout(r, 100));
  if (source && identity?.pinned && !remote.busy) tidy();
}

async function choose(what) {
  await flush();
  const r = await fetch('/api/pin', {
    method: 'POST',
    body: JSON.stringify({ name: identity.name, ...what })
  });
  if (!r.ok) {
    note = await r.text();
    $('song').value = 'm8a:' + identity.id;
    offer();
    report();
    return false;
  }
  // already in use
  if (what.id === identity.id) {
    identity.pinned = true;
    return offer();
  }
  lostSong = 'you chose another file for this song';
  closeAsk();
  identity = null;
  tries = 0;
  offer();
  loose = true;
  readScreen();
}

$('use').onclick = () => {
  const v = $('song').value;
  choose(v.startsWith('m8a:') ? { id: v.slice(4) } : { file: v }).then(ok => ok !== false && tidyLater());
};
$('auto').onclick = () => choose({});
// What it says is on one line beside the Connect button. If it is too long for that, it hangs below the buttons
// for a while. Moving about changes only its first part, and does not open it again.
let lastSaidNews = '',
  openTill = 0,
  foldSoon = 0;
const say = t => {
  const e = $('read');
  if (e.textContent === t) return;
  e.textContent = e.title = t;
  const said = note && t.endsWith(note) ? note : t;
  if (said !== lastSaidNews) {
    lastSaidNews = said;
    openTill = performance.now() + 12000;
    clearTimeout(foldSoon);
    foldSoon = setTimeout(foldMessage, 12000);
  }
  foldMessage();
};

function foldMessage() {
  const e = $('read');
  e.classList.remove('long');
  e.style.left = '';
  if (e.scrollWidth <= e.clientWidth || performance.now() >= openTill - 5) return;
  e.classList.add('long');
  e.style.left = Math.max(10, Math.min($('status').offsetLeft, innerWidth - e.offsetWidth - 10)) + 'px';
}

const send = async m => {
  if (unseen && m & 0x72) {
    const to = m & 0x20 ? 1 : -1;
    if (m & 0x12 || unseen.pos === (to > 0 ? 15 : 0)) await noteShown();
    else unseen.pos += to;
  }
  return watchCopy(m) ?? toM8(m);
};

const toM8 = m =>
  fetch('/api/buttons?mask=' + m, { method: 'POST' }).then(r => {
    if (!r.ok) throw new Error('M8 is not connected');
  });

const remote = new M8Remote(screen, {
  send,
  model: () => song,
  onPhrase(p) {
    for (const g of guess.values()) g.read.add(p.id);
    if (identity)
      meet(
        'phrase',
        p.id,
        () =>
          have?.phrases.has(p.id) && live.has(p.id)
            ? JSON.stringify(live.get(p.id)) === JSON.stringify(p.rows)
            : undefined,
        'phrases',
        p.rows
      );
    if (
      tally &&
      have?.phrases.has(p.id) &&
      live.has(p.id) &&
      JSON.stringify(live.get(p.id)) !== JSON.stringify(p.rows)
    )
      tally.phrase.add(p.id);
    if (log.on) {
      const old = have?.phrases.has(p.id) ? live.get(p.id) : null,
        steps = old ? p.rows.map((x, i) => (x.join() === old[i].join() ? -1 : i)).filter(i => i >= 0) : [];
      if (!old) took('phrase', () => `Phrase ${hex(p.id)}: first time seen`);
      else if (steps.length)
        took(
          'phrase',
          () =>
            `Phrase ${hex(p.id)}, ` +
            (steps.length > 3
              ? `${steps.length} steps changed`
              : steps
                  .map(
                    i => `step ${i.toString(16).toUpperCase()}: ${old[i].join(' ')} → ${p.rows[i].join(' ')}`
                  )
                  .join(', '))
        );
    }
    if (unseen?.id === p.id && p.rows[unseen.step][0] === unseen.text) unseen = null;
    // for typed notes
    const was = live.get(p.id)?.[p.step],
      now = p.rows[p.step];
    if (was && was.join() !== now.join() && parseInt(now[1], 16) < 128) velocity = parseInt(now[1], 16);
    live.set(p.id, p.rows);
    doubt.phrases.delete(p.id);
    learn('phrases', p.id, p.rows);
    signs.set(p.id, p.sign);
    learn('signs', p.id, p.sign);
    signed = p;
  },
  onSongPage(v) {
    // another song was loaded without the app noticing: most of the page is different
    // a big paste changes a lot too
    if (!identity || remote.busy || rowsDue || performance.now() - lastEdit < 3000) return;
    let used = 0,
      wrong = 0;
    for (const r of v.rows)
      r.chains.forEach((c, t) => {
        const o = song.chainAt(r.row, t);
        if (c !== EMPTY || o !== EMPTY) {
          used++;
          if (c !== o) wrong++;
        }
      });
    if (wrong > Math.max(12, used / 4))
      forget(
        `${wrong} of ${used} places on this Song page are different, without a press that ` +
          `could have done it`
      );
  },
  onMove(at, v) {
    if (v.kind === 'phrase' && !at.sure && !remote.likely) return;
    Object.assign(cur, { row: at.row, chain: at.chain, track: at.track });
    if (v.kind === 'phrase') {
      cur.step = at.step ?? cur.step;
      cur.field = Math.min(at.field ?? 0, colsOf() - 1);
      if (v.col > 2) cur.part = (v.col + 1) % 2;
    }
    if (remote.busy) return; // settled when the job ends
    hold(v.kind);
    if (!still) look = null;
    render();
  }
});

async function job(text, fn, keep) {
  if (!source || remote.busy) {
    why = '';
    return;
  }
  say(text);
  rowAt = -1000;
  $('sync').disabled = true;
  log.begin(text, why);
  why = '';
  let problem = '';
  const began = performance.now();
  tally = { chain: new Set(), phrase: new Set() };
  try {
    await fn();
  } catch (e) {
    note = problem = e.message;
  }
  tally = null;
  // a long one cannot be played back exactly, so there has to be a state right after it
  if (performance.now() - began > 1500) log.due = true;
  log.end(
    problem,
    log.job?.took &&
      Object.entries(log.job.took)
        .map(([k, n]) => plural(n, k))
        .join(', ')
  );
  if (note && !problem) log.line('app', `Says: ${note}`);
  // The job let go of every button. Keep Option or Shift if they are still down, but not arrows, Edit or
  // Start.
  for (const k of [...held]) if (![0x02, 0x10, keep].includes(KEYS[k])) held.delete(k);
  mask = 0;
  press();
  if (startLater) {
    const m = startLater;
    startLater = 0;
    queue = queue
      .then(async () => {
        if (m & 0x10) await send(0x10);
        startKey(!!(m & 0x10));
        await send(m);
        await new Promise(r => setTimeout(r, 30));
        await send(mask);
      })
      .catch(() => {});
  }
  hold(remote.kind);
  $('sync').disabled = false;
  render();
  report();
}

// The app moves the M8 by itself for a few seconds here, so say so and take no buttons meanwhile.
let locked = false,
  stoppable = false;

function lock(on, part = 0) {
  locked = on;
  document.body.classList.toggle('locked', on);
  $('checking').hidden = !on;
  $('checking').querySelector('i').style.width = part * 100 + '%';
}

let stopping = false; // Esc, while something longer is being read

async function lockedJob(text, fn, long) {
  stopping = false;
  const [p, q] = $('checking').querySelectorAll('p');
  p.textContent = text;
  q.textContent = long ? 'Keys are locked meanwhile. Esc stops it.' : 'Keys are locked for a few seconds.';
  stoppable = !!long;
  lock(true);
  try {
    await job(text, fn);
  } finally {
    lock(false);
  }
}

function report() {
  const v = remote.view(),
    at = remote.at;
  if (!v) return say(screen.title() ? `M8: ${screen.title()}` : 'Waiting for the M8…');
  const track = at.track + 1,
    row = hex(at.row);
  if (adrift && adrift === shownId())
    return say(
      `M8: ${v.kind} ${hex(v.id)}. It is not in the song yet: ` +
        (v.kind === 'chain'
          ? 'put it there on the Song screen'
          : 'put it in a chain, and the chain on the Song screen') +
        ` (${m8Key('X')} on an empty spot).`
    );
  say(
    (v.kind === 'groove'
      ? `M8: groove ${hex(v.id)}, ${v.ticks.length ? v.ticks.join(' ') : 'no'} ticks per step.`
      : v.kind === 'song'
        ? `M8: song row ${row}, track ${track}.`
        : v.kind === 'chain'
          ? `M8: chain ${hex(v.id)}, step ${at.chain.toString(16).toUpperCase()}, track ${track}.`
          : `M8: phrase ${hex(v.id)}, track ${track}, song row ${row}, chain step ` +
            `${at.chain.toString(16).toUpperCase()}.`) + (note ? ' ' + note : '')
  );
}

function readScreen() {
  if (!song || remote.busy || !source || recognising) return;
  const sure = remote.absorb();
  if (!identity && shownProject && remote.kind === 'song') {
    const info = shownProject;
    shownProject = null;
    return recognise(info);
  }
  if (!identity && remote.kind && tries < 3) {
    if (mask) return;
    if (!loose) {
      loose = true;
      settle = setTimeout(readScreen, 400);
      return;
    }
    loose = false;
    tries++;
    why = lostSong || 'the app has just been connected';
    return lockedJob('Recognising the song…', () => remote.identify(known)).then(() => {
      openAsk();
      readScreen();
    });
  }
  // Only step out to the Song screen to check the position when no button is being used.
  if (sure) adrift = '';
  else if (adrift && adrift === shownId()) {
    loose = false;
    return report();
  }
  if (!sure && !mask) {
    const idle = performance.now() - lastPress;
    if (!loose || idle < 400) {
      loose = true;
      clearTimeout(settle);
      settle = setTimeout(readScreen, idle < 400 ? 410 - idle : 400);
      return;
    }
    loose = false;
    why =
      lostWhy ||
      (remote.at.sure === false && !identity
        ? 'the song is not known yet'
        : `the M8 shows ${remote.kind} ` +
          (remote.view()?.id === undefined ? '' : hex(remote.view().id)) +
          `, and the app cannot tell where in the song that is (it was at ${place(remote.at)})`);
    lostWhy = '';
    return job('Finding the position…', async () => {
      await remote.locate();
      adrift = remote.at.sure || remote.kind === 'song' ? '' : shownId();
    });
  }
  loose = false;
  report();
  drawOffer();
  // Presses made during a check are lost, so it waits for a pause in the work.
  const pause = work => {
    const idle = performance.now() - lastPress;
    if (idle >= 3000) return work();
    clearTimeout(settle);
    settle = setTimeout(readScreen, 3050 - idle);
  };
  if ((rowsDue === 'scan' || go) && identity && !mask && ['song', 'chain', 'phrase'].includes(remote.kind))
    return void pause(() => {
      const reason = rowsDue;
      due(false);
      drawOffer();
      if (reason === 'scan') {
        why = 'you answered that it may have changed';
        if (!before.chains.size) why = 'you asked for it';
        return lockedJob(before.chains.size ? 'Looking for changes…' : 'Reading the song…', scan, true);
      }
      why = 'you asked for it';
      return lockedJob('Checking the M8 for changes…', async () => {
        await remote.readRows(at => lock(true, parseInt(at.match(/\d+/)) / 256));
        const n = reason === 'load' ? [...loaded].filter(([r, text]) => rowText(r) !== text).length : 0,
          other = otherFile;
        otherFile = '';
        // chains and phrases can have changed inside as well
        if (n || other)
          note =
            `${other ? `The notes here are from ${other}, another file. ` : ''}` +
            (n ? `${n} song row${n > 1 ? 's' : ''} changed${other ? '' : ' since last time'}. ` : '') +
            `Read full song to be sure of the rest.`;
        else note = 'Checked: the song rows are the same.';
      }).then(readScreen);
    });
  // Without a matching file nothing else says how long the steps are.
  if (song.blank && !song.groovesRead() && !triedGrooves && !ask && remote.kind === 'phrase' && !mask) {
    pause(() => {
      triedGrooves = true;
      why = 'nothing tells yet how long the steps are in this song';
      return job('Reading the grooves…', () => remote.readGrooves(8));
    });
  }
}

// Clear Unused Phrases on the M8 also merges duplicates, and all it says is how many it freed. So do the same
// here.
const NOTHING = Array.from({ length: 16 }, () => ['---', '--', '--', '---00', '---00', '---00']),
  FREE = Array.from({ length: 16 }, () => [EMPTY, 0]);
let freedShown = false;
// The M8 can get stuck when it is let go in the middle of a question.
let question = false;

function watchQuestion() {
  const now =
    !!source &&
    !screen.title() &&
    Array.from({ length: 24 }, (_, r) => screen.text(0, r, 40)).some(t => /\bOK CANCEL\b/.test(t));
  // m8-array.exe asks before it closes
  if (now !== question) {
    question = now;
    window.chrome?.webview?.postMessage('asking ' + +now);
  }
}

function watchClear() {
  const m = /^(\d+) CHAINS \/ (\d+) PHRASES FREED!/.exec(screen.text(0, 23, 40).trim());
  if (m && !freedShown && identity && song) cleared(+m[1], +m[2]);
  freedShown = !!m;
}

async function cleared(chains, phrases) {
  if (chains || phrases) {
    const id = identity;
    await keep();
    if (identity !== id) return;
  }
  // the M8 has renumbered them
  if (guess.size) {
    guess.clear();
    keepGuesses();
  }
  const all = [...Array(256).keys()],
    nothing = JSON.stringify(NOTHING),
    textOf = p =>
      doubt.phrases.has(p) || (song.blank && !live.has(p))
        ? null
        : JSON.stringify(live.get(p) ?? Array.from({ length: 16 }, (_, s) => fileFields(p, s)));
  const rows = all.map(r => Array.from({ length: 8 }, (_, t) => song.chainAt(r, t))),
    stepsOf = c =>
      doubt.chains.has(c) || (song.blank && !have.chains.has(c))
        ? null
        : Array.from({ length: 16 }, (_, i) => {
            const s = song.chainStep(c, i);
            return [s.phrase, s.transpose];
          });
  const done = clearUnused({ rows, stepsOf, textOf }),
    merged = [...done.phrases.keys()].filter(p => textOf(p) !== nothing).length;
  due('clear'); // whatever comes out of this, the rows are quick to check
  changing(
    merged > phrases || done.chains.size > chains || done.unread || done.unsure.size ? 'renumbered' : true
  );
  log.line(
    'app',
    `Followed Clear unused phrases: the M8 freed ${chains} chains and ${phrases} ` +
      `phrases, the app merged ${done.chains.size} and ${done.phrases.size}`
  );
  if (merged > phrases || done.chains.size > chains)
    return tell(
      'The M8 cleared its phrases, but the notes here are out of date. Read full song ' +
        'brings them up to date.'
    );
  const whole = !done.unread && !done.unsure.size && (!song.blank || have.rows.size === 256);
  // A phrase that was never read can be the same as one the app knows, with a lower number. The M8 uses that
  // one now. The chains where this is possible count as not seen.
  const inUse = [...new Set(rows.flat())].filter(c => c !== EMPTY),
    lowest = inUse.some(c => !stepsOf(c))
      ? -1
      : Math.min(
          ...inUse.flatMap(c => stepsOf(c).map(s => s[0])).filter(p => p !== EMPTY && textOf(p) === null)
        );
  for (const [c, steps] of done.steps) song.setChain(c, steps);
  for (const c of done.usedChains)
    if (stepsOfChain(c).some(([p]) => p !== EMPTY && p > lowest && p < 0xe0)) {
      if (!since.has('chains' + c) && have.chains.has(c)) mark('chains', c, notes.get('chains' + c) ?? null);
      doubt.chains.add(c);
      have.chains.delete(c);
    }
  rows.forEach((row, r) => {
    if (row.some(c => done.chains.has(c)))
      song.setRow(
        r,
        row.map(c => done.chains.get(c) ?? c)
      );
  });
  if (whole) {
    // what is left over is free now, and the signs follow from what is in use
    for (const c of have.chains) if (!done.usedChains.has(c)) song.setChain(c, FREE);
    const seen = new Map();
    for (const c of done.usedChains)
      for (let i = 0; i < song.chainLength(c); i++) {
        const p = song.chainStep(c, i).phrase;
        seen.set(p, [...(seen.get(p) ?? []), c]);
      }
    for (const p of [...live.keys()]) {
      const at = seen.get(p),
        sign = !at || at.length < 2 ? '' : new Set(at).size > 1 ? '^' : '*';
      if (!at) {
        live.set(p, NOTHING);
        learn('phrases', p, NOTHING);
      }
      signs.set(p, sign);
      learn('signs', p, sign);
    }
    due(false);
  }
  render();
  drawOffer();
  tell(
    `Followed the clear on the M8: ${done.chains.size} chains and ${done.phrases.size} ` +
      `phrases merged.` +
      (whole ? '' : ' Some of the song was not read yet, so a check of the rows is a good idea.')
  );
}

// The M8 sends each picture in one go, 1 to 5 ms long, and then nothing for about 30 ms. So a short silence
// means it is complete.
const QUIET = 8;
let whole = 0,
  news = false; // news: something changed that has not been taken in yet

function finished() {
  if (!source || !song) return;
  logScreen();
  if (remote.busy) return;
  watchSelection();
  takeCopy();
  takeNew();
  // instruments have folders of their own
  const t = screen.title();
  if (t !== SAVING) lastTitle = t || lastTitle;
  else if (lastTitle === 'PROJECT') {
    const at = folderShown();
    if (at !== null && at !== folder) setFolder(at);
  }
  const p = projectNow();
  if (p) {
    project = p;
    renamed = !!identity && p.name.toUpperCase() !== identity.name;
  }
  // anything else is left to readScreen
  if (news && identity && remote.agrees(performance.now() - lastPress < 60)) remote.absorb();
  news = false;
  pickMode(performance.now(), true);
}

// the version of the M8's screen that was last looked at for a question, and for a message
let asked = -1,
  watched = -1;

function onData(e) {
  screen.feed(Uint8Array.from(atob(JSON.parse(e.data)), c => c.charCodeAt(0)));
  // first, so that remote.kind is the screen shown now
  log.data();
  const changed = remote.touch();
  if (asked !== screen.version) {
    asked = screen.version;
    watchQuestion();
  }
  if (!remote.busy) {
    if (watched !== screen.version) {
      watched = screen.version;
      watchClear();
      watchCard();
    }
    if (remote.kind && (replaced || renamed)) {
      if (identity && replaced) {
        forget('a file was picked on the Load screen, or NEW was pressed');
        shownProject = project;
      } else if (identity && project) rename(project.name);
      replaced = renamed = false;
    }
  }
  if (changed && !remote.busy && mask) remote.follow();
  if (changed && !remote.busy) {
    news = true;
    clearTimeout(settle);
    settle = setTimeout(readScreen, 60);
  }
  clearTimeout(whole);
  whole = setTimeout(finished, QUIET);
}

function disconnect(msg) {
  log.line('app', msg ? `Disconnected: ${msg}` : 'Disconnected');
  if (still) Object.assign(cur, still); // stay with what is on screen
  forget();
  if (mutes.some(Boolean)) {
    mutes = [];
    render();
  }
  markMap();
  source?.close();
  source = null;
  watchQuestion();
  cued = null;
  playback.stop();
  held.clear();
  mask = 0;
  clearTimeout(settle);
  clearTimeout(whole);
  sel = null;
  $('sync').textContent = 'Read full song';
  lock(false);
  document.body.classList.remove('live');
  $('link').textContent = 'Connect M8';
  look = null;
  setMode('none');
  say('');
  if (msg) $('pos').textContent = msg;
  fit();
}

$('link').onclick = () => {
  if (source)
    return question &&
      !confirm('The M8 is asking OK or CANCEL. Answer it first, or it may get stuck.\n\nDisconnect anyway?')
      ? undefined
      : disconnect();
  connecting = true;
  song ??= blankSong();
  screen.reset();
  remote.reset();
  identity = null;
  adrift = '';
  tries = 0;
  triedGrooves = freedShown = replaced = renamed = false;
  due(false);
  drawOffer();
  project = shownProject = null;
  note = '';
  loading = saveTo = savedEarly = null;
  early = false;
  lastTitle = lastSaid = '';
  const mine = (source = new EventSource('/api/live'));
  $('link').textContent = 'Connecting…';
  source.addEventListener('data', onData);
  source.addEventListener('status', async e => {
    const s = JSON.parse(e.data);
    log.event('s', s);
    if (s.error) return disconnect(s.error);
    log.line('app', `Connected to ${s.connected}`);
    document.body.classList.add('live');
    $('link').textContent = `Disconnect ${s.connected}`;
    fit();
    // The M8 sometimes ignores a redraw request, so ask until a screen arrives.
    for (let i = 0; i < 10 && source === mine; i++) {
      await new Promise(r => setTimeout(r, 500));
      if (screen.title()) return;
      fetch('/api/redraw', { method: 'POST' });
    }
  });
  source.onerror = () => disconnect('Lost the local server');
};

// The M8's selection: song rows and tracks on the Song screen, steps on the Chain screen. Its box ends at the
// edge of the screen, so what has scrolled out of sight is remembered.
let sel = null;

function watchSelection() {
  if (remote.busy) return;
  const b = screen.box(),
    v = b && remote.view();
  let now = null;
  if (v?.kind === 'chain') now = { kind: 'chain', from: b.from, to: b.to };
  if (v?.kind === 'song') {
    const first = v.rows[0].row,
      cw = screen.cw,
      // track 1 starts at column 4, three letters each, and its box sticks out half a letter on either side
      at = x => Math.max(0, Math.min(7, Math.round(x / (3 * cw))));
    now = {
      kind: 'song',
      from: first + b.from,
      to: first + b.to,
      left: at(b.left - (4 * cw - 3)),
      right: at(b.right - (6 * cw - 1))
    };
    if (sel?.kind === 'song' && b.from === 0 && sel.from < first) now.from = sel.from;
    if (sel?.kind === 'song' && b.to === 15 && sel.to > first + 15) now.to = sel.to;
  }
  if (!!now !== !!sel) $('sync').textContent = now ? 'Read selection' : 'Read full song';
  sel = now;
}

// Reads chains or phrases again that the app may have wrong: the selection, or without one the chain at the
// cursor.
function reread() {
  if (!source) return tell('Connect the M8 first.');
  if (remote.busy || locked || mask) return;
  const v = remote.view(),
    song_ = v?.kind === 'song',
    it = sel?.kind === v?.kind ? sel : null;
  if (!song_ && v?.kind !== 'chain')
    return tell(
      'Select chains on the Song screen or phrases on the Chain screen first. The phrase ' +
        'on the M8 itself is always up to date.'
    );
  if (v.cursor === null || (song_ && v.track === null)) return;
  const row = song_ && v.rows[v.cursor].row,
    area = it ?? (song_ ? { from: row, to: row, left: v.track, right: v.track } : { from: 0, to: 15 });
  if (
    song_ &&
    ![...Array(area.to - area.from + 1)].some((_, i) =>
      [...Array(area.right - area.left + 1)].some(
        (_, t) => song.chainAt(area.from + i, area.left + t) !== EMPTY
      )
    )
  )
    return tell('There are no chains there.');
  setFollow(false);
  look = picked = null;
  note = '';
  const h = n => n.toString(16).toUpperCase(),
    range = (a, b, f) => (a === b ? f(a) : `${f(a)} to ${f(b)}`);
  why = song_
    ? `you asked for song row ${range(area.from, area.to, hex)}, track ` +
      `${range(area.left, area.right, t => t + 1)}`
    : `you asked for chain ${hex(v.id)}, step ${range(area.from, area.to, h)}`;
  const [p] = $('checking').querySelectorAll('p'),
    text = it ? 'Reading the selection' : 'Reading the chain',
    progress = (at, part = 0) => {
      p.textContent = `${text}: ${at}`;
      lock(true, part);
    };
  lockedJob(
    text + '…',
    async () => {
      const n = song_
        ? await remote.readSong(progress, { area, stopped: () => stopping })
        : await remote.readSteps(area.from, area.to, progress, () => stopping);
      note =
        `${n.stopped ? 'Stopped. ' : ''}Read ` +
        (n.chains ? plural(n.chains, 'chain') + ' and ' : '') +
        `${plural(n.phrases, 'phrase')} again. ${differences() || 'Nothing had changed.'}`;
    },
    true
  );
}

$('sync').onclick = () =>
  sel
    ? reread()
    : (why = 'you pressed Read full song') &&
      job('Reading the song…', async () => {
        due(false);
        drawOffer();
        await keep();
        const t = performance.now(),
          n = await remote.readSong(p => say(`Reading the song: ${p}`));
        note = (
          `Read the grooves, ${n.chains} chains and ${n.phrases} phrases in ` +
          `${Math.round((performance.now() - t) / 1000)} s. ${differences()}`
        ).trim();
      });

const goPicked = () => {
  if (!picked || !source || remote.busy) return;
  const to = picked;
  picked = null;
  setFollow(false);
  jump(to);
};

const jump = to =>
  (why = `you asked for ${place(to)}`) &&
  job('Moving the M8…', async () => {
    note = '';
    bound = to;
    try {
      await remote.goto(to);
    } finally {
      bound = null;
    }
    if (!trip) look = null;
  });

// ---- a start point of our own: M sets it, Ctrl+Space plays from it while the M8 stays where it is being
// edited ----
// Markers: the start point and the M8's bookmarks, in the order of the song. After the last comes the first
// again.
function toMarker(dir) {
  if (!song) return;
  const here = middle(),
    order = p => p.row * 16 + p.chain,
    has = (p, t) => phraseAt(p, t).phrase !== EMPTY,
    all = [];
  const add = (p, tracks) => {
    const track = tracks.includes(cur.track) ? cur.track : tracks[0];
    if (track !== undefined && !all.some(x => order(x) === order(p)))
      all.push({ ...p, track, step: 0, field: 0 });
  };
  const tracks = [...Array(8).keys()];
  if (startAt)
    add(
      { row: startAt.row, chain: startAt.chain },
      tracks.filter(t => has(startAt, t))
    );
  for (let row = 0; row < 256; row++)
    if (song.marks(row))
      add(
        { row, chain: 0 },
        tracks.filter(t => (song.marks(row) >> t) & 1 && has({ row, chain: 0 }, t))
      );
  if (!all.length) return tell('No markers yet: set a start point here, or bookmarks on the M8.');
  all.sort((a, b) => order(a) - order(b));
  const next =
    dir > 0
      ? (all.find(p => order(p) > order(here)) ?? all[0])
      : (all.findLast(p => order(p) < order(here)) ?? all.at(-1));
  lookAt(next);
}

let told = 0;

function tell(text) {
  // a short message that goes away again
  say(text);
  log.line('app', `Tells you: ${text}`);
  clearTimeout(told);
  told = setTimeout(() => {
    if ($('read').textContent === text) source ? report() : say('');
  }, 4000);
}

function setStart() {
  // at the marked spot, else where the view has been moved to, else at the cursor
  const p = (source && picked) || look || cur,
    place = { row: p.row, chain: p.chain };
  if (!song || place.chain >= song.rowLength(place.row)) return;
  startAt = isStart(place) ? null : place;
  if (identity) {
    fresh.start = startAt && [startAt.row, startAt.chain];
    flushAt ||= setTimeout(flush, 700);
  }
  note = startAt ? `Start point: ${placeName(startAt)}. Ctrl+Space plays from it.` : 'Start point removed.';
  render();
  if (source) report();
}

async function tapStart(all) {
  if (all) await send(0x10);
  startKey(all);
  await send(all ? 0x18 : 0x08);
  await new Promise(r => setTimeout(r, 40));
  if (all) await send(0x10);
  await send(0);
}

// The start of a song row can be cued over MIDI, at once and from any screen. The M8 plays for as long as the
// note is held.
let cued = null; // { ch, row } of the note being held

const cue = ({ ch, row }, on) =>
  fetch(`/api/cue?ch=${ch}&row=${row}&on=${on ? 1 : 0}`, { method: 'POST' }).then(
    async r => (r.ok ? '' : (await r.text()) || 'MIDI failed'),
    () => 'Lost the local server'
  );

function stopCue() {
  const c = cued;
  cued = null;
  playback.stop();
  expect = null;
  pressed = quiet = performance.now();
  return cue(c, false);
}

async function startCue(c, place) {
  // so that the same row starts afresh
  if (cued) {
    await stopCue();
    await new Promise(r => setTimeout(r, 60));
  }
  const wrong = await cue(c, true);
  if (wrong) return wrong;
  cued = c;
  expect = null;
  pressed = quiet = performance.now();
  playback.start(place.row, 0, null, ((bpm * 24) / 60000) * 45);
  return '';
}

function playFromStart() {
  // while playing, it goes back to the start point
  if (remote.busy || mask) return;
  if (!startAt) {
    note =
      `No start point yet: ` +
      (binds.start ? `press ${labelOf(binds.start)} where it should be` : 'give it a key under Keys') +
      `.`;
    return report();
  }
  const place = startAt,
    c = { ch: song.cueChannel, row: place.row };
  queue = queue
    .then(async () => {
      note = '';
      if (!place.chain && c.ch && c.row < 128) {
        const wrong = await startCue(c, place);
        if (!wrong) return report();
        note = wrong + ', so the M8 was moved there and back.';
      }
      if (!remote.view()) {
        note =
          'Ctrl+Space works from the Song, Chain and Phrase screens' +
          (place.chain ? ' for a point inside a chain.' : '.');
        return report();
      }
      // Notes may be sounding without a known position: ringing on, or the M8 is playing somewhere out of
      // sight.
      const sure = playback.tracks?.some(h => h.on) || screen.marks(performance.now()).length > 0,
        unsure = !sure && !!playback.tracks;
      if (cued) await stopCue();
      else if (sure) await tapStart(false);
      why = 'the start point is inside a chain, or MIDI did not work';
      job(`Starting from ${placeName(place)}…`, () =>
        remote.visit(place, async () => {
          await tapStart(true);
          if (!unsure) return;
          await new Promise(r => setTimeout(r, 300));
          // that press stopped it
          if (!screen.marks(performance.now()).length && !expect?.began) {
            playback.stop();
            await tapStart(true);
          }
        })
      );
    })
    .catch(() => {});
}

// ---- the M8 inside the grid ----
// inline: its phrase sits in the active cell. full: any other screen opens large over that spot. hold: the
// app is moving it.
let mode = 'none',
  offSince = 0;

function setMode(m) {
  if (m !== mode) {
    if (!log.job)
      log.line(
        'app',
        {
          inline: 'View: the phrase is live in the grid',
          full:
            `View: opens the M8's screen large, for ` +
            (remote.kind ?? (screen.title() || 'an unknown screen')),
          hold: 'View: keeps the grid as it is, while the M8 is in between screens',
          none: 'View: grid only'
        }[m]
      );
    mode = m;
    redrawHeads();
    arrange();
    if (m === 'full') report();
  }
}

function pickMode(now, complete = false) {
  // complete: the M8 has just finished drawing
  const kind = remote.kind;
  if (kind === 'phrase' || remote.busy) offSince = 0;
  else offSince ||= now;
  // Half-drawn screens pass quickly; a popup or another screen stays. If the data never pauses, that shows
  // after a while too.
  if ((kind === 'phrase' || screen.title() === 'THEME SETTINGS') && now - themeAt > 300) {
    // seen twice in a row, so never a half-drawn screen
    themeAt = now;
    const seen = screen.theme(),
      key = JSON.stringify(seen);
    if (key === themeSeen) useTheme(seen);
    themeSeen = key;
  }
  setMode(
    remote.busy
      ? 'hold'
      : kind === 'phrase'
        ? 'inline'
        : (complete || now - offSince > 120) && screen.filled()
          ? 'full'
          : mode === 'none'
            ? 'hold'
            : mode
  );
}

function activeCell() {
  // the cell showing the M8's place, in whichever of the three rows it is
  if (!song) return null;
  const at = spot(),
    i = still ? MID : places().findIndex(p => p?.row === at.row && p.chain === at.chain);
  return i < 0 ? null : grid.querySelector(`[data-i="${i}"][data-t="${at.track}"]`);
}

// A single click only marks a spot; the M8's own cursor stays where it is until Enter or a double-click.
// trip: fast travel with Ctrl and the arrows. bound: where the M8 is being moved to
let picked = null,
  trip = null,
  bound = null;

function drawPick(stage) {
  const i =
      picked && source && song
        ? places().findIndex(p => p?.row === picked.row && p.chain === picked.chain)
        : -1,
    e = $('pick');
  const c =
    i < 0 ? null : grid.querySelector(`[data-i="${i}"][data-t="${picked.track}"]`)?.getBoundingClientRect();
  e.style.display = c && mode !== 'full' ? 'block' : 'none';
  if (!c) return;
  const lh = parseFloat(grid.style.fontSize) * 1.22,
    cw = c.width / widthOf(),
    f = Math.min(picked.field, colsOf() - 1);
  Object.assign(e.style, {
    left: c.left - stage.left + [0, 4, 7, 10, 16, 22][f] * cw + 'px',
    top: c.top - stage.top + 3 + (picked.step + 1) * lh + 'px',
    width: [3, 2, 2, 5, 5, 5][f] * cw + 'px',
    height: lh + 'px'
  });
}

function arrange() {
  const box = $('inline'),
    big = $('m8'),
    stage = $('stage').getBoundingClientRect(),
    c = activeCell()?.getBoundingClientRect();
  const show = mode === 'inline' && c && !CORNER();
  box.style.display = $('cursor').style.display = show ? 'block' : 'none';
  if (show) {
    const font = parseFloat(grid.style.fontSize),
      // the height of a line as the browser has rounded it: a cell is 17 of them, and 8 pixels
      line = (c.height - 8) / 17,
      lh = Math.abs(line - font * 1.22) < 0.1 ? line : font * 1.22,
      full = widthOf(),
      cw = c.width / full,
      cols = Math.max(full, reach()),
      pad = cw / 2;
    box.style.fontSize = font + 'px';
    // phrase data starts at column 3, row 6
    const at = screen.setInline($('mini'), cw, lh, font, $('cursor'), c.left - 3 * cw, c.top + 3 - 5.2 * lh),
      left = c.left - pad,
      top = c.top + 3 + lh;
    box.style.left = left - stage.left + 'px';
    box.style.top = top - stage.top + 'px';
    box.style.width = cols * cw + 2 * pad + 'px';
    box.style.height = 16 * lh + 'px';
    $('mini').style.left = at.left - left + 'px';
    $('mini').style.top = at.top - top + 'px';
    // the same place, not cut off
    $('cursor').style.left = at.left - stage.left + 'px';
    $('cursor').style.top = at.top - stage.top + 'px';
  }
  drawPick(stage);
  if (CORNER()) {
    big.style.cssText = '';
    return;
  }
  big.style.display = mode === 'full' ? 'block' : 'none';
  if (mode === 'full') {
    const w = Math.min(720, stage.width * 0.7, ((stage.height - 16) * screen.w) / screen.h),
      h = (w * screen.h) / screen.w,
      clamp = (v, max) => Math.max(8, Math.min(max - 8, v));
    const x = c ? c.left + c.width / 2 - stage.left : stage.width / 2,
      y = c ? c.top + c.height / 2 - stage.top : stage.height / 2;
    Object.assign(big.style, {
      width: w + 'px',
      height: h + 'px',
      left: clamp(x - w / 2, stage.width - w) + 'px',
      top: clamp(y - h / 2, stage.height - h) + 'px'
    });
  }
}

grid.addEventListener('scroll', () => {
  placeMap();
  arrange();
});

function toggleCorner() {
  const on = document.body.classList.toggle('corner');
  $('corner').setAttribute('aria-pressed', on);
  (on ? $('dock') : $('stage')).append($('m8'));
  fit();
}

$('corner').onclick = () => {
  toggleCorner();
  keepLayout();
};
if (layouts.fx?.corner) toggleCorner();

let rolled = 0;

grid.addEventListener(
  'wheel',
  e => {
    if (!song || e.shiftKey || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    rolled += e.deltaMode ? e.deltaY * 33 : e.deltaY;
    if (Math.abs(rolled) < 60) return;
    const to = move(middle(), Math.sign(rolled));
    rolled = 0;
    if (!to) return;
    setFollow(false);
    if (source) look = to;
    else Object.assign(cur, to);
    render();
  },
  { passive: false }
);

grid.addEventListener('mousedown', e => {
  const c = e.target.closest('[data-t]');
  if (!c) return;
  const place = places()[c.dataset.i];
  if (!place) return;
  const r = c.getBoundingClientRect(),
    cols = widthOf(),
    col = ((e.clientX - r.left) / r.width) * cols;
  const spot = {
    ...place,
    track: +c.dataset.t,
    step: Math.max(0, Math.min(15, Math.floor((e.clientY - r.top - 3) / ((r.height - 8) / 17)) - 1)),
    field: Math.max(
      0,
      [4, 7, 10, 16, 22, 99].findIndex(x => col < x)
    ),
    part: col >= 10 && (col - 10) % 6 >= 3 ? 1 : 0
  };
  e.preventDefault();
  if (source) {
    // the cursor belongs to the M8
    picked = spot;
    arrange();
    if (e.detail === 2) goPicked();
    return;
  }
  Object.assign(cur, spot);
  render();
  grid.focus();
});

// ---- playheads ----
let titleNow = '',
  titleAt = 0,
  quiet = 0,
  lastFrame = 0,
  bpm = 120,
  pressed = 0,
  drawn = '';

// not emptied: that means there are none to take away
const redrawHeads = () => {
  drawn &&= 'again';
};
function setFollow(on) {
  follow = on;
  $('follow').setAttribute('aria-pressed', on);
}

const toggleFollow = () => {
  if (!source) return;
  look = null;
  setFollow(!follow);
  render();
};

$('follow').onclick = toggleFollow;
// the last Start press, until the M8's screen has shown whether it started or stopped
let ghost = 0,
  astray = 0,
  expect = null;

// The M8 ignores Start while Option is held, so this is not called then.
function startKey(all) {
  // Start was pressed: work out what the M8 will play, or that it will stop
  pressed = quiet = performance.now();
  expect = null;
  // Instrument, table and similar screens play from the phrase they were opened from.
  const at = remote.at,
    v = remote.view() ?? (at.sure && screen.title() ? { kind: 'phrase' } : null);
  // Notes can ring on without the song playing; only a known position or the M8's own markers count.
  const playing = playback.tracks?.some(h => h.on) || screen.marks(pressed).length > 0;
  playback.stop();
  if (!v) return;
  const only =
    all || v.kind === 'song' ? null : { track: at.track, loop: v.kind === 'chain' ? 'chain' : 'phrase' };
  // 45 ms until it shows
  const args = [
    at.row,
    v.kind === 'song' || (only?.loop === 'chain' && at.chain >= song.chainLength(v.id)) ? 0 : at.chain,
    only,
    ((bpm * 24) / 60000) * 45
  ];
  // Shift+Start always plays the song from here, also when it was playing already (tried out on 6.5.2).
  const sure = all && v.kind !== 'song';
  if (!playing || sure) playback.start(...args);
  // the others show no markers
  if (/^(SONG|CHAIN|PHRASE)/.test(screen.title()))
    expect = { args, title: screen.title(), fresh: !playing, began: sure };
}

// A track that plays out of sight while others play in view: an arrow with the place. When its chain has run
// out of phrases there, it stands in that gap, which also says that something is missing. Otherwise it is at
// the edge of its lane.
function showFar(on, shownPlaces) {
  const stage = $('stage').getBoundingClientRect(),
    lh = parseFloat(grid.style.fontSize) * 1.22,
    order = p => p.row * 256 + p.chain,
    first = shownPlaces.find(Boolean);
  if (!first) return;
  const where = h => {
      // -1: above, 1: below, 0: in view
      const i = shownPlaces.findIndex(p => p?.row === h.row && p.chain === h.chain);
      if (i < 0) return order(h) < order(first) ? -1 : 1;
      const y =
        grid.querySelector(`[data-i="${i}"][data-t="${h.track}"]`).getBoundingClientRect().top +
        3 +
        (h.step + 1) * lh;
      return y + lh / 2 < stage.top ? -1 : y + lh / 2 > stage.bottom ? 1 : 0;
    },
    all = on.map(h => [h, where(h)]);
  const playing = [
    ...new Set(
      all
        .filter(([, w]) => !w)
        .map(([h]) => shownPlaces.findIndex(p => p?.row === h.row && p.chain === h.chain))
    )
  ];
  if (playing.length)
    for (const [h, w] of all)
      if (w) {
        const gap = playing.find(i => {
            const p = phraseAt(shownPlaces[i], h.track);
            return p.phrase === EMPTY && !p.unread;
          }),
          e = document.createElement('div');
        e.className = 'ph far';
        if (gap !== undefined) {
          e.textContent = `${order(h) < order(shownPlaces[gap]) ? '↑' : '↓'} ${placeName(h)}`;
          e.style.top = 'calc(3px + 1.22em)';
          grid.querySelector(`[data-i="${gap}"][data-t="${h.track}"]`).append(e);
          continue;
        }
        const lane = grid.querySelector(`[data-i="${MID}"][data-t="${h.track}"]`).getBoundingClientRect();
        e.textContent = `${w < 0 ? '↑' : '↓'} ${placeName(h)}`;
        Object.assign(e.style, {
          fontSize: grid.style.fontSize,
          left: lane.left - stage.left + 'px',
          [w < 0 ? 'top' : 'bottom']: '2px'
        });
        $('stage').append(e);
      }
}

function frame() {
  // on a timer, so timing does not depend on how often the page is drawn
  const now = performance.now();
  const ms = now - lastFrame;
  lastFrame = now;
  if (!source || !song) {
    if (drawn) {
      drawn = '';
      document.querySelectorAll('.ph').forEach(e => e.remove());
      $('play').textContent = '';
    }
    return;
  }
  pickMode(now);
  bpm = screen.tempo() ?? bpm;
  const shownMutes = screen.mutes();
  if (shownMutes && shownMutes.join() !== mutes.join()) {
    mutes = shownMutes;
    render();
  }
  const marks = screen.marks(now),
    title = screen.title();
  if (title !== titleNow) {
    titleNow = title;
    titleAt = now;
  }
  // A phrase can be so short that its marker is gone again before the check below, so remember it.
  if (expect?.fresh && marks.some(m => m.first > pressed)) expect.began = true;
  if (expect && now - pressed > 350) {
    if (title === expect.title && !remote.busy) {
      if (!marks.length && !expect.began) playback.stop();
      else if (!playback.tracks?.some(h => h.on)) {
        playback.start(...expect.args);
        playback.advance(now - pressed - ms, bpm);
      }
    }
    expect = null;
  }
  if (now - pressed > 500) {
    // a note on the M8's own track alone may just be the preview of an edit
    if (!playback.tracks && (marks.length || screen.sounding(remote.at.track))) playback.join();
    // Stopped, or the song ended by itself: no sign of it where it should show, for a while.
    const shows =
      title.startsWith('SONG') &&
      now - titleAt > 600 &&
      playback.tracks?.some(h => h.on && screen.shows(h.row));
    const signs = marks.length || screen.sounding() || (playback.tracks?.some(h => h.on) && !shows);
    if (signs || !quiet) quiet = now;
    if (playback.tracks && now - quiet > 500) playback.stop();
  }
  playback.advance(ms, bpm);
  if (!!playback.tracks !== playingLine) {
    playingLine = !!playback.tracks;
    log.line('app', playingLine ? 'Playheads: the song plays' : 'Playheads: stopped');
  }
  // The phrase on screen should be playing by now, yet the M8 shows no marker: it is not.
  const here = remote.at,
    mine = playback.tracks?.[here.track];
  if (
    mine?.on &&
    here.sure &&
    !remote.busy &&
    title.startsWith('PHRASE') &&
    screen.phrase() &&
    now - titleAt > 400 &&
    now - pressed > 500 &&
    !marks.length &&
    mine.row === here.row &&
    mine.chain === here.chain
  ) {
    if (!ghost) ghost = now;
    else if (now - ghost > 400) {
      playback.stop();
      ghost = 0;
    }
  } else ghost = 0;
  // The M8 plays the phrase on screen, but this track's playhead is off somewhere else: put it back.
  const strayed =
    marks.length &&
    playback.tracks?.some(h => h.on) &&
    here.sure &&
    !remote.busy &&
    title.startsWith('PHRASE') &&
    now - titleAt > 400 &&
    now - pressed > 500 &&
    screen.phrase()?.id === remote.phraseId(here) &&
    !(playback.tracks[here.track].on && playback.phrase(playback.tracks[here.track]) === screen.phrase().id);
  astray = strayed ? astray || now : 0;
  if (playback.tracks && now - pressed > 500 && !remote.busy)
    for (const m of marks) {
      // not merely visible because the screen changed
      const moved = now - m.first < 60 && m.first - titleAt > 300;
      if (title.startsWith('SONG')) {
        const row = parseInt(screen.text(1, m.row + 6, 2), 16),
          t = m.col / 3 - 1;
        if (t >= 0 && t < 8 && !isNaN(row) && !playback.only) playback.check(t, { row }, moved, now);
      } else if (
        remote.at.sure &&
        title.startsWith('CHAIN') &&
        playback.tracks[remote.at.track].row === remote.at.row
      )
        playback.check(remote.at.track, { chain: m.row }, moved, now);
      else if (remote.at.sure && title.startsWith('PHRASE') && !playback.tracks.some(h => h.on)) {
        if (moved && screen.phrase()?.id === remote.phraseId(remote.at))
          playback.seat(
            remote.at.track,
            remote.at.row,
            remote.at.chain,
            m.row,
            !screen.sounding(remote.at.track)
          );
      } else if (astray && moved && title.startsWith('PHRASE') && now - astray > 250) {
        playback.seat(here.track, here.row, here.chain, m.row, !screen.sounding(here.track));
        astray = 0;
      } else if (remote.at.sure && title.startsWith('PHRASE')) {
        const h = playback.tracks[remote.at.track];
        if (h.on && playback.phrase(h) === screen.phrase()?.id)
          playback.check(h.track, { step: m.row }, moved, now);
      }
    }
  const on = playback.tracks?.filter(h => h.on) ?? [],
    key =
      (playback.tracks ? 'on;' : '') +
      on.map(h => [h.track, h.row, h.chain, h.step]).join(';') +
      `@${cur.row},${cur.chain},${cur.track}`;
  if (follow && on.length) {
    const p = middle();
    if (shown !== p.row + ',' + p.chain) render();
  }
  markMap();
  if (key === drawn && (!on.length || document.querySelector('.ph'))) return;
  drawn = key;
  document.querySelectorAll('.ph').forEach(e => e.remove());
  const shownPlaces = places();
  showFar(on, shownPlaces);
  for (const h of on)
    shownPlaces.forEach((p, i) => {
      const real = p?.row === h.row && p.chain === h.chain;
      // The phrase being edited is playing in another place of the song: a faint line, as the M8 marks it
      // too.
      const at = spot(),
        edited = p?.row === at.row && p.chain === at.chain && h.track === at.track;
      if (!real && !(edited && phraseAt(p, h.track).phrase === playback.phrase(h))) return;
      const e = document.createElement('div');
      e.className = real ? 'ph' : 'ph echo';
      e.style.top = `calc(3px + ${(h.step + 1) * 1.22}em)`;
      const c = grid.querySelector(`[data-i="${i}"][data-t="${h.track}"]`);
      if (mode === 'inline' && !CORNER() && c && c === activeCell()) {
        // the live phrase covers its cell, so draw it on top of that
        const lh = parseFloat(grid.style.fontSize) * 1.22;
        Object.assign(e.style, { top: h.step * lh + 'px', height: lh + 'px', left: 0, right: 0 });
        $('inline').append(e);
      } else c?.append(e);
    });
  // song row and chain step per track; they only differ when tracks have drifted apart
  const spots = playback.tracks?.map(h => (h.on ? placeName(h) : '--')) ?? [];
  $('play').textContent = !spots.length
    ? ''
    : playback.tracks && playback.only && on.length
      ? `Playing one ${playback.only.loop} on track ${on[0].track + 1}, looping`
      : !on.length
        ? 'Playing, position not known yet'
        : new Set(on.map(placeName)).size === 1
          ? `Playing ${placeName(on[0])}`
          : 'Playing ' + spots.map((s, i) => `${i + 1}:${s}`).join(' ');
}

let clockAt = 0,
  clockTimer = 0;

function tick() {
  // slower without an M8, as nothing moves then
  const ms = source ? 16 : 250;
  if (ms !== clockAt) {
    clearInterval(clockTimer);
    clockTimer = setInterval(tick, (clockAt = ms));
  }
  frame();
}

clockTimer = setInterval(tick, (clockAt = 16));

// Step and StepUp are no keys: the app presses them after a typed note, and to move several rows
const KEYS = {
  ArrowLeft: 0x80,
  ArrowUp: 0x40,
  ArrowDown: 0x20,
  ShiftLeft: 0x10,
  ShiftRight: 0x10,
  Space: 0x08,
  ArrowRight: 0x04,
  KeyZ: 0x02,
  KeyX: 0x01,
  Delete: 0x03,
  Step: 0x20,
  StepUp: 0x40
};

const held = new Set();

let waiting = [],
  startLater = 0,
  mask = 0,
  queue = Promise.resolve(),
  downAt = 0,
  held200 = false;

const OPT_ARROWS = [0x40, 0x20, 0x80, 0x04].map(b => b | 0x02);

function press() {
  let m = [...held].reduce((a, k) => a | KEYS[k], 0);
  if (!(m & 0x04)) spent = false;
  if (spent) m &= ~0x04;
  if (jumping) {
    const arrow = m === 0x04 || m === 0x80;
    if (arrow && m !== lately) later.push(m);
    lately = m;
    if (arrow) return;
  }
  if (m === mask) return;
  lastPress = performance.now();
  if (cued && m & 0x08 && !(mask & 0x08) && !(m & 0x02)) {
    // Start stops a cued song too, by letting its note go
    const running = !!playback.tracks,
      off = stopCue();
    if (running) {
      held.delete('Space');
      return press();
    }
    queue = queue.then(() => off);
  }
  if (remote.busy) {
    if (OPT_ARROWS.includes(m)) waiting.push(m & ~0x02);
    // Start still counts, as soon as the app is done moving
    if (m & 0x08 && !(m & 0x02)) startLater = m & 0x18;
    return;
  }
  if (
    OPT_ARROWS.includes(m) &&
    screen.phrase() &&
    (remote.atEdge(m & ~0x02) || (m === 0x22 && remote.partial()))
  ) {
    note = '';
    waiting = [];
    why = remote.partial()
      ? 'the app has only seen the first phrase of this chain'
      : 'Option and an arrow went past the end of the chain';
    return void job(remote.partial() ? 'Looking at the chain…' : 'Moving to the next song row…', () =>
      remote.walk(m & ~0x02, () => waiting.shift())
    );
  }
  // rowOf: with the same phrase twice in a row, a late screen looks like the end of the chain
  const last = m === 0x20 ? 15 : 0;
  if ((m === 0x20 || m === 0x40) && !mask && !look && rowOf() === last && remote.leaves(m))
    return void crossRow(m);
  const aside = (m === 0x04 || m === 0x80) && !mask,
    col = aside ? column() : null;
  if (aside && !look && remote.leavesSide(m, lastCol(), col)) return void toSide(m);
  // back to where the M8 is
  if (!(still && !(m & 0x10)) && (look || (follow && m & 0xe5))) {
    look = null;
    if (m & 0xe5) setFollow(false);
    render();
  }
  if (aside && col !== null) {
    if (m === 0x04 && col >= lastCol() && lastCol() < 8) {
      // no track to go to, or the app has to look first where this is
      spent = true;
      if (!remote.at.sure) {
        clearTimeout(settle);
        settle = setTimeout(readScreen, 150);
      }
      return;
    }
    colNow = Math.max(0, Math.min(8, col + (m === 0x04 ? 1 : -1)));
    colAt = lastPress;
  }
  if (m === 0x04 && aside && lastCol() < 8) {
    clearTimeout(runSoon);
    runSoon = setTimeout(runRight, 100);
  }
  if (m & 0x08 && !(mask & 0x08) && !(m & 0x02)) startKey(!!(m & 0x10));
  if (OPT_ARROWS.includes(m) && screen.phrase()) {
    const old = remote.phraseId(remote.at);
    remote.predict(m & ~0x02);
    downAt = performance.now();
    held200 = !!(m & 0x60);
    // Moving to a step that uses the same phrase changes nothing on the M8's screen, so update the grid here.
    if (m & 0x60 && remote.at.sure && remote.phraseId(remote.at) === old) {
      clearTimeout(settle);
      settle = setTimeout(readScreen, 60);
    }
  } else if ((m === 0x40 || m === 0x20) && !mask && remote.kind === 'phrase') {
    const old = remote.phraseId(remote.at),
      chain = remote.at.chain,
      row = rowOf();
    if (remote.at.step != null && row !== null) remote.at.step = row;
    remote.predictStep(m);
    rowNow = remote.at.step ?? (row + (m === 0x20 ? 1 : 15)) % 16;
    rowAt = lastPress;
    if (remote.at.chain !== chain && remote.phraseId(remote.at) === old) {
      clearTimeout(settle);
      settle = setTimeout(readScreen, 60);
    }
  } else if ([0x42, 0x22].includes(m) && remote.kind === 'chain') {
    remote.predictRow(m & ~0x02);
    downAt = performance.now();
  }
  // held long enough to auto-repeat
  else if (downAt) {
    if (performance.now() - downAt > 200 && (remote.kind !== 'phrase' || (held200 && remote.repeats()))) {
      remote.lost();
      lostWhy = 'Option and an arrow were held, and the app cannot count how far the M8 went';
      clearTimeout(settle);
      settle = setTimeout(readScreen, 100);
    }
    downAt = 0;
  }
  if (!m && (!remote.at.sure || !identity) && ['phrase', 'chain'].includes(remote.kind)) {
    clearTimeout(settle);
    settle = setTimeout(readScreen, 150);
  }
  remote.heading(m);
  // in order
  mask = m;
  queue = queue.then(() => send(m)).catch(() => {});
}

const lastCol = () => (showFx ? 8 : 2 + 2 * opens); // of the M8's nine

// The column the cursor is on, also right after a press, which the screen shows a moment later. Null when it is
// not in a phrase, or something is selected.
let colNow = 0,
  colAt = -1000;

function column() {
  const v = screen.phrase();
  if (!v || v.col === null || screen.selecting(v.step ?? 0)) return null;
  return performance.now() - colAt < 120 ? colNow : v.col;
}

// The row in the same way: with quick moves the screen is a few rows behind.
let rowNow = 0,
  rowAt = -1000;

function rowOf() {
  const v = screen.phrase();
  return !v || v.step === null ? null : performance.now() - rowAt < 150 ? rowNow : v.step;
}

// Right is held while the effects are hidden. The M8 would repeat it after 150 ms and run on into them, so the
// app lets go of it just before, and does the repeating itself, as fast as the M8, up to the last column.
// spent: the key is down, but for the M8 it is up.
let spent = false,
  runSoon = 0;

async function runRight() {
  if (mask !== 0x04 || remote.busy || column() === null) return;
  spent = true;
  press();
  let last = lastPress;
  const on = () => spent && !mask && !remote.busy && lastPress === last && column() !== null;
  await nap(50);
  while (on() && column() < lastCol()) {
    tapSide(0x04, column());
    last = lastPress;
    await nap(46);
  }
}

function tapSide(b, from) {
  colNow = Math.max(0, Math.min(8, from + (b === 0x04 ? 1 : -1)));
  colAt = lastPress = performance.now();
  queue = queue
    .then(() => send(b))
    .then(() => send(0))
    .catch(() => {});
}

// To the next or previous track. Left and Right tapped during the move are not lost: they follow after it, and
// can lead on to another track.
let jumping = false,
  lately = 0, // the button that was down last
  later = []; // those taps

async function toSide(b) {
  jumping = true;
  lately = b;
  later = [];
  for (let to = b; to;) {
    await crossRow(to);
    to = 0;
    while (later.length && source && !remote.busy && remote.at.sure) {
      const next = later[0],
        col = column();
      // still down: press() takes that one
      if (col === null || (later.length === 1 && held.has(next === 0x04 ? 'ArrowRight' : 'ArrowLeft'))) break;
      later.shift();
      if (remote.leavesSide(next, lastCol(), col)) {
        lastPress = performance.now();
        to = next;
        break;
      }
      if (next === 0x04 && col >= lastCol()) continue;
      tapSide(next, col);
      await queue;
    }
  }
  jumping = false;
  press();
}

// A new press of Up/Down on the last or first step of a chain carries on in the next song row. Holding the
// arrow only runs to the end of the chain, as on the M8. Arrows wait during the move; the one that started it
// goes on if it is still down.
function crossRow(b) {
  const from = lastPress;
  note = '';
  waiting = [];
  setFollow(false);
  const down = () => [...held].some(k => KEYS[k] === b);
  const side = b === 0x04 || b === 0x80;
  colAt = -1000;
  why = side ? 'the cursor went past the last column' : 'the cursor went past the end of the chain';
  return job(
    `Moving to the ` + (b === 0x20 || b === 0x04 ? 'next' : 'previous') + ` ${side ? 'track' : 'song row'}…`,
    async () => {
      await (side ? remote.sideAcross(b, lastCol()) : remote.stepAcross(b));
      // a tap is one step
      while (down() && performance.now() - from < 250) await new Promise(r => setTimeout(r, 10));
    },
    b
  );
}

// With a step of 2 or more, Up and Down in a phrase move that many rows. The app taps them one by one, so
// they carry on into the next phrase and song row, and it does the repeating while the arrow is down.
let stride = null, // the arrow that is down
  striding = 0; // moves on their way

const byRows = e => {
  if (stepBy < 2 || !/^Arrow(Up|Down)$/.test(e.code) || e.shiftKey || held.size) return false;
  if (striding) return true;
  const v = screen.phrase();
  return !!v && v.step !== null && !mask && !remote.busy && !screen.selecting(v.step);
};

// on its way to the next song row, for example
const arrived = async () => {
  while (source && remote.busy) await nap(10);
};

// One row up or down. False when something is in the way.
async function moveRow(b) {
  await arrived();
  // past the end of the phrase only once the M8 is there
  const end = b === 0x20 ? 15 : 0;
  if (rowOf() === end) {
    await queue;
    rowNow = end;
    rowAt = performance.now();
    for (let k = 0; k < 20 && screen.phrase()?.step !== end; k++) await nap(10);
  }
  // with Shift, Option or Edit down it would do something else
  if (!source || locked || [...held].some(k => KEYS[k] & 0x13)) return false;
  const key = b === 0x20 ? 'Step' : 'StepUp';
  held.add(key);
  press();
  held.delete(key);
  press();
  return true;
}

async function moveRows(b, again) {
  await arrived();
  const down = b === 0x20,
    room = Math.abs((down ? 15 : 0) - rowOf());
  let n = stepBy;
  // Where the song ends, Down stays where it is and Up goes to the first row. Holding the arrow stops at the
  // end of the chain in the same way.
  if (remote.at.sure && n > room && remote.atEdge(b) && (again || remote.nextRow(down ? 1 : -1) < 0))
    n = down ? 0 : room;
  if (!n) return false;
  for (let i = 0; i < n; i++) if (held.size || !(await moveRow(b))) return false;
  await queue;
  if (rowAt > 0) rowAt = performance.now();
  await arrived();
  return true;
}

function strideRows(code) {
  const b = KEYS[code],
    from = performance.now();
  const mine = (stride = { code }); // a new one for each press
  striding++;
  typed = typed
    .then(async () => {
      let on = await moveRows(b, false);
      // as fast as the M8 repeats, or a little slower with a large step
      while (on && stride === mine && performance.now() - from < 150) await nap(5);
      while (on && stride === mine && !held.size) {
        const pause = nap(45);
        on = await moveRows(b, true);
        await pause;
      }
    })
    .catch(() => {})
    .finally(() => striding--);
}

let loneShift = false;

function unique() {
  // a copy of the phrase just for this step of the chain
  const p = source && screen.phrase();
  if (remote.busy || mask) return;
  if (!p) return tell(source ? 'Open a phrase first.' : 'Connect the M8 first: it makes the copy.');
  if (screen.selecting(p.step ?? 0)) return;
  const places = id => placesOf(id).at.length;
  if (!p.sign) {
    const n = places(p.id);
    return tell(
      `Phrase ${hex(p.id)} is already used only once` +
        (n > 1 ? `, but its chain plays in ${n} places` : '') +
        `.`
    );
  }
  setFollow(false);
  look = picked = null;
  note = '';
  job('Making a copy of the phrase…', async () => {
    const d = await remote.makeUnique(),
      n = places(d.id);
    note =
      `Was ${hex(d.old)}, now its own copy.` +
      (n > 1 ? ` Chain ${hex(d.chain)} plays in ${n} places, so an edit still changes those.` : '') +
      (d.same ? '' : ' The copy looks different from the original: check it.');
  });
}

// Mute and solo only stay on when the buttons are let go in this order, Option first. All of it goes out
// before the next key.
const MUTE = [0x02, 0x12, 0x10, 0],
  SOLO = [0x02, 0x0a, 0x08, 0],
  CLEAR = [0x02, 0x0a, 0x1a, 0x12, 0x02, 0];

function sequence(masks) {
  if (!source) return tell('Connect the M8 first.');
  if (remote.busy || mask) return;
  queue = queue
    .then(async () => {
      for (const m of masks) await send(m);
    })
    .catch(() => {});
}

// ---- typed notes: at first the row from Q is a piano, with the numbers above it for the black keys. Keys go
// by their place, so it is the
// same on every layout. The Keys pop-over can change them: binds.n0 is the lowest C, n16 the highest E. The
// M8 puts the note at its cursor when that is in the note column, stopped or playing. Elsewhere it only
// sounds ----
const PIANO = [
    'KeyQ',
    'Digit2',
    'KeyW',
    'Digit3',
    'KeyE',
    'KeyR',
    'Digit5',
    'KeyT',
    'Digit6',
    'KeyY',
    'Digit7',
    'KeyU',
    'KeyI',
    'Digit9',
    'KeyO',
    'Digit0',
    'KeyP'
  ],
  NOTE_IDS = PIANO.map((_, i) => 'n' + i),
  noteOf = code => NOTE_IDS.findIndex(a => binds[a]?.code === code);

const nap = ms => new Promise(r => setTimeout(r, ms)),
  store = (name, v) => {
    try {
      localStorage.setItem(name, v);
    } catch {
      /* until the app closes */
    }
  };

const stored = (name, usual, most) => {
  try {
    const v = +(localStorage.getItem(name) ?? usual);
    return Number.isInteger(v) && v >= 0 && v <= most ? v : usual;
  } catch {
    return usual;
  }
};

let octave = stored('octave', 4, 10) || 4,
  stepBy = stored('step', 0, 12),
  lastStep = stored('laststep', 4, 12) || 4,
  velocity = 0x64,
  typed = Promise.resolve();
opens = stored('opens', 0, 3);

const sounding = []; // the note keys that are down
const tone = (n, v) =>
  fetch(`/api/note?n=${n}&v=${v}`, { method: 'POST' }).then(r => {
    if (!r.ok) throw new Error('M8 is not connected');
  });
$('octave').replaceChildren(
  ...Array.from({ length: 10 }, (_, i) => new Option(`OCT${(i + 1).toString(16).toUpperCase()}`, i + 1))
);
$('stepby').replaceChildren(
  new Option('Step off', 0),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 12].map(n => new Option(`Step ${n}`, n))
);

function setOctave(to) {
  octave = Math.max(1, Math.min(10, to));
  $('octave').value = octave;
  store('octave', octave);
}

function setStep(to) {
  stepBy = to;
  if (to) {
    lastStep = to;
    store('laststep', to);
  }
  $('stepby').value = to;
  store('step', to);
}

$('octave').onchange = e => {
  e.target.blur();
  setOctave(+e.target.value);
};
$('stepby').onchange = e => {
  e.target.blur();
  setStep(+e.target.value);
};
$('octave').value = octave;
$('stepby').value = stepBy;
let unseen = null; // the typed note that the M8 has not shown yet, and where its cursor is by now

async function noteShown() {
  // before the phrase is left, or the grid would miss that note
  const u = unseen;
  for (let k = 0; k < 30 && u && unseen === u; k++) {
    const q = screen.phrase();
    if (q?.id === u.id && q.rows[u.step][0] === u.text) remote.onPhrase(q);
    else await nap(5);
  }
  if (unseen === u) unseen = null;
}

async function typeNote(n) {
  // the app is just moving the M8 to the next track, for example
  while (source && remote.busy && !locked) await nap(10);
  if (!source || locked || question) return;
  const p = screen.phrase(),
    at = remote.at,
    enters = p?.field === 0;
  lastPress = performance.now();
  // back to where the M8 is
  if (look || follow) {
    look = null;
    setFollow(false);
    render();
  }
  if (p) {
    // a note that was there keeps its velocity, and a new one gets the last one's
    const old = at.sure ? live.get(remote.phraseId(at))?.[at.step] : p.rows[p.step],
      v = parseInt(old?.[1], 16);
    if (v >= 0 && v < 128) velocity = v;
    if (enters) {
      lastEdit = lastPress;
      changing();
    }
  }
  const step = at.sure ? at.step : p?.step,
    note =
      enters && step !== null
        ? { id: at.sure ? remote.phraseId(at) : p.id, step, pos: step, text: noteName(n) }
        : null;
  await (queue = queue
    .then(() => {
      unseen = note;
      return tone(n, velocity);
    })
    .catch(() => {}));
  for (let i = 0; enters && i < stepBy; i++) {
    if (!(await moveRow(0x20))) break;
    await queue;
  }
}

const forPiano = e =>
  source &&
  !asking &&
  noteOf(e.code) >= 0 &&
  !typing(e) &&
  !e.target.closest?.('#keybox') &&
  !e.ctrlKey &&
  !e.altKey &&
  !e.metaKey;

addEventListener(
  'keydown',
  e => {
    if (!forPiano(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const n = (octave - 1) * 12 + noteOf(e.code);
    if (e.repeat || e.shiftKey || mask & 0x1b || locked || n > 127) return;
    if (!sounding.includes(e.code)) sounding.push(e.code);
    log.line('you', `Note ${noteName(n)}`);
    typed = typed.then(() => typeNote(n)).catch(() => {});
  },
  true
);

function letGo() {
  if (!sounding.length)
    typed = typed.then(() => {
      if (!sounding.length && source) return (queue = queue.then(() => tone(255, 0)).catch(() => {}));
    });
}

addEventListener(
  'keyup',
  e => {
    const i = sounding.indexOf(e.code);
    if (i >= 0) {
      sounding.splice(i, 1);
      letGo();
    }
  },
  true
);

addEventListener('blur', () => {
  if (sounding.length) {
    sounding.length = 0;
    letGo();
  }
});

// ---- mute and solo any track, over MIDI: notes 12 to 19 mute track 1 to 8 for as long as they are held, 20
// to 27 solo. Solos add up,
// and with the last one all mutes go as well. The channel is CC MAP CHAN in the M8's MIDI settings; for ALL
// that is 16 (tried out on 6.5.2). The M8's screen tells what is on ----
let mapChannel = 16,
  muted = [],
  tracks = Promise.resolve(); // muted: the mutes from before a solo

async function trackNote(note, on, done) {
  for (const ch of new Set([mapChannel, 16, 10])) {
    // 10 is what a new M8 has
    const c = { ch, row: note },
      wrong = await cue(c, on);
    if (wrong) throw new Error(wrong);
    for (let i = 0; i < 30; i++) {
      await nap(10);
      if (done(screen.mutes() ?? [])) {
        mapChannel = ch;
        return;
      }
    }
    if (on) await cue(c, false);
  }
  throw new Error('The M8 did not react. Set CC MAP CHAN to ALL in its MIDI settings.');
}

function trackKey(t, solo) {
  tracks = tracks
    .then(async () => {
      const now = source && screen.mutes();
      if (!now) return tell('Mutes and solos work on the M8 screens that list the tracks.');
      const which = s => now.flatMap((m, i) => (m === s ? [i] : [])),
        solos = which('S');
      if (!solo)
        return solos.length
          ? tell(`A solo is on. Shift+F${t + 1} adds track ${t + 1} to it.`)
          : trackNote(12 + t, !now[t], m => !m[t] === !!now[t]);
      if (!solos.includes(t)) {
        if (!solos.length) muted = which('M');
        return trackNote(20 + t, true, m => m[t] === 'S');
      }
      await trackNote(20 + t, false, m => m[t] !== 'S');
      if (solos.length === 1) {
        for (const k of muted) await trackNote(12 + k, true, m => m[k] === 'M');
        muted = [];
      }
    })
    .catch(e => tell(e.message));
}

addEventListener(
  'keydown',
  e => {
    if (!source || asking || !/^F[1-8]$/.test(e.code) || typing(e) || e.ctrlKey || e.altKey || e.metaKey)
      return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || locked) return;
    const t = e.code[1] - 1;
    log.line('you', `${e.shiftKey ? 'Shift+' : ''}${e.code}: ${e.shiftKey ? 'solo' : 'mute'} track ${t + 1}`);
    trackKey(t, e.shiftKey);
  },
  true
);

// ---- macros: longer button presses on one key. They have no key until one is chosen, and only ones tried on
// a real M8 belong here ----
function macro(screens, text, fn) {
  if (!source) return tell('Connect the M8 first.');
  if (remote.busy || locked || mask) return;
  if (!screens.includes(remote.view()?.kind))
    return tell(
      `This macro works on the ` +
        screens.map(s => s[0].toUpperCase() + s.slice(1)).join(' and ') +
        ` screen${screens.length > 1 ? 's' : ''}.`
    );
  setFollow(false);
  look = picked = null;
  note = '';
  job(text, async () => {
    note = await fn();
  });
}

const page = cut =>
  macro(['phrase', 'chain'], cut ? 'Cutting the page…' : 'Copying the page…', async () => {
    const d = await remote.page(cut),
      n = d.kind === 'phrase' ? placesOf(d.id).at.length : 0;
    return (
      `${cut ? 'Cut' : 'Copied'} all of ${d.kind} ${hex(d.id)}. To paste it, press Shift+` +
      `${m8Key('X')} at the top of a ${d.kind}.` +
      (cut && n > 1 ? ` It is now empty in ${n} places.` : '')
    );
  });

const cloneDeep = () =>
  macro(['song'], 'Cloning the chain…', async () => {
    const d = await remote.cloneDeep();
    clonedChain(d.old, d.id, true);
    return `Chain ${hex(d.old)} is now ${hex(d.id)} here, with its own phrases.`;
  });

const MACROS = {
  copyPage: ['Copy the whole page (Phrase, Chain)', null, () => page(false)],
  cutPage: ['Cut the whole page (Phrase, Chain)', null, () => page(true)],
  cloneDeep: ['Clone the chain and its phrases (Song)', null, cloneDeep]
};

// ---- keys of the app's own, which can be changed in the Keys pop-over ----
const ACTIONS = {
  follow: ['Follow playback', 'KeyV', toggleFollow],
  map: ['Map: corner, side or off', 'KeyB', toggleMap],
  fx: ['Show or hide effects', 'KeyF', toggleFx],
  frame: ['Duplicates: tint, frame or off', 'KeyH', nextDuplicate],
  notes: ['A colour for each note', 'KeyC', toggleNotes],
  unique: ['Make this phrase unique', 'KeyJ', unique],
  reread: ['Read the selection or chain again', 'KeyG', reread],
  start: ['Set or remove the start point', 'KeyM', setStart],
  prev: ['Previous marker', 'BracketLeft', () => toMarker(-1)],
  next: ['Next marker', 'BracketRight', () => toMarker(1)],
  lower: ['Note keys: octave down', 'Period', () => setOctave(octave - 1)],
  higher: ['Note keys: octave up', 'Slash', () => setOctave(octave + 1)],
  stepby: ['Step: on or off', 'KeyK', () => setStep(stepBy ? 0 : lastStep)],
  mute: ['Mute this track', 'KeyA', () => sequence(MUTE)],
  solo: ['Solo this track', 'KeyS', () => sequence(SOLO)],
  clear: ['Clear all mutes and solos', 'Digit1', () => sequence(CLEAR)],
  debug: ['Debug console', null, toggleDebug],
  ...MACROS
};

const FIXED = [
  ['F1 to F8', 'mute track 1 to 8, with Shift solo'],
  ['Arrows', 'move'],
  ['Tab', 'next track, with Shift the previous one'],
  ['KeyZ', 'Option'],
  ['KeyX', 'Edit'],
  ['Shift', 'Shift, as on the M8'],
  ['Space', 'Start'],
  ['Delete', 'Option + Edit'],
  ['Ctrl + Space', 'play from the start point'],
  ['Ctrl', 'hold it for a larger map'],
  ['Ctrl + effects', 'after Hide FX: how many effects to keep'],
  ['Ctrl + arrows', 'move over the map, let go of Ctrl to jump there'],
  ['Alt + 0 to 9', 'step for typed notes and for Up and Down, 0 for off'],
  ['Wheel', 'look around, with Shift sideways'],
  ['Click', 'mark a spot, also on the map'],
  ['Enter', 'move the M8 to the marked spot']
];

const EVERY = [...Object.keys(ACTIONS), ...NOTE_IDS],
  nameOf = a => ACTIONS[a]?.[0] ?? noteName((octave - 1) * 12 + +a.slice(1));

const defaults = () =>
  Object.fromEntries(
    [...Object.entries(ACTIONS), ...NOTE_IDS.map((a, i) => [a, [a, PIANO[i]]])].map(([a, [, code]]) => [
      a,
      code && {
        code,
        label:
          { Period: '.', Slash: '/', BracketLeft: '[', BracketRight: ']' }[code] ??
          code.replace(/^(Key|Digit)/, '')
      }
    ])
  );

// what is on that key in the layout in use
let layout = null;
const labelOf = b => layout?.get(b.code)?.toUpperCase() ?? b.label,
  m8Key = letter => labelOf({ code: 'Key' + letter, label: letter });

const readLayout = () =>
  navigator.keyboard?.getLayoutMap?.().then(
    m => {
      layout = m;
      titles();
      if (!asking && $('keybox').matches(':popover-open')) drawKeys();
    },
    () => {}
  );

// inARow: all note keys, one after the other. lost: what had to give up its key for that
let binds = defaults(),
  asking = null,
  keyNote = '',
  inARow = false,
  lost = [];

try {
  const now = localStorage.getItem('keymap'),
    own = JSON.parse(now ?? localStorage.getItem('keys')) ?? {};
  // from before the note keys
  if (!now) {
    for (const [a, was] of Object.entries({
      frame: 'KeyR',
      unique: 'KeyU',
      reread: 'KeyE',
      prev: 'Comma',
      next: 'Period'
    }))
      if (own[a]?.code === was) delete own[a];
    for (const a in own) if (PIANO.includes(own[a]?.code)) delete own[a];
  }
  // newer than the saved keys, and its key is in use
  for (const a of EVERY)
    if (a in own && (own[a] === null || (own[a].code && own[a].label))) binds[a] = own[a];
    else if (Object.values(own).some(b => binds[a] && b?.code === binds[a].code)) binds[a] = null;
} catch {
  /* the usual keys, then */
}

const saveKeys = () => {
  try {
    localStorage.setItem('keymap', JSON.stringify(binds));
  } catch {
    /* until the app closes */
  }
  titles();
};

function titles() {
  for (const [id, a] of [
    ['follow', 'follow'],
    ['showmap', 'map'],
    ['fx', 'fx'],
    ['frame', 'frame'],
    ['notes', 'notes']
  ])
    $(id).title =
      ({
        fx: `${aboutHidden()} ` + (binds.fx ? `Ctrl+${labelOf(binds.fx)} changes that. ` : ''),
        frame:
          'Marks the other places in view with the phrase your cursor is on. An edit there ' +
          'changes them all. ',
        showmap:
          'The song map: in the corner, on the side or off. Hold Ctrl to see more of it. Then ' +
          'the arrows move over it, and letting go of Ctrl moves the M8 there. '
      }[id] ?? '') + (binds[a] ? `Key: ${labelOf(binds[a])}` : '');
  $('octave').title = ['lower', 'higher'].every(a => binds[a])
    ? `Octave of the note keys: ${labelOf(binds.lower)} down, ${labelOf(binds.higher)} up`
    : 'Octave of the note keys';
}

function drawKeys(focus) {
  const row = (...cells) => {
    const tr = document.createElement('tr');
    tr.append(
      ...cells.map(c => {
        const td = document.createElement('td');
        td.append(c);
        return td;
      })
    );
    return tr;
  };
  const table = rows => {
      const t = document.createElement('table');
      t.append(...rows);
      return t;
    },
    button = (text, click) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.onclick = click;
      return b;
    };
  const p = document.createElement('p');
  p.setAttribute('role', 'status');
  p.textContent = inARow
    ? `Press the key for ${nameOf(asking)}. Backspace: no key. Esc: stop here.`
    : asking
      ? 'Press the new key. Backspace: no key. Esc: leave it.'
      : keyNote || 'Click a key to change it.';
  const change = a => () => {
    asking = asking === a ? null : a;
    inARow = false;
    keyNote = '';
    drawKeys(a);
  };
  const list = of =>
      table(
        Object.entries(ACTIONS)
          .filter(([a]) => a in MACROS === of)
          .map(([a, [name]]) => {
            const b = button(
              asking === a ? 'Press a key…' : binds[a] ? labelOf(binds[a]) : 'none',
              change(a)
            );
            b.dataset.a = a;
            b.setAttribute('aria-label', `${name}: ${b.textContent}`);
            if (asking === a) b.className = 'set';
            return row(name, b);
          })
      ),
    macros = list(true),
    about = document.createElement('p'),
    keyOf = k =>
      k === 'Ctrl + effects'
        ? `Ctrl + ${binds.fx ? labelOf(binds.fx) : '–'}`
        : /^Key/.test(k)
          ? m8Key(k[3])
          : k,
    fixed = table(FIXED.map(([k, text]) => row(keyOf(k), text)));
  fixed.className = 'fixed';
  macros.className = 'fixed';
  const piano = document.createElement('div'),
    white = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16];
  piano.className = 'piano';
  NOTE_IDS.forEach((a, i) => {
    const w = white.indexOf(i),
      b = button('', change(a)),
      name = document.createElement('small');
    name.textContent = nameOf(a);
    b.append(name, asking === a ? '?' : binds[a] ? labelOf(binds[a]) : '–');
    b.style.gridArea =
      w >= 0 ? `2 / ${2 * w + 1} / 3 / span 2` : `1 / ${2 * white.indexOf(i - 1) + 2} / 2 / span 2`;
    b.dataset.a = a;
    b.setAttribute('aria-label', `Note ${nameOf(a)}: ${binds[a] ? labelOf(binds[a]) : 'none'}`);
    if (asking === a) b.className = 'set';
    piano.append(b);
  });
  const all = button('Set all note keys in a row', () => {
    asking = 'n0';
    inARow = true;
    lost = [];
    drawKeys('n0');
  });
  about.textContent =
    'Macros press several M8 buttons for you. Give one a key to use it. Tried on firmware 6.5.2.';
  $('keybox').replaceChildren(
    list(false),
    piano,
    all,
    p,
    macros,
    about,
    button('Back to the usual keys', () => {
      binds = defaults();
      asking = null;
      inARow = false;
      keyNote = 'The usual keys are back.';
      saveKeys();
      drawKeys();
    }),
    fixed
  );
  if (focus) $('keybox').querySelector(`[data-a="${focus}"]`).focus();
}

$('keybox').addEventListener('beforetoggle', e => {
  asking = null;
  inARow = false;
  keyNote = '';
  if (e.newState === 'open') {
    readLayout();
    drawKeys();
    $('keybox').style.top = document.querySelector('header').getBoundingClientRect().bottom + 4 + 'px';
  }
});

$('keybox').addEventListener('toggle', e => {
  $('keys').setAttribute('aria-expanded', e.newState === 'open');
});

function bindKey(e) {
  // the key pressed after clicking one in the list
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.repeat) return;
  const a = asking,
    i = NOTE_IDS.indexOf(a),
    said = () => (lost.length ? `No key any more: ${lost.join(', ')}.` : '');
  const done = note => {
    asking = (inARow && NOTE_IDS[i + 1]) || null;
    keyNote = inARow ? said() || 'All note keys are set.' : note;
    inARow = !!asking;
    saveKeys();
    drawKeys(asking ?? a);
  };
  if (e.code === 'Escape') {
    if (inARow) keyNote = said();
    asking = null;
    inARow = false;
    return drawKeys(a);
  }
  if (e.code === 'Backspace') {
    binds[a] = null;
    return done(`${nameOf(a)} has no key now.`);
  }
  if (
    /^(Control|Alt|Meta|OS|Shift|CapsLock|Tab|F\d)/.test(e.code) ||
    e.code in KEYS ||
    /Enter$/.test(e.code) ||
    !e.code ||
    e.ctrlKey ||
    e.altKey ||
    e.metaKey
  ) {
    $('keybox').querySelector('p').textContent =
      'That one is taken by the M8 or the app itself. Try another, or Esc.';
    return;
  }
  const label = e.key.length === 1 ? e.key.toUpperCase() : e.key === 'Dead' ? e.code : e.key,
    other = EVERY.find(x => x !== a && binds[x]?.code === e.code);
  if (inARow && other && NOTE_IDS.indexOf(other) >= 0 && NOTE_IDS.indexOf(other) < i) {
    $('keybox').querySelector('p').textContent =
      `${label} already plays ${nameOf(other)}. Press another for ${nameOf(a)}, or ` +
      `Backspace for no key.`;
    return;
  }
  binds[a] = { code: e.code, label };
  if (other) {
    binds[other] = null;
    if (inARow && other in ACTIONS) lost.push(ACTIONS[other][0]);
  }
  done(other ? `${label} was used for "${nameOf(other)}", which has no key now.` : '');
}

addEventListener(
  'keydown',
  e => {
    if (asking) return bindKey(e);
    if (e.code === 'AltLeft') e.preventDefault(); // or it opens the window's menu, which takes the next key
    if (typing(e) || e.metaKey) return;
    if (e.altKey) {
      const to = /^Digit(\d)$/.exec(e.code)?.[1];
      if (!to || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      log.line('you', `Alt and ${to}: step ${+to || 'off'}`);
      setStep(+to);
      return;
    }
    if (e.ctrlKey) {
      if (e.code !== binds.fx?.code || e.shiftKey || trip) return;
      e.preventDefault();
      if (!e.repeat) nextOpens();
      return;
    }
    const a = Object.keys(ACTIONS).find(x => binds[x]?.code === e.code);
    if (!a) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) {
      if (a !== 'debug') log.line('you', `Key ${labelOf(binds[a])}: ${ACTIONS[a][0]}`);
      ACTIONS[a][2]();
    }
  },
  true
);

addEventListener(
  'keyup',
  e => {
    if (e.code === 'AltLeft') e.preventDefault();
  },
  true
);

titles();
readLayout();

// Tab and Shift+Tab: the next and previous track, at the same step. On the M8 that is Option with an arrow,
// but the Song screen solos tracks with it, so there it is the arrow alone. While selecting, it would fill or
// randomise the selected notes.
function tabTrack(dir) {
  if (!source) {
    if (song && sideways(dir)) {
      setFollow(false);
      render();
    }
    return;
  }
  if (remote.busy || locked || mask & ~0x10) return;
  const v = remote.view(),
    option = v?.kind === 'song' ? 0 : 0x02,
    arrow = dir > 0 ? 0x04 : 0x80;
  if (!v || v.kind === 'groove') return;
  if (option && ((v.step ?? v.cursor ?? null) === null || screen.selecting(v.step ?? v.cursor))) return;
  lastPress = performance.now();
  look = null;
  setFollow(false);
  // Shift goes up first, and comes back if it is still down
  queue = queue
    .then(async () => {
      for (const m of [0, option, option | arrow, option, mask]) await send(m);
    })
    .catch(() => {});
}

addEventListener(
  'keydown',
  e => {
    if (
      e.code !== 'Tab' ||
      asking ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      (e.target !== document.body && e.target !== grid)
    )
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) tabTrack(e.shiftKey ? -1 : 1);
  },
  true
);

// ---- fast travel: with Ctrl down the arrows move over the map only, and letting go of Ctrl moves the M8
// there ----
// Up and down go to the next song row that has something, and keep to the same track where they can. A track
// without a chain is passed over.
const openAt = (r, t) => {
  const c = song.chainAt(r, t);
  return c !== EMPTY && (song.chainLength(c) > 0 || !!song.unread?.(c));
};

function travel(dir, side) {
  if (!trip) {
    if (source && !bound && !remote.view())
      return tell('Fast travel starts from the Song, Chain or Phrase screen of the M8.');
    const { row, chain, track, step } = bound ?? cur;
    trip = {
      from: { row, chain, track, step },
      to: { row, chain, track, step, field: 0 },
      lane: track,
      look,
      picked,
      follow
    };
    mapHtml = '';
    clearTimeout(told);
  }
  let { row, track } = trip.to;
  const { from } = trip,
    all = [...Array(8).keys()];
  if (side) {
    do track += dir;
    while (track >= 0 && track < 8 && !openAt(row, track));
    if (track >= 0 && track < 8) trip.lane = track;
    else track = trip.to.track;
  } else {
    do row += dir;
    while (row >= 0 && row < 256 && !all.some(t => openAt(row, t)));
    if (row >= 0 && row < 256)
      track = all
        .filter(t => openAt(row, t))
        .sort((a, b) => Math.abs(a - trip.lane) - Math.abs(b - trip.lane))[0];
    else row = trip.to.row;
  }
  // in the row it started from it stays at the same step
  const len = row === from.row ? Math.max(1, song.chainLength(song.chainAt(row, track))) : 1;
  trip.to = {
    row,
    track,
    chain: Math.min(from.chain, len - 1),
    step: row === from.row && from.chain < len ? from.step : 0,
    field: 0
  };
  lookAt(trip.to);
  placeMap();
  if (source)
    say(
      `To ${placeName(trip.to)} track ${track + 1}. Let go of Ctrl to go there, or press ` + `Esc to stay.`
    );
}

async function arrive(stay) {
  const t = trip;
  trip = null;
  mapHtml = '';
  map.classList.remove('trip');
  if (!t) return;
  const same = ['row', 'chain', 'track'].every(k => t.to[k] === t.from[k]);
  if (stay || same) {
    if (source) {
      look = t.look;
      picked = t.picked;
      if (t.follow) setFollow(true);
      render();
      report();
    } else {
      Object.assign(cur, stay ? t.from : t.to);
      render();
    }
    return;
  }
  render();
  if (!source) return;
  log.line('you', `Ctrl and arrows: to ${place(t.to)}`);
  while (source && remote.busy && !locked && !trip) await nap(10); // still on its way from the last time
  if (picked === t.to && !trip) goPicked();
}

addEventListener(
  'keydown',
  e => {
    const arrow = {
      ArrowDown: [1, false],
      ArrowUp: [-1, false],
      ArrowRight: [1, true],
      ArrowLeft: [-1, true]
    }[e.code];
    const ctrl = /^Control/.test(e.code),
      busy = () => !song || asking || locked || typing(e) || !!e.target.closest?.('#keybox');
    // Ctrl went up where the app could not see it
    if (!ctrl && !e.ctrlKey) {
      if (trip) arrive(true);
      peek(false);
    }
    if (ctrl && !e.repeat && !e.altKey && !busy()) {
      clearTimeout(peekSoon);
      peekSoon = setTimeout(() => peek(true), 150);
    } else if (!ctrl && !arrow) clearTimeout(peekSoon);
    if (/^Alt/.test(e.code)) peek(false); // AltGr is Ctrl and Alt
    if (trip && (e.code === 'Escape' || !arrow)) {
      if (!ctrl) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.code === 'Escape') arrive(true);
      }
      return;
    }
    if (
      !arrow ||
      !e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      !song ||
      asking ||
      typing(e) ||
      e.target.closest?.('#keybox')
    )
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (locked || question || mask || held.size) return;
    peek(true);
    travel(...arrow);
  },
  true
);

addEventListener(
  'keyup',
  e => {
    if (!/^Control/.test(e.code)) return;
    if (trip) arrive(false);
    peek(false);
  },
  true
);

addEventListener('blur', () => {
  if (trip) arrive(true);
  peek(false);
});

addEventListener('mousemove', e => {
  if (peeking && !e.ctrlKey) {
    if (trip) arrive(true);
    peek(false);
  }
});

// While connected, the keys are the M8's buttons wherever the focus is. Only the song list keeps its own
// keys.
const forM8 = e =>
  source &&
  e.code in KEYS &&
  !typing(e) &&
  !e.target.closest?.('#keybox') &&
  !e.ctrlKey &&
  !e.altKey &&
  !e.metaKey;

addEventListener(
  'keydown',
  e => {
    if (
      source &&
      picked &&
      ['Enter', 'NumpadEnter', 'Escape'].includes(e.code) &&
      !typing(e) &&
      e.target.tagName !== 'BUTTON'
    ) {
      e.preventDefault();
      if (e.code === 'Escape') {
        picked = look = null;
        render();
      } else goPicked();
      return;
    }
    if (source && e.code === 'Space' && e.ctrlKey && !typing(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        log.line('you', 'Ctrl+Space: play from the start point');
        playFromStart();
      }
      return;
    }
    if (!forM8(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || locked) return;
    if (byRows(e)) return strideRows(e.code);
    // Shift can arrive only as a flag on the other key, for example after switching windows with it held. It
    // then stays down until a key event says that it is up: for the M8, Shift let go between two taps changes
    // what they do.
    if (loneShift && !e.shiftKey) {
      loneShift = false;
      if (held.delete('ShiftLeft')) press();
    }
    if (e.shiftKey && !/^Shift/.test(e.code) && !held.has('ShiftLeft') && !held.has('ShiftRight')) {
      held.add('ShiftLeft');
      loneShift = true;
      press();
    }
    held.add(e.code);
    press();
  },
  true
);

addEventListener(
  'keyup',
  e => {
    // or Space would click a focused button
    if (e.code in KEYS && source && !typing(e)) e.preventDefault();
    if (e.code === stride?.code) stride = null;
    if (held.delete(e.code)) press();
    if (loneShift && !e.shiftKey) {
      loneShift = false;
      if (held.delete('ShiftLeft')) press();
    }
  },
  true
);

addEventListener('blur', () => {
  held.clear();
  stride = null;
  loneShift = false;
  press();
});

document.querySelectorAll('button').forEach(b => b.addEventListener('click', () => b.blur()));

async function listSongs() {
  const { files, learned: all } = await (await get('/api/songs')).json(),
    was = $('song').value,
    learned = all.filter(x => !x.empty || x.id === identity?.id);
  const group = (label, items) => {
    const g = document.createElement('optgroup');
    g.label = label;
    g.append(...items);
    return g;
  };
  $('song').replaceChildren(
    ...(learned.length
      ? [
          group(
            'Learned from the M8',
            learned.map(({ id }) => new Option(id, 'm8a:' + id))
          )
        ]
      : []),
    group(
      'Backups',
      files.map(f => new Option(f.replace(/\.m8s$/i, ''), f))
    )
  );
  $('song').value = was;
  return { files, learned };
}

const list = await listSongs();
$('song').onchange = e => {
  e.target.blur();
  identity ? offer() : load(e.target.value);
};
// The song from last time, else the one saved last.
const lastSong = localStorage.getItem('song'),
  newest = [...list.learned].sort((a, b) => b.saved - a.saved)[0];

const firstSong = [...$('song').options].some(o => o.value === lastSong)
  ? lastSong
  : newest
    ? 'm8a:' + newest.id
    : list.files[0];

try {
  if (localStorage.getItem('debugsmall') === 'on') smallDebug(true);
  if (localStorage.getItem('debug') === 'on') setDebug(true);
} catch {
  /* off, then */
}

if (firstSong) {
  $('song').value = firstSong;
  load(firstSong);
} else $('pos').textContent = 'Connect the M8 to read its song';
