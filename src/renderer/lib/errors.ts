export function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // Electron wraps errors thrown in main handlers with this prefix.
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
