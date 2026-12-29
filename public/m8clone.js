// The numbers the M8 gives the phrases when it clones a chain together with them (Shift + Option, then Edit
// twice). Each phrase becomes the next free number above its own, and after FE the search goes on at 00. A
// phrase that is in the chain more than once is copied once. Free means: without notes, and in no chain, also
// not in one the song does not use. Worked out by comparing M8 song files saved before and after.
const E = 0xff;

// steps: [[phrase, transpose], ...]; used(phrase) -> is it taken? Returns the new steps and Map old -> new,
// or null without room.
export function cloneSteps(steps, used) {
  const copies = new Map(),
    taken = new Set();
  for (const [p] of steps) {
    if (p === E || copies.has(p)) continue;
    let n = 1;
    while (n < E && (taken.has((p + n) % E) || used((p + n) % E))) n++;
    if (n === E) return null;
    copies.set(p, (p + n) % E);
    taken.add((p + n) % E);
  }
  return { copies, steps: steps.map(([p, t]) => [p === E ? E : copies.get(p), t]) };
}
