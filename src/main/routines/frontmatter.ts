import { parse } from 'yaml'

export interface Frontmatter {
  data: unknown
  body: string
}

const pattern = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/

/** Splits a markdown file into its YAML frontmatter and body. Throws if there is none. */
export function parseFrontmatter(text: string): Frontmatter {
  const match = pattern.exec(text)
  if (!match) throw new Error('missing YAML frontmatter (the file must start with ---)')
  return { data: parse(match[1]) ?? {}, body: match[2].trim() }
}
