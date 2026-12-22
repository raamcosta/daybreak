import { z } from 'zod'

/**
 * The lines the Swift helper (`native/activity-helper/main.swift`) prints,
 * one JSON object per line.
 */
export const HelperLine = z.discriminatedUnion('type', [
  /** On start, and when the Accessibility permission changes. */
  z.object({ type: z.literal('status'), accessibility: z.boolean() }),
  /** The frontmost app changed. */
  z.object({
    type: z.literal('app'),
    bundleId: z.string(),
    name: z.string(),
    pid: z.number().int()
  }),
  /** The focused window or its title changed. `title` is null when titles can't be or weren't asked to be read. */
  z.object({
    type: z.literal('window'),
    bundleId: z.string(),
    name: z.string(),
    pid: z.number().int(),
    title: z.string().nullable()
  })
])
export type HelperLine = z.infer<typeof HelperLine>

/** null for a line that is not valid JSON or not a known shape. */
export function parseHelperLine(line: string): HelperLine | null {
  const text = line.trim()
  if (!text) return null
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = HelperLine.safeParse(json)
  return parsed.success ? parsed.data : null
}

/** Flags the helper understands. */
export const HELPER_FLAGS = {
  /** Read window titles (they still need the Accessibility permission). */
  titles: '--titles',
  /** Show the system's Accessibility prompt if the permission isn't given yet. */
  prompt: '--prompt-accessibility'
} as const
