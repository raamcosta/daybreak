/** True when every word of the query is in one of the texts, ignoring case. */
export function matchesFind(query: string, ...texts: (string | undefined)[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = texts.filter(Boolean).join('\n').toLowerCase()
  return words.every((word) => haystack.includes(word))
}
