/** Longest search query echoed in a heading or intro before it is shortened with an ellipsis. */
export const QUERY_DISPLAY_MAX = 60

/**
 * Shorten a shopper's search text for display. Whitespace runs collapse to one space; past the
 * limit the text is cut (on a word boundary when one is close) and ends with "...". The full
 * value stays in the URL and the search box; callers put it in a title attribute.
 */
export function truncateQueryForDisplay(query: string, max = QUERY_DISPLAY_MAX): string {
  const clean = (query || "").replace(/\s+/g, " ").trim()
  const chars = Array.from(clean)
  if (chars.length <= max) return clean
  let cut = chars.slice(0, max).join("")
  const lastSpace = cut.lastIndexOf(" ")
  if (lastSpace >= Math.floor(max * 0.6)) cut = cut.slice(0, lastSpace)
  return `${cut.trimEnd()}...`
}

export function isQueryTruncated(query: string, max = QUERY_DISPLAY_MAX): boolean {
  return truncateQueryForDisplay(query, max) !== (query || "").replace(/\s+/g, " ").trim()
}
