/**
 * Browser mode: the messages on the WebSocket between the page and the
 * server. They carry the same channels and events as Electron IPC
 * (see `ipc.ts`); only the transport differs.
 */

export const BRIDGE_PATH = '/ws'
export const TOKEN_PARAM = 'token'

/** Page -> server. */
export interface InvokeMessage {
  type: 'invoke'
  id: number
  channel: string
  args: unknown[]
}

export interface SerializedError {
  name: string
  message: string
}

/** Server -> page. */
export type ServerMessage =
  | { type: 'result'; id: number; ok: true; value?: unknown }
  | { type: 'result'; id: number; ok: false; error: SerializedError }
  | { type: 'event'; event: string; payload: unknown }

export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) return { name: error.name, message: error.message }
  return { name: 'Error', message: String(error) }
}

/** Set by the server in index.html, so the page knows it runs in a browser. */
export const BROWSER_META_NAME = 'daybreak-browser'

export interface BrowserConfig {
  demo: boolean
}
