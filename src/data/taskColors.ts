/**
 * Per-investigator colour assignment for the Unit Task Board.
 *
 * A supervisor scanning a month grid is not reading names — they are reading
 * shapes and colours, and then checking the name to confirm. That only works
 * if a given investigator is the SAME colour every time the dashboard is
 * opened, on every machine in the unit. So the colour is derived from the
 * name itself rather than from array position: adding a seventh detective
 * must not silently recolour the other six, and two supervisors looking at
 * the same unit must see the same board.
 *
 * The palette is deliberately small and hand-picked rather than generated
 * from a hue wheel. Twelve colours is already near the limit of what anyone
 * can hold in their head, and auto-generated hues drift into near-identical
 * neighbours. Every entry here is distinguishable from every other at the
 * size of a 7px dot on a dark panel, which is the only size that matters.
 */

/** Distinguishable at dot size on #1a1f27, and none of them read as "alert". */
const PALETTE = [
  "#4ea8f0", // blue
  "#f0883e", // orange
  "#5ec98a", // green
  "#c084fc", // violet
  "#ffd166", // sand
  "#4dd0e1", // teal
  "#f06292", // pink
  "#9ccc65", // lime
  "#a1887f", // taupe
  "#7986cb", // indigo
  "#ff8a65", // coral
  "#4db6ac", // sea
] as const;

/**
 * Deliberately NOT the red used for overdue (--red #ef5350) or the amber used
 * for warnings. An investigator's identity colour must never be mistaken for
 * a status signal — if "Det. Rivera is red" and "overdue is red" share the
 * grid, the board stops being readable at a glance, which is the entire point
 * of it.
 */
const RESERVED = /^(#ef5350|#ffc107)$/i;

/** FNV-1a. Small, stable, and no dependency — we only need spread, not crypto. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Normalise so "det. rivera", "Det. Rivera " and "Det.  Rivera" are one person. */
function normalizeName(name: string): string {
  return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Stable colour for an investigator. Same name always yields the same colour,
 * independent of who else is on the board or what order they arrived in.
 */
export function investigatorColor(name: string): string {
  const key = normalizeName(name);
  if (!key) return "#6b7280"; // unattributed — reads as "no one", not as a person
  const c = PALETTE[hash(key) % PALETTE.length];
  return RESERVED.test(c) ? PALETTE[0] : c;
}

/**
 * Build the legend. Hash collisions are possible with twelve slots, and two
 * detectives sharing a colour on the same board would be worse than a slight
 * inconsistency, so collisions are nudged to the next free slot — but only
 * among the people actually present, so the common case stays stable.
 */
export function buildColorMap(names: string[]): Map<string, string> {
  const unique = [...new Set(names.map(normalizeName).filter(Boolean))].sort();
  const taken = new Set<string>();
  const map = new Map<string, string>();

  for (const key of unique) {
    let c = investigatorColor(key);
    if (taken.has(c)) {
      // Walk the palette from the hashed position so the fallback is still
      // deterministic rather than dependent on insertion order.
      const start = hash(key) % PALETTE.length;
      for (let i = 1; i <= PALETTE.length; i++) {
        const candidate = PALETTE[(start + i) % PALETTE.length];
        if (!taken.has(candidate)) { c = candidate; break; }
      }
    }
    taken.add(c);
    map.set(key, c);
  }
  return map;
}

/** Look up through the same normalisation the map was built with. */
export function colorFor(map: Map<string, string>, name: string): string {
  return map.get(normalizeName(name)) || investigatorColor(name);
}

/** Initials for the dense views, where a full name will not fit. */
export function initialsFor(name: string): string {
  const cleaned = String(name || "")
    .replace(/\b(det|det\.|detective|sgt|sgt\.|ofc|ofc\.|officer|lt|lt\.|cpl|cpl\.)\s*/gi, "")
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
