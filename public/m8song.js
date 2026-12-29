// Read-only decoder for M8 song files, firmware 4.0 and up.
// Offsets and command names follow the m8-file-parser crate.
const SONG = 0x2ee,
  PHRASES = 0xaee,
  CHAINS = 0x9a5e,
  END = 0xba3e;
const CUE = 0xa8; // MIDI channel that cues song rows, 1-16
// bookmarks: a byte per song row, lowest bit is track 1. Found by comparing files with the M8's screen.
const MARKS = 0x1a97e;
export const EMPTY = 0xff;
const NOTES = ['C-', 'C#', 'D-', 'D#', 'E-', 'F-', 'F#', 'G-', 'G#', 'A-', 'A#', 'B-'];
const SEQ =
  'ARP CHA DEL GRV HOP KIL RND RNL RET REP RMX NTH PSL PBN PVB PVX SCA SCG SED SNG TBL ' +
  'THO TIC TBX TPO TSP OFF';
const TAIL = 'DJR DJT EQM EQI INS RTO ARC GGR NXT';
const FX4 = (
  `${SEQ} VMV XCM XCF XCW XCR XDT XDF XDW XDR XRS XRD XRM XRF XRW XRZ VCH VDE VRE VT1 ` +
  `VT2 VT3 VT4 VT5 VT6 VT7 VT8 DJC VIN ICH IDE IRE VI2 IC2 ID2 IR2 USB ${TAIL}`
).split(' ');

const FX61 = (
  `${SEQ} VMV XMM XMF XMW XMR XDT XDF XDW XDR XRS XRD XRM XRF XRW XRZ VMX VDE VRE VT1 ` +
  `VT2 VT3 VT4 VT5 VT6 VT7 VT8 DJC VIN IMX IDE IRE VI2 IM2 ID2 IR2 USB ${TAIL} XRH XMT ` +
  `OTT OTC OTI MTT`
).split(' ');

// Commands 0x80 and up belong to the instrument: 18 basic ones, 5 for each of its 4 modulators, then a few
// extra.
const INSTRUMENTS = 0x13a3e,
  INST_SIZE = 215,
  MODS = 63;

const INST_FX = [
  'VOL PIT FIN OSC SIZ MUL WRP MIR FIL CUT RES AMP LIM PAN DRY SCH SDL SRV SNC ERR', // wavsynth
  'VOL PIT FIN OSC TBR COL DEG RED FIL CUT RES AMP LIM PAN DRY SCH SDL SRV TRG ERR', // macrosynth
  'VOL PIT FIN PLY STA LOP LEN DEG FLT CUT RES AMP LIM PAN DRY SCH SDL SRV SLI ERR', // sampler
  'VOL PIT MPG MPB ADD CHD CCA CCB CCC CCD CCE CCF CCG CCH CCI CCJ', // midi out
  'VOL PIT FIN ALG FM1 FM2 FM3 FM4 FLT CUT RES AMP LIM PAN DRY SCH SDL SRV SNC ERR', // fmsynth
  'VOL PIT FIN CRD CVO SWM WID SUB FLT CUT RES AMP LIM PAN DRY SCH SDL SRV SNC ERR', // hypersynth
  'VOL PIT MPB MPG CCA CCB CCC CCD FLT CUT RES AMP LIM PAN DRY SCH SDL SRV ADD CHD' // external
].map(s => s.split(' '));

const INST_FX5 = {
  // before 6.0
  4: 'VOL PIT FIN ALG FM1 FM2 FM3 FM4 FLT CUT RES AMP LIM PAN DRY SCH SDL SRV FMP'.split(' '),
  5: 'VOL PIT FIN CRD SHF SWM WID SUB FLT CUT RES AMP LIM PAN DRY SCH SDL SRV CVO SNC'.split(' ')
};

// By modulator type. The fifth, the trigger envelope, says DE on the M8 itself (m8-file-parser has SU).
const MOD_FX = [
  'EA AT HO DE ET',
  'EA AT DE SU ET',
  'EA PK BO DE ET',
  'LA LO LS LF LT',
  'EA AT HO DE ET',
  'TA TS TL TH TX'
].map(s => s.split(' '));

