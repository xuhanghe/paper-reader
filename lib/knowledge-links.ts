// A card or the profile as the page shows it: the places it names made into
// links. A card ends its lines with the turns and pages they rest on —
// [turn 3, 4, 9], [p. 2, p. 4–5] — and the profile names papers by their
// cards. Client-safe: no Node imports.

const RANGE = /^(\d+)\s*[–—-]\s*(\d+)$/;

// "3, 4, 9–11" as links to the turns there are; a number that is no turn of
// this paper stays as it was written
function turnLinks(list: string, known: Set<number>): string | null {
  const parts = list.split(/\s*[,，、]\s*/).filter(Boolean);
  if (!parts.length) return null;
  let linked = false;
  const out = parts.map((part, i) => {
    const range = RANGE.exec(part);
    const first = Number(range ? range[1] : part);
    if (!Number.isInteger(first) || (!range && !/^\d+$/.test(part)) || !known.has(first)) return i === 0 ? `turn ${part}` : part;
    linked = true;
    return `[${i === 0 ? "turn " : ""}${part}](turn:${first})`;
  });
  return linked ? out.join(", ") : null;
}

// "p. 2, p. 4–5" as links, each to the first page it names
function pageLinks(list: string): string | null {
  const parts = list.split(/\s*[,，、]\s*/).filter(Boolean);
  if (!parts.length || !parts.every((p) => /^(?:pp?\.\s*)?\d+(?:\s*[–—-]\s*\d+)?$/.test(p))) return null;
  return parts.map((part) => `[${/^p/.test(part) ? part : `p. ${part}`}](paper:${/\d+/.exec(part)![0]})`).join(", ");
}

/** A card's Markdown with its turns and pages as links the page can follow. */
export function linkCard(markdown: string, turns: Iterable<number>): string {
  const known = new Set(turns);
  return markdown
    .replace(/\[turns? ([^\]\n]{1,80})\](?!\()/g, (whole, list: string) => turnLinks(list, known) ?? whole)
    .replace(/\[(pp?\.\s*\d[^\]\n]{0,60})\](?!\()/g, (whole, list: string) => pageLinks(list) ?? whole);
}

/** The profile's Markdown with each paper it names linked to that paper's card, when there is one. */
export function linkProfile(markdown: string, cards: Iterable<string>): string {
  const known = new Set(cards);
  return markdown.replace(/\[([^\]\n]+)\]\(card:([^)\s]+)\)/g, (_whole, label: string, id: string) => (known.has(id) ? `[${label}](#card-${encodeURIComponent(id)})` : label));
}

/** The card a link made by linkProfile goes to, or null for any other link. */
export function cardOfLink(href: string | undefined): string | null {
  const found = /^#card-(.+)$/.exec(href ?? "");
  if (!found) return null;
  try {
    return decodeURIComponent(found[1]);
  } catch {
    return null;
  }
}
