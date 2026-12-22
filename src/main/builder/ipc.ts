import { z } from 'zod'
import { RunRef, type RoutineDefinition, type SourceDefinition } from '@shared/pipeline'
import { handle, type IpcMainLike } from '../ipc'
import type { BuilderService } from './service'

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/)
// The definition is checked by the service, so it can answer with plain-words problems.
const Submit = z.object({
  routineId: Id,
  isNew: z.boolean(),
  definition: z.unknown(),
  askClaude: z.boolean(),
  sessionId: z.string().min(1).optional()
})
const SubmitSource = z.object({
  sourceId: Id,
  isNew: z.boolean(),
  definition: z.unknown(),
  askClaude: z.boolean(),
  sessionId: z.string().min(1).optional()
})
const Discard = z.object({
  target: z.object({ kind: z.enum(['routine', 'source']), id: Id }),
  sessionId: z.string().min(1).optional()
})
const WriteDraft = z.object({
  target: z.object({ kind: z.enum(['routine', 'source']), id: Id }),
  definition: z.unknown(),
  expectedHash: z.string().min(1),
  sessionId: z.string().min(1).optional()
})
const DateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const StartRetro = z.object({
  routineId: Id,
  scope: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('run'), run: RunRef }),
    z.object({ kind: z.literal('period'), from: DateKey, to: DateKey })
  ])
})
const Send = z.object({ sessionId: z.string().min(1), text: z.string() })

export function registerBuilderIpc(ipcMain: IpcMainLike, builder: BuilderService): void {
  handle(ipcMain, 'builder:definitions', () => builder.definitions())
  handle(ipcMain, 'builder:submit', async (request) => {
    const parsed = Submit.parse(request)
    const { turn, ...result } = await builder.submit({
      ...parsed,
      definition: parsed.definition as RoutineDefinition
    })
    void turn
    return result
  })
  handle(ipcMain, 'builder:submitSource', async (request) => {
    const parsed = SubmitSource.parse(request)
    const { turn, ...result } = await builder.submitSource({
      ...parsed,
      definition: parsed.definition as SourceDefinition
    })
    void turn
    return result
  })
  handle(ipcMain, 'builder:writeDraft', (request) => {
    const parsed = WriteDraft.parse(request)
    return builder.writeDraft({
      ...parsed,
      definition: parsed.definition as RoutineDefinition | SourceDefinition
    })
  })
  // The chat follows the turn through `builder:event`, so this answers once it has started.
  handle(ipcMain, 'builder:startRetro', async (request) => {
    const { turn, ...result } = await builder.startRetro(StartRetro.parse(request))
    void turn
    return result
  })
  handle(ipcMain, 'builder:discard', (request) => builder.discard(Discard.parse(request)))
  // The chat follows the turn through `builder:event`, so this answers once it has started.
  handle(ipcMain, 'builder:send', (request) => {
    const { sessionId, text } = Send.parse(request)
    builder.send(sessionId, text)
  })
  handle(ipcMain, 'builder:save', (sessionId) => builder.save(z.string().parse(sessionId)))
  handle(ipcMain, 'builder:cancel', (sessionId) => builder.cancel(z.string().parse(sessionId)))
}