export const hex = n => n.toString(16).toUpperCase().padStart(2, '0');
// 'F#4' -> 6; -1 for anything that is not a note.
export const pitch = text => (/^[A-G][-#][0-9A-F]$/.test(text) ? NOTES.indexOf(text.slice(0, 2)) : -1);

export const noteName = n =>
  n === EMPTY
    ? '---'
    : n >= 0x80
      ? 'OFF'
      : NOTES[n % 12] + (Math.floor(n / 12) + 1).toString(16).toUpperCase();

// An empty song to fill in from the M8's screen.
export function blankSong() {
  const b = new Uint8Array(END).fill(EMPTY);
  b.set([...'M8VERSION'].map(c => c.charCodeAt(0)));
  b[10] = 0x50;
  b[11] = 6;
  return Object.assign(parseSong(b.buffer), { blank: true, version: null });
}

export function parseSong(buffer) {
  const b = new Uint8Array(buffer);
  if (String.fromCharCode(...b.subarray(0, 9)) !== 'M8VERSION' || b.length < END)
    throw new Error('Not an M8 song file');
  const major = b[11] & 15,
    minor = b[10] >> 4;
  if (major < 4) throw new Error(`Firmware ${major}.${minor} songs are not supported yet (need 4.0+)`);
  const names = major > 6 || (major === 6 && minor >= 1) ? FX61 : FX4;
  const chainStep = (c, s) => ({
    phrase: b[CHAINS + c * 32 + s * 2],
    transpose: b[CHAINS + c * 32 + s * 2 + 1]
  });
  const chainAt = (row, track) => b[SONG + row * 8 + track];
  const chainLength = c => {
    if (c === EMPTY) return 0;
    let n = 0;
    while (n < 16 && chainStep(c, n).phrase !== EMPTY) n++;
    return n;
  };
  const instFx = (c, inst) => {
    const o = INSTRUMENTS + inst * INST_SIZE,
      i = c - 0x80,
      mod = i - 18;
    if (!(inst < 128) || o + INST_SIZE > b.length) return null;
    if (mod >= 0 && mod < 20) {
      const m = MOD_FX[b[o + MODS + Math.floor(mod / 5) * 6] >> 4];
      return m ? m[mod % 5] + (Math.floor(mod / 5) + 1) : null;
    }
    const n = ((major < 6 && INST_FX5[b[o]]) || INST_FX[b[o]])?.[mod < 0 ? i : i - 20];
    return n === 'SCH' && names === FX61 ? 'SMX' : n;
  };
  const instAt = (p, s) => {
    for (; s >= 0; s--) {
      const i = b[PHRASES + p * 144 + s * 9 + 2];
      if (i < 128) return i;
    }
    return null;
  };
  // The instrument still in use when a phrase starts: the last one before the phrase's first place in the
  // song.
  const before = new Map();
  const instBefore = p => {
    if (before.has(p)) return before.get(p);
    let found = null,
      seen = false;
    for (let t = 0; t < 8 && !seen; t++) {
      let last = null;
      for (let r = 0; r < 256 && !seen; r++)
        for (let c = chainAt(r, t), i = 0, n = chainLength(c); i < n; i++) {
          const q = chainStep(c, i).phrase;
          if (q === p) {
            found = last;
            seen = true;
            break;
          }
          last = instAt(q, 15) ?? last;
        }
    }
    before.set(p, found);
    return found;
  };
  const marks = new Uint8Array(256);
  if (major >= 6 && b.length >= MARKS + 256) marks.set(b.subarray(MARKS, MARKS + 256));
  const grooves = new Map(); // read off the M8's screen; these win over the file
  return {
    version: `${major}.${minor}.${b[10] & 15}`,
    chainAt,
    chainStep,
    chainLength,
    groovesRead: () => grooves.size,
    setGroove(n, ticks) {
      grooves.set(n, ticks.some(x => x) ? ticks : [6]);
    },
    groove(n) {
      // ticks per step
      if (grooves.has(n)) return grooves.get(n);
      const g = b.subarray(0xee + n * 16, 0xee + n * 16 + 16),
        end = g.indexOf(EMPTY),
        t = [...(end < 0 ? g : g.subarray(0, end))];
      return t.some(x => x) ? t : [6];
    },
    // These change the copy in memory only, never the file.
    // 11 is the M8's default; 0: off
    cueChannel: b[CUE] >= 1 && b[CUE] <= 16 ? b[CUE] : b[CUE] === EMPTY ? 11 : 0,
    marks: row => marks[row],
    setMarks(row, bits) {
      marks[row] = bits;
    },
    setRow(row, chains) {
      before.clear();
      b.set(chains, SONG + row * 8);
    },
    setChain(c, steps) {
      before.clear();
      b.set(steps.flat(), CHAINS + c * 32);
    },
    rowLength: row => Math.max(...Array.from({ length: 8 }, (_, t) => chainLength(chainAt(row, t)))),
    step(p, s) {
      const o = PHRASES + p * 144 + s * 9;
      return { note: b[o], vel: b[o + 1], inst: b[o + 2], fx: [3, 5, 7].map(i => [b[o + i], b[o + i + 1]]) };
    },
    // The command c on step s of phrase p. Ixx: the instrument has no such command, or it is not known.
    fxName: (c, p, s) =>
      c === EMPTY
        ? '---'
        : c >= 0x80
          ? (instFx(c, instAt(p, s) ?? instBefore(p)) ?? 'I' + hex(c - 0x80))
          : (names[c] ?? '?' + hex(c))
  };
}
