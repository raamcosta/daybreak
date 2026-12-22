import type { Routine } from '@shared/model'
import type { Run, RunFile } from '@shared/pipeline'
import type { FakeDaybreak } from './fakeDaybreak'

const sameRef = (run: Run, ref: Run['ref']): boolean =>
  run.ref.date === ref.date && run.ref.routineId === ref.routineId && run.ref.runId === ref.runId

/** Main's runs and routines: what `pipeline:list`, `pipeline:get` and `routines:list` answer. */
export function servePipeline(fake: FakeDaybreak, runs: Run[], routines: Routine[]): void {
  fake.answer('routines:list', () => ({ entries: routines, errors: [] }))
  fake.answer('pipeline:list', (filter) => {
    const entries = runs
      .filter((r) => !filter.states || filter.states.includes(r.file.state))
      .filter((r) => !filter.routineId || r.ref.routineId === filter.routineId)
      .sort((a, b) => b.file.startedAt.localeCompare(a.file.startedAt))
    return { entries: filter.limit ? entries.slice(0, filter.limit) : entries, errors: [] }
  })
  fake.answer('pipeline:routinesByLastRun', () => [
    ...new Set(
      [...runs]
        .sort((a, b) => b.file.startedAt.localeCompare(a.file.startedAt))
        .map((r) => r.ref.routineId)
    )
  ])
  fake.answer('pipeline:get', (ref) => runs.find((r) => sameRef(r, ref)) ?? null)
  const fileOf = (ref: Run['ref']): RunFile => {
    const run = runs.find((r) => sameRef(r, ref))
    if (!run) throw new Error('No such run')
    return run.file
  }
  fake.answer('pipeline:approve', ({ ref }) => ({ ...fileOf(ref), state: 'running' }))
  fake.answer('pipeline:done', ({ ref }) => ({ ...fileOf(ref), state: 'done' }))
  fake.answer('pipeline:dismiss', (ref) => ({ ...fileOf(ref), state: 'dismissed' }))
  fake.answer('pipeline:retryFrom', ({ ref }) => ({ ...fileOf(ref), state: 'running' }))
}
