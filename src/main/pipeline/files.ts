import { randomUUID } from 'node:crypto'
import { access, readFile, rename, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { z } from 'zod'

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** The file's text, or undefined when it does not exist. */
export async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export type JsonRead<T> =
  { status: 'missing' } | { status: 'invalid'; error: string } | { status: 'ok'; value: T }

/** Reads and checks a JSON file, with a plain-words error when it is not valid. */
export async function readJsonFile<T>(path: string, schema: z.ZodType<T>): Promise<JsonRead<T>> {
  const text = await readText(path)
  if (text === undefined) return { status: 'missing' }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    return { status: 'invalid', error: `${basename(path)} is not JSON: ${errorText(error)}` }
  }
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    return { status: 'invalid', error: `${basename(path)}: ${z.prettifyError(parsed.error)}` }
  }
  return { status: 'ok', value: parsed.data }
}

/** Like readJsonFile, but a missing file is undefined and a broken one throws. */
export async function readJsonOrThrow<T>(
  path: string,
  schema: z.ZodType<T>
): Promise<T | undefined> {
  const read = await readJsonFile(path, schema)
  if (read.status === 'invalid') throw new Error(read.error)
  return read.status === 'ok' ? read.value : undefined
}

export function writeJsonFile(path: string, value: unknown): Promise<void> {
  return atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`)
}

// Write then rename, so a reader (the app, or a watching session) never sees half a file.
export async function atomicWrite(path: string, content: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, content)
  await rename(temp, path)
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
