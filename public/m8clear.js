// What Clear Unused Phrases does on the M8 (tried out on 6.5.2): chains and phrases that are not in the song
// are freed, and duplicates are merged. Phrases first, each becoming the lowest number with the same
// contents, then chains the same way. Phrases with high numbers are left out of the merging: BD was still
// merged, E0 and up are not. In between is not known.
const EMPTY = 0xff,
  MERGED = 0xbd,
  KEPT = 0xe0;

// rows: 256 lists of 8 chain numbers. stepsOf(chain) -> 16 [phrase, transpose], textOf(phrase) -> its
// contents as a string; both null when not read. -> what changes: chains (old -> new), phrases (old -> new),
// steps (chain -> new steps), and what is still in use after it. unsure: phrases that may or may not have
// been merged.
export function clearUnused({ rows, stepsOf, textOf }) {
  const steps = new Map(),
    used = new Set(),
    chains = new Map(),
    phrases = new Map(),
    unsure = new Set();
  let unread = 0;
  for (const row of rows) for (const c of row) if (c !== EMPTY && !steps.has(c)) steps.set(c, stepsOf(c));
  const play = s => {
    const end = s.findIndex(([p]) => p === EMPTY);
    return end < 0 ? s : s.slice(0, end);
  };
  for (const [c, s] of steps)
    if (!s) {
      unread++;
      steps.delete(c);
    } else for (const [p] of play(s)) used.add(p);
  const lowest = new Map(),
    rising = (a, b) => a - b;
  for (const p of [...used].sort(rising)) {
    const text = textOf(p);
    if (text === null) {
      unread++;
      continue;
    }
    if (!lowest.has(text)) lowest.set(text, p);
    else if (p <= MERGED) phrases.set(p, lowest.get(text));
    else if (p < KEPT) unsure.add(p);
  }
  const first = new Map(),
    changed = new Map();
  for (const c of [...steps.keys()].sort(rising)) {
    const old = steps.get(c),
      now = old.map(([p, t]) => [phrases.get(p) ?? p, t]),
      key = JSON.stringify(now);
    if (first.has(key)) {
      chains.set(c, first.get(key));
      continue;
    }
    first.set(key, c);
    steps.set(c, now);
    if (key !== JSON.stringify(old)) changed.set(c, now);
  }
  for (const p of phrases.keys()) used.delete(p);
  return {
    chains,
    phrases,
    steps: changed,
    usedChains: new Set([...steps.keys()].filter(c => !chains.has(c))),
    usedPhrases: used,
    unsure,
    unread
  };
}
