export type HighlightSegment = {
  text: string
  match: boolean
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Splits plain text into plain and matched runs for the given free-text terms.
 * Matching is case-insensitive and always works on the raw string, so the
 * caller can render the segments as text nodes without any HTML parsing.
 */
export function splitHighlightedText(
  text: string,
  terms: readonly string[],
): HighlightSegment[] {
  const needles = [
    ...new Set(
      terms
        .map((term) => term.trim())
        .filter((term) => term.length > 0)
        .map((term) => term.toLowerCase()),
    ),
  ].sort((a, b) => b.length - a.length)

  if (needles.length === 0 || text.length === 0) {
    return [{ text, match: false }]
  }

  const pattern = new RegExp(`(${needles.map(escapeRegExp).join('|')})`, 'gi')
  const segments: HighlightSegment[] = []
  let cursor = 0

  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? cursor
    if (index > cursor) {
      segments.push({ text: text.slice(cursor, index), match: false })
    }
    segments.push({ text: match[0], match: true })
    cursor = index + match[0].length
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false })
  }

  return segments.length > 0 ? segments : [{ text, match: false }]
}
