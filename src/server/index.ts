import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { setupDemo, type Demo } from './demo'
import { startServer } from './server'

const DEFAULT_PORT = 5199

/** Browser mode: `node out/server/index.mjs [--demo] [--port 5199]`. */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      demo: { type: 'boolean', default: false },
      port: { type: 'string' }
    }
  })
  const port = Number(values.port ?? process.env.DAYBREAK_PORT ?? DEFAULT_PORT)
  // Built into out/server/, so the repo is two folders up.
  const appPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

  let demo: Demo | undefined
  if (values.demo) demo = await setupDemo(appPath, new Date())

  const server = await startServer({
    port,
    rendererDir: join(appPath, 'out', 'web'),
    paths: { isPackaged: false, resourcesPath: join(appPath, 'resources'), appPath },
    routinesRoot: demo?.root,
    claude: demo?.claude,
    skillsRoot: demo?.skillsRoot,
    board: demo?.board,
    demo: demo !== undefined
  })

  console.log('')
  console.log(demo ? 'Daybreak in browser mode, with demo data' : 'Daybreak in browser mode')
  console.log(`Routines folder: ${server.wired.routinesRoot}`)
  if (demo) console.log(`Board folder: ${demo.board.dataDir}`)
  console.log(`Open: ${server.urlWithToken}`)
  console.log('')

  const stop = async (): Promise<void> => {
    await server.close()
    await demo?.cleanup()
    process.exit(0)
  }
  process.on('SIGINT', () => void stop())
  process.on('SIGTERM', () => void stop())
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
