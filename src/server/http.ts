import { readFile, realpath, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { BROWSER_META_NAME, type BrowserConfig } from '@shared/bridge'

/** Hosts a request may name. Anything else could be DNS rebinding from a web page. */
export function allowedHosts(port: number): string[] {
  return [`127.0.0.1:${port}`, `localhost:${port}`]
}

export function allowedOrigins(port: number): string[] {
  return allowedHosts(port).map((host) => `http://${host}`)
}

export function hostAllowed(request: IncomingMessage, port: number): boolean {
  return allowedHosts(port).includes(request.headers.host ?? '')
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
}

export function pageCsp(port: number): string {
  const sockets = allowedHosts(port).map((host) => `ws://${host}`)
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src 'self' ${sockets.join(' ')}`,
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'"
  ].join('; ')
}

/** Swaps Electron's CSP for one that allows the server's sockets, and tells the page it runs in a browser. */
export function browserIndexHtml(html: string, csp: string, config: BrowserConfig): string {
  const attr = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const meta = `<meta name="${BROWSER_META_NAME}" content="${attr(JSON.stringify(config))}" />`
  const withCsp = html.replace(
    /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*\/?>/,
    `<meta http-equiv="Content-Security-Policy" content="${attr(csp)}" />`
  )
  if (withCsp === html) throw new Error('index.html has no Content-Security-Policy meta tag')
  return withCsp.replace('<head>', `<head>\n    ${meta}`)
}

export interface PageOptions {
  rendererDir: string
  port: number
  config: BrowserConfig
}

/** Serves the built renderer. Only files inside `rendererDir`. */
export async function servePage(
  options: PageOptions,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405).end()
    return
  }
  const csp = pageCsp(options.port)
  const headers = { 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' }
  const file = await resolvePageFile(options.rendererDir, request.url ?? '/')
  if (!file) {
    response.writeHead(404, headers).end()
    return
  }
  const type = contentTypes[extname(file).toLowerCase()] ?? 'application/octet-stream'
  let body: Buffer | string = await readFile(file)
  if (file === join(await realpath(options.rendererDir), 'index.html')) {
    body = browserIndexHtml(body.toString('utf8'), csp, options.config)
  }
  response.writeHead(200, { ...headers, 'Content-Type': type, 'Cache-Control': 'no-store' })
  response.end(request.method === 'HEAD' ? undefined : body)
}

async function resolvePageFile(rendererDir: string, rawUrl: string): Promise<string | null> {
  let relative: string
  try {
    relative = decodeURIComponent(new URL(rawUrl, 'http://page').pathname)
  } catch {
    return null
  }
  if (relative.endsWith('/')) relative += 'index.html'
  if (relative.includes('\0')) return null
  try {
    const root = await realpath(rendererDir)
    const file = await realpath(normalize(join(root, relative)))
    if (!file.startsWith(root + sep)) return null
    return (await stat(file)).isFile() ? file : null
  } catch {
    return null
  }
}
