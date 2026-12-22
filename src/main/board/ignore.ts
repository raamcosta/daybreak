const compiled = new Map<string, RegExp | null>()

/**
 * The ignore title patterns as regular expressions, case-insensitive. A broken
 * one ignores nothing; the settings page is where it gets fixed. Each pattern
 * is compiled once.
 */
export function ignorePatterns(patterns: readonly string[]): RegExp[] {
  return patterns.flatMap((pattern) => {
    const regex = compile(pattern)
    return regex ? [regex] : []
  })
}

/** The patterns that are not valid regular expressions. */
export function brokenPatterns(patterns: readonly string[]): string[] {
  return patterns.filter((pattern) => compile(pattern) === null)
}

/** Does the text match one of the ignore patterns? Empty text never does. */
export function isIgnored(text: string | null | undefined, patterns: readonly string[]): boolean {
  if (!text) return false
  return ignorePatterns(patterns).some((pattern) => pattern.test(text))
}

function compile(pattern: string): RegExp | null {
  if (!compiled.has(pattern)) {
    try {
      compiled.set(pattern, new RegExp(pattern, 'i'))
    } catch {
      compiled.set(pattern, null)
    }
  }
  return compiled.get(pattern) ?? null
}
