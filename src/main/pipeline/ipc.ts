import { z } from 'zod'
import { RunFilter, RunRef } from '@shared/pipeline'
import { handle, type IpcMainLike } from '../ipc'
import type { Pipeline } from './pipeline'

export function registerPipelineIpc(ipcMain: IpcMainLike, pipeline: Pipeline): void {
  handle(ipcMain, 'runs:status', () => pipeline.status())
  handle(ipcMain, 'sources:runNow', (sourceId) => pipeline.runSourceNow(String(sourceId)))

  handle(ipcMain, 'pipeline:list', (filter) => pipeline.list(RunFilter.parse(filter ?? {})))
  handle(ipcMain, 'pipeline:routinesByLastRun', () => pipeline.routinesByLastRun())
  handle(ipcMain, 'pipeline:get', (ref) => pipeline.get(RunRef.parse(ref)))
  handle(ipcMain, 'pipeline:start', (request) => {
    const { routineId, fresh } = StartRequest.parse(request)
    return pipeline.startRun({ routineId, fresh, trigger: 'manual' })
  })
  handle(ipcMain, 'pipeline:approve', (request) => {
    const { ref, stepId, things } = ApproveRequest.parse(request)
    return pipeline.approve(ref, stepId, things)
  })
  handle(ipcMain, 'pipeline:done', (request) => {
    const { ref, feedback } = DoneRequest.parse(request)
    return pipeline.done(ref, feedback)
  })
  handle(ipcMain, 'pipeline:replacedAtGate', (routineId) =>
    pipeline.replacedAtGate(String(routineId))
  )
  handle(
    ipcMain,
    'pipeline:coveredUntil',
    async (routineId) => (await pipeline.coveredUntil(String(routineId))) ?? null
  )
  handle(ipcMain, 'pipeline:dismiss', (ref) => pipeline.dismiss(RunRef.parse(ref)))
  handle(ipcMain, 'pipeline:retryFrom', (request) => {
    const { ref, stepId } = StepRequest.parse(request)
    return pipeline.retryFrom(ref, stepId)
  })
  handle(ipcMain, 'pipeline:focusStep', (request) => {
    const { ref, stepId } = StepRequest.parse(request)
    return pipeline.focusStep(ref, stepId)
  })
  handle(ipcMain, 'pipeline:stepOutput', (request) => {
    const { ref, stepId } = StepRequest.parse(request)
    return pipeline.stepOutput(ref, stepId)
  })
}

const StartRequest = z.object({ routineId: z.string(), fresh: z.boolean().optional() })
const StepRequest = z.object({ ref: RunRef, stepId: z.string() })
// Each thing is checked against what the gate offered, in the pipeline.
const ApproveRequest = StepRequest.extend({ things: z.array(z.unknown()) })
const DoneRequest = z.object({ ref: RunRef, feedback: z.string().optional() })
