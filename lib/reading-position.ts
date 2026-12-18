// Where you were in a paper: scroll offset and zoom, remembered per document.
//
// Reopening a paper — after a restart, or after crossing between Reader and
// Workspace — should put you back on the paragraph you were reading at the
// size you were reading it, not at the top of page 1 at the default zoom.
//
// Keyed by paper in the Reader and by "workspace:<paper>" in the Workspace.
// The same paper is read for different ends on the two surfaces — closely in
// the Reader, dipped into beside project files in the Workspace — so each
// keeps its own place in it, and crossing over never loses either.

export type ReadingPosition = {
  scrollTop: number;
  // Zoomed in on one column, the paper is wider than the window and which
  // column you were on is as much the position as how far down. Entries from
  // before this was stored read back as 0.
  scrollLeft: number;
  /** pdf.js scale, or "page-width" for the fit-to-width default */
  scale: number | "page-width";
  page?: number;
  // How tall the whole paper stood when the offset was taken. At
  // "page-width" that depends on how wide the window is, so the same offset
  // is a different paragraph on another device; see resumeOffset.
  height?: number;
};

export const READING_POSITIONS_KEY = "paper-reader:reading-positions:v1";
const KEY = READING_POSITIONS_KEY;
// Enough for a long session's worth of papers; the oldest fall off the end so
// a years-old library can't grow this without bound.
const MAX_ENTRIES = 80;

type Stored = Record<string, ReadingPosition & { at: number }>;

function readAll(): Stored {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || "null");
    return parsed && typeof parsed === "object" ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

export function loadReadingPosition(paperId: string | undefined): ReadingPosition | null {
  if (!paperId) return null;
  const entry = readAll()[paperId];
  if (!entry || typeof entry.scrollTop !== "number") return null;
  const position: ReadingPosition = {
    scrollTop: entry.scrollTop,
    scrollLeft: typeof entry.scrollLeft === "number" ? entry.scrollLeft : 0,
    scale: entry.scale ?? "page-width",
    page: entry.page,
  };
  if (typeof entry.height === "number" && entry.height > 0) position.height = entry.height;
  return position;
}

/**
 * Where to scroll to, in a paper now standing `height` tall, to be at the
 * place a saved offset meant. The same window gives the same height and the
 * offset back unchanged; a narrower or wider one — the paper left on one
 * device and opened on another — gives the same way down the paper.
 */
export function resumeOffset(position: Pick<ReadingPosition, "scrollTop" | "height">, height: number): number {
  if (!position.height || !(height > 0)) return position.scrollTop;
  const ratio = height / position.height;
  // Within a hair of the same: the offset as it was, to the pixel
  return Math.abs(ratio - 1) < 0.005 ? position.scrollTop : Math.round(position.scrollTop * ratio);
}

export function saveReadingPosition(paperId: string | undefined, position: ReadingPosition, now = Date.now()): void {
  if (!paperId || typeof window === "undefined") return;
  try {
    const all = readAll();
    all[paperId] = { ...position, at: now };
    localStorage.setItem(KEY, JSON.stringify(trim(all)));
  } catch {
    // losing a scroll offset is never worth breaking a render over
  }
}

// Exported for the test: keeps the newest MAX_ENTRIES entries.
export function trim(all: Stored, max = MAX_ENTRIES): Stored {
  const entries = Object.entries(all);
  if (entries.length <= max) return all;
  const newest = entries.sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0)).slice(0, max);
  return Object.fromEntries(newest);
}

/**
 * Where reading stopped in each paper and when, from the stored value as it
 * is — the host reads it off the copy the browsers keep there. A paper read
 * in the Workspace counts as that paper; of the two places, the later.
 */
export function readingPlaces(stored: unknown): Map<string, { page?: number; at: number }> {
  const places = new Map<string, { page?: number; at: number }>();
  if (!stored || typeof stored !== "object") return places;
  for (const [key, entry] of Object.entries(stored as Stored)) {
    if (!entry || typeof entry.at !== "number" || !(entry.at > 0)) continue;
    const paper = key.replace(/^workspace:/, "");
    if ((places.get(paper)?.at ?? 0) >= entry.at) continue;
    places.set(paper, { at: entry.at, ...(typeof entry.page === "number" && entry.page > 0 ? { page: entry.page } : {}) });
  }
  return places;
}
