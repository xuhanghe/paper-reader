// The validator a file is served with, and whether a browser's copy is still
// the current one. Kept apart from the route so it can be tested.

/** An entity tag for this state of an attachment's file: which one, how long, last written when. */
export function fileETag(key: string, size: number, mtimeMs: number): string {
  return `"${key}-${size.toString(36)}-${Math.round(mtimeMs).toString(36)}"`;
}

/**
 * Whether an If-None-Match header names this tag: any of the tags it lists,
 * weak or strong (a proxy that compresses may weaken ours), or `*`.
 */
export function etagMatches(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const strong = (tag: string) => tag.trim().replace(/^W\//, "");
  return ifNoneMatch.split(",").some((tag) => tag.trim() === "*" || strong(tag) === strong(etag));
}
