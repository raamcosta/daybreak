import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RunRef, Thing } from '@shared/pipeline'
import { exists } from './files'
import {
  harness,
  putScript,
  SCHEDULE,
  sourceMd,
  type FakeCall,
  type FakeReply,
  type Harness
} from './testHarness'

let h: Harness

beforeAll(() => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_AUTHOR_NAME', 'Test')
  vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.com')
  vi.stubEnv('GIT_COMMITTER_NAME', 'Test')
  vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.com')
})

afterEach(async () => {
  await h?.cleanup()
})

const note: Thing = {
  id: 'standup',
  title: 'Standup message',
  summary: 'Post it in #team',
  status: 'info',
  blocks: [{ id: 'text', type: 'markdown', text: 'Yesterday: PR #12', editable: true }]
}

/** Answers by what the prompt asks for, like the real steps would. */
function standupClaude(overrides: Partial<Record<string, FakeReply>> = {}) {
  return (call: FakeCall): FakeReply => {
    const pick = (key: string, reply: FakeReply): FakeReply => overrides[key] ?? reply
    if (call.prompt.includes('SOURCE:github')) {
      return pick('github', { text: '- PR #12 Fix login' })
    }
    if (call.prompt.includes('TASK:analyse')) {
      return pick('analyse', {
        files: { 'things.json': JSON.stringify({ things: [note] }), 'output.md': 'One message.' }
      })
    }
    if (call.prompt.includes('TASK:send')) {
      return pick('send', {
        text: 'Sent.',
        files: {
          'changes.json': JSON.stringify({
            changes: [{ what: 'Sent the standup', where: 'Slack #team', link: 'https://x.test/1' }]
          })
        }
      })
    }
    if (call.prompt.includes('You write the summary')) {
      return pick('summary', { text: 'Your standup went out.' })
    }
    if (call.prompt.includes('# Retro')) return pick('retro', { files: { 'output.md': 'x' } })
    return { status: 'error', error: `no answer for: ${call.prompt.slice(0, 60)}` }
  }
}

async function addStandup(h: Harness, extra: Record<string, unknown> = {}): Promise<void> {
  await h.put(
    'sources/github/source.md',
    sourceMd({
      title: 'GitHub',
      tools: ['mcp__github__search'],
      prompt: 'SOURCE:github',
      reuse: 'period'
    })
  )
  await h.put('routines/standup/analyse.md', 'TASK:analyse Write my standup.')
  await h.put('routines/standup/send.md', 'TASK:send Post the approved message.')
  await h.putRoutine('standup', {
    title: 'Standup',
    description: 'Posts my standup',
    schedule: SCHEDULE,
    steps: [
      { id: 'collect', type: 'source', sources: ['github'] },
      {
        id: 'analyse',
        type: 'agent',
        prompt: 'analyse.md',
        inputs: ['collect'],
        tools: ['mcp__slack__read']
      },
      { id: 'approve', type: 'human', kind: 'approve' },
      { id: 'send', type: 'agent', prompt: 'send.md', inputs: ['approve'], write: true },
      { id: 'report', type: 'report', show: ['analyse'], focus: 'Say if it was sent.' }
    ],
    ...extra
  })
}

function stepPath(h: Harness, ref: RunRef, stepId: string, file: string): string {
  return join(h.root, 'runs', ref.date, ref.routineId, ref.runId, stepId, file)
}

function callFor(h: Harness, text: string): FakeCall {
  const call = h.calls.find((c) => c.prompt.includes(text))
  if (!call) throw new Error(`no call with ${text}`)
  return call
}

describe('a run from start to report', () => {
  it('runs the steps, waits at the gate and the report, and saves my feedback', async () => {
    h = await harness(standupClaude())
    await addStandup(h)

    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    let file = await h.settle(ref)

    expect(ref).toMatchObject({ date: '2026-11-05', routineId: 'standup' })
    expect(file.state).toBe('waiting')
    expect(file.forDate).toBe('2026-11-05')
    expect(file.routineCommit).toBeUndefined()
    expect(Object.fromEntries(Object.entries(file.steps).map(([id, s]) => [id, s.state]))).toEqual({
      collect: 'done',
      analyse: 'done',
      approve: 'waiting',
      send: 'pending',
      report: 'pending'
    })
    expect(h.waiting).toEqual([
      { ref, routineTitle: 'Standup', stepId: 'approve', kind: 'approve' }
    ])
    expect(await readFile(stepPath(h, ref, 'collect', '2026-11-04/github.md'), 'utf8')).toBe(
      '- PR #12 Fix login'
    )
    expect(file.covers).toEqual(['2026-11-04'])
    expect(await h.repo.readData('2026-11-04', 'github')).toBe('- PR #12 Fix login')

    const analyse = callFor(h, 'TASK:analyse')
    expect(h.flag(analyse, '--model')).toBe('opus')
    expect(h.flag(analyse, '--permission-mode')).toBe('dontAsk')
    const settings = h.flag(analyse, '--settings') ?? ''
    expect(settings).toContain('PreToolUse')
    expect(settings).toContain(
      `Write(${join(h.root, 'runs', ref.date, 'standup', ref.runId, 'analyse')})`
    )
    expect(settings).toContain('mcp__*__get*')
    expect(settings).toContain('Bash(read-only)')
    expect(analyse.args).toEqual(
      expect.arrayContaining(['mcp__github__search', 'mcp__slack__read'])
    )
    const prompt = await readFile(stepPath(h, ref, 'analyse', 'prompt.md'), 'utf8')
    expect(prompt).toBe(analyse.prompt)
    expect(prompt).toContain(stepPath(h, ref, 'collect', '2026-11-04/github.md'))
    expect(prompt).toContain('things.json')
    expect(prompt).not.toContain('changes.json')
    expect(prompt).toContain('Do not ask questions')

    const run = await h.pipeline.get(ref)
    expect(run?.waitingStepId).toBe('approve')
    expect(run?.things?.things.map((t) => t.id)).toEqual(['standup'])

    const edited = { ...note, blocks: [{ ...note.blocks[0], text: 'Yesterday: PR #12 and #13' }] }
    await h.pipeline.approve(ref, 'approve', [edited])
    file = await h.settle(ref)

    expect(file.steps.send.state).toBe('done')
    expect(file.steps.report.state).toBe('waiting')
    const send = callFor(h, 'TASK:send')
    expect(h.flag(send, '--permission-mode')).toBe('bypassPermissions')
    expect(h.flag(send, '--settings')).toBeUndefined()
    expect(send.args).not.toContain('--allowedTools')
    expect(send.prompt).toContain(stepPath(h, ref, 'approve', 'approved.json'))
    expect(send.prompt).toContain('changes.json')
    expect(send.prompt).not.toContain(stepPath(h, ref, 'analyse', 'output.md'))
    expect(await readFile(stepPath(h, ref, 'send', 'output.md'), 'utf8')).toBe('Sent.')

    const summary = callFor(h, 'You write the summary')
    expect(h.flag(summary, '--model')).toBe('sonnet')
    expect(summary.prompt).toContain('Say if it was sent.')
    const report = (await h.pipeline.get(ref))?.report
    expect(report).toEqual({
      summary: 'Your standup went out.',
      changes: [
        { what: 'Sent the standup', where: 'Slack #team', link: 'https://x.test/1', stepId: 'send' }
      ],
      warnings: [],
      shown: [{ stepId: 'analyse', text: 'One message.' }]
    })
    expect((await h.pipeline.get(ref))?.approved?.approve.things[0].blocks[0]).toMatchObject({
      text: 'Yesterday: PR #12 and #13'
    })
    expect(h.waiting.map((w) => w.stepId)).toEqual(['approve', 'report'])

    file = await h.pipeline.done(ref, '  Shorter, please. ')
    expect(file.state).toBe('done')
    expect(await readFile(stepPath(h, ref, 'report', 'feedback.md'), 'utf8')).toBe(
      'Shorter, please.\n'
    )
    expect((await h.pipeline.get(ref))?.feedback).toBe('Shorter, please.')
    expect((await h.pipeline.list({ states: ['done'] })).entries.map((r) => r.ref)).toEqual([ref])
  })

  it('skips the steps after the gate when I approve nothing, and still writes the report', async () => {
    h = await harness(standupClaude())
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(ref)

    await h.pipeline.approve(ref, 'approve', [])
    const file = await h.settle(ref)

    expect(file.steps.send.state).toBe('skipped')
    expect(file.steps.report.state).toBe('waiting')
    expect(h.calls.some((c) => c.prompt.includes('TASK:send'))).toBe(false)
    expect((await h.pipeline.get(ref))?.report?.changes).toEqual([])
  })

  it('refuses things the gate did not offer', async () => {
    h = await harness(standupClaude())
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(ref)

    await expect(h.pipeline.approve(ref, 'approve', [{ ...note, id: 'other' }])).rejects.toThrow(
      'was not offered'
    )
    expect((await h.settle(ref)).steps.approve.state).toBe('waiting')
  })

  it('passes a gate with nothing to approve without waiting', async () => {
    h = await harness(standupClaude({ analyse: { files: { 'things.json': '{"things":[]}' } } }))
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    const file = await h.settle(ref)

    expect(file.steps.approve.state).toBe('done')
    expect(file.steps.send.state).toBe('skipped')
    expect(file.steps.report.state).toBe('waiting')
    expect(h.waiting.map((w) => w.stepId)).toEqual(['report'])
  })

  it('dismisses a run at the gate: every step left is skipped', async () => {
    h = await harness(standupClaude())
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(ref)

    const file = await h.pipeline.dismiss(ref)

    expect(file.state).toBe('dismissed')
    expect([file.steps.approve.state, file.steps.send.state, file.steps.report.state]).toEqual([
      'skipped',
      'skipped',
      'skipped'
    ])
  })

  it('writes the report with an empty summary when the summary run fails', async () => {
    h = await harness(standupClaude({ summary: { status: 'error', error: 'claude broke' } }))
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(ref)
    await h.pipeline.approve(ref, 'approve', [note])
    const file = await h.settle(ref)

    expect(file.steps.report.state).toBe('waiting')
    const report = (await h.pipeline.get(ref))?.report
    expect(report?.summary).toBe('')
    expect(report?.warnings).toEqual(['The summary could not be written: claude broke'])
  })

  it('fails a routine without steps with a clear error', async () => {
    h = await harness(standupClaude())
    await h.putRoutine('old', { title: 'Old', description: 'x', schedule: SCHEDULE, sources: [] })

    await expect(h.pipeline.startRun({ routineId: 'old', trigger: 'manual' })).rejects.toThrow(
      'has no "steps:" list'
    )
    expect((await h.repo.listPipelineRoutines()).errors[0].error).toContain('no "steps:" list')
  })
})

describe('failures and retries', () => {
  it('fails the run at the failed step, and a retry keeps the steps before it', async () => {
    let analyseCalls = 0
    const base = standupClaude()
    h = await harness((call) => {
      if (call.prompt.includes('TASK:analyse') && ++analyseCalls === 1) {
        return { status: 'error', error: 'MCP server timed out' }
      }
      return base(call)
    })
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    let file = await h.settle(ref)

    expect(file.state).toBe('failed')
    expect(file.steps.analyse).toMatchObject({ state: 'failed', error: 'MCP server timed out' })
    expect(file.steps.collect.state).toBe('done')

    file = await h.pipeline.retryFrom(ref, 'analyse')
    expect(file.steps.analyse.state).not.toBe('failed')
    file = await h.settle(ref)

    expect(file.state).toBe('waiting')
    expect(file.steps.analyse.state).toBe('done')
    expect(h.calls.filter((c) => c.prompt.includes('SOURCE:github'))).toHaveLength(1)
    const history = await readFile(
      join(h.root, 'runs', ref.date, 'standup', ref.runId, 'history.ndjson'),
      'utf8'
    )
    expect(
      history
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).event)
    ).toEqual(['failed', 'retry'])
  })

  it('tells once about each failure, and again when a retry fails', async () => {
    h = await harness(
      standupClaude({ analyse: { status: 'error', error: 'MCP server timed out\nat line 3' } })
    )
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(ref)

    const failure = {
      ref,
      routineTitle: 'Standup',
      stepId: 'analyse',
      error: expect.stringContaining('MCP server timed out')
    }
    expect(h.failed).toEqual([failure])

    await h.pipeline.retryFrom(ref, 'analyse')
    await h.settle(ref)

    expect(h.failed).toEqual([failure, failure])
  })

  it('fails an agent step that did not write the things the gate needs', async () => {
    h = await harness(standupClaude({ analyse: { text: 'I found nothing' } }))
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    const file = await h.settle(ref)

    expect(file.steps.analyse).toMatchObject({
      state: 'failed',
      error: 'The step did not write things.json.'
    })
    expect(await readFile(stepPath(h, ref, 'analyse', 'output.md'), 'utf8')).toBe('I found nothing')
  })

  it('fails an agent step that wrote failed.md, with its text, and a retry runs it again', async () => {
    let analyseCalls = 0
    const base = standupClaude()
    h = await harness((call) => {
      if (call.prompt.includes('TASK:analyse') && ++analyseCalls === 1) {
        return { text: 'Done.', files: { 'failed.md': '\nThe page does not exist yet.\n' } }
      }
      return base(call)
    })
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    let file = await h.settle(ref)

    expect(file.steps.analyse).toMatchObject({
      state: 'failed',
      error: 'The page does not exist yet.'
    })
    expect(h.failed).toHaveLength(1)
    expect(await exists(stepPath(h, ref, 'analyse', 'output.md'))).toBe(false)

    await h.pipeline.retryFrom(ref, 'analyse')
    file = await h.settle(ref)

    expect(file.steps.analyse.state).toBe('done')
  })

  it('waits out a usage limit in the queue and goes on', async () => {
    let first = true
    const base = standupClaude()
    h = await harness((call) => {
      if (call.prompt.includes('SOURCE:github') && first) {
        first = false
        return { status: 'usage-limit', error: 'limit reached' }
      }
      return base(call)
    })
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })

    expect((await h.settle(ref)).steps.collect.state).toBe('done')
    expect(h.calls.filter((c) => c.prompt.includes('SOURCE:github'))).toHaveLength(2)
  })
})

describe('source data', () => {
  it('reuses saved days across runs, and runs again with fresh', async () => {
    h = await harness(standupClaude())
    await addStandup(h)
    await h.put('sources/slack/source.md', sourceMd({ title: 'Slack', prompt: 'SOURCE:slack' }))
    const sourceCalls = (id: string): number =>
      h.calls.filter((c) => c.prompt.includes(`SOURCE:${id}`)).length

    const first = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(first)
    const second = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    expect((await h.settle(second)).steps.collect.state).toBe('reused')
    expect(sourceCalls('github')).toBe(1)
    expect(await readFile(stepPath(h, second, 'collect', '2026-11-04/github.md'), 'utf8')).toBe(
      '- PR #12 Fix login'
    )

    const fresh = await h.pipeline.startRun({
      routineId: 'standup',
      trigger: 'manual',
      fresh: true
    })
    expect((await h.settle(fresh)).steps.collect.state).toBe('done')
    expect(sourceCalls('github')).toBe(2)
  })

  it('runs a reuse: never source on every run', async () => {
    h = await harness((call) =>
      call.prompt.includes('SOURCE:slack') ? { text: 'slack data' } : { text: 'Fine.' }
    )
    await h.put('sources/slack/source.md', sourceMd({ title: 'Slack', prompt: 'SOURCE:slack' }))
    await h.putRoutine('peek', {
      title: 'Peek',
      description: 'x',
      schedule: SCHEDULE,
      steps: [
        { id: 'collect', type: 'source', sources: ['slack'] },
        { id: 'report', type: 'report' }
      ]
    })
    for (let i = 0; i < 2; i++) {
      const ref = await h.pipeline.startRun({ routineId: 'peek', trigger: 'manual' })
      expect((await h.settle(ref)).steps.collect.state).toBe('done')
    }
    expect(h.calls.filter((c) => c.prompt.includes('SOURCE:slack'))).toHaveLength(2)
  })
})

describe('run now while I edit', () => {
  it('runs the files as they are on disk, even with unsaved changes', async () => {
    h = await harness((call) =>
      call.prompt.includes('SOURCE:slack') ? { text: 'slack data' } : { text: 'Fine.' }
    )
    await h.put('sources/slack/source.md', sourceMd({ title: 'Slack', prompt: 'SOURCE:slack' }))
    await h.putRoutine('peek', {
      title: 'Peek',
      description: 'x',
      schedule: SCHEDULE,
      steps: [
        { id: 'collect', type: 'source', sources: ['slack'] },
        { id: 'report', type: 'report' }
      ]
    })
    await h.repo.commitDefinitions('Add peek')
    await h.put(
      'sources/slack/source.md',
      sourceMd({ title: 'Slack', prompt: 'SOURCE:slack only my mentions' })
    )
    expect(await h.repo.editedRoutineIds()).toEqual(new Set(['peek']))

    const ref = await h.pipeline.startRun({ routineId: 'peek', trigger: 'manual' })

    expect((await h.settle(ref)).steps.collect.state).toBe('done')
    expect(callFor(h, 'SOURCE:slack').prompt).toContain('only my mentions')
  })
})

describe('scripts and parallel groups', () => {
  it('runs a group at the same time and gives scripts their inputs, folder and date', async () => {
    h = await harness(() => ({ text: 'Summary.' }))
    // Each script waits to see the other one start, which only works when they run together.
    const body = (me: string, other: string): string => `touch "$DAYBREAK_OUT/../${me}.started"
for i in 1 2 3 4 5 6 7 8 9 10; do [ -f "$DAYBREAK_OUT/../${other}.started" ] && break; sleep 0.2; done
[ -f "$DAYBREAK_OUT/../${other}.started" ] && echo "${me} saw ${other} on $DAYBREAK_DATE"`
    await putScript(h, 'routines/pair/left.sh', body('left', 'right'))
    await putScript(h, 'routines/pair/right.sh', body('right', 'left'))
    await putScript(
      h,
      'routines/pair/join.sh',
      `cat "$DAYBREAK_INPUTS/left/output.md" "$DAYBREAK_INPUTS/right/output.md" > "$DAYBREAK_OUT/output.md"`
    )
    await h.putRoutine('pair', {
      title: 'Pair',
      description: 'x',
      schedule: SCHEDULE,
      steps: [
        {
          parallel: [
            { id: 'left', type: 'script', run: 'left.sh' },
            { id: 'right', type: 'script', run: 'right.sh', write: true }
          ]
        },
        { id: 'join', type: 'script', run: 'join.sh', inputs: ['left', 'right'] },
        { id: 'report', type: 'report', show: ['join'] }
      ]
    })

    const ref = await h.pipeline.startRun({ routineId: 'pair', trigger: 'manual' })
    const file = await h.settle(ref)

    expect(file.steps.left.state).toBe('done')
    expect(file.steps.right.state).toBe('done')
    const run = await h.pipeline.get(ref)
    expect(run?.parallel).toEqual([['left', 'right']])
    expect(run?.report?.shown).toEqual([
      { stepId: 'join', text: 'left saw right on 2026-11-05\nright saw left on 2026-11-05\n' }
    ])
    expect(run?.report?.warnings).toEqual([
      'Step "right" can write, but did not say what it changed (no changes.json).'
    ])
  })

  it('fails a script that is not executable, without running it', async () => {
    h = await harness(() => ({ text: 'x' }))
    await h.put('routines/bad/go.sh', '#!/bin/sh\ntouch "$DAYBREAK_OUT/ran"\n')
    await h.putRoutine('bad', {
      title: 'Bad',
      description: 'x',
      schedule: SCHEDULE,
      steps: [
        { id: 'go', type: 'script', run: 'go.sh' },
        { id: 'report', type: 'report' }
      ]
    })
    const ref = await h.pipeline.startRun({ routineId: 'bad', trigger: 'manual' })
    const file = await h.settle(ref)

    expect(file.steps.go).toMatchObject({ state: 'failed', error: 'go.sh is not executable' })
  })

  it('fails a script that exits with an error, with its message', async () => {
    h = await harness(() => ({ text: 'x' }))
    await putScript(h, 'routines/bad/fail.sh', 'echo "no token" >&2; exit 3')
    await h.putRoutine('bad', {
      title: 'Bad',
      description: 'x',
      schedule: SCHEDULE,
      steps: [
        { id: 'go', type: 'script', run: 'fail.sh' },
        { id: 'report', type: 'report' }
      ]
    })
    const ref = await h.pipeline.startRun({ routineId: 'bad', trigger: 'manual' })
    const file = await h.settle(ref)

    expect(file.state).toBe('failed')
    expect(file.steps.go.error).toBe('fail.sh failed: no token')
    expect(file.steps.report.state).toBe('pending')
  })

  it('stops a script and what it started when it runs past its time limit', async () => {
    h = await harness(() => ({ text: 'x' }), { scriptTimeoutMs: 1000 })
    await putScript(h, 'routines/slow/slow.sh', 'sleep 30 | cat')
    await h.putRoutine('slow', {
      title: 'Slow',
      description: 'x',
      schedule: SCHEDULE,
      steps: [
        { id: 'go', type: 'script', run: 'slow.sh' },
        { id: 'report', type: 'report' }
      ]
    })
    const started = Date.now()
    const ref = await h.pipeline.startRun({ routineId: 'slow', trigger: 'manual' })
    const file = await h.settle(ref)

    expect(file.steps.go.error).toBe('slow.sh failed: stopped after 1 s')
    expect(Date.now() - started).toBeLessThan(10_000)
  })
})

describe('retro', () => {
  const proposal: Thing = {
    id: 'better-analyse',
    title: 'Shorter standups',
    summary: 'Ask for three bullets',
    status: 'info',
    blocks: [
      { id: 'new-text', type: 'markdown', text: 'TASK:analyse Three bullets only.', editable: true }
    ],
    apply: { file: 'analyse.md', fromBlock: 'new-text' }
  }

  it('adds the retro steps when due, and writes and commits what I approve', async () => {
    h = await harness(
      standupClaude({
        retro: {
          files: { 'things.json': JSON.stringify({ things: [proposal] }), 'output.md': 'Learned.' }
        }
      })
    )
    await addStandup(h, { retro: 'daily' })
    await h.repo.commitDefinitions('Add standup')

    // The first run gets a retro too. I dismiss it before the retro starts, so it is not counted.
    const first = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    expect((await h.settle(first)).retro).toBe(true)
    await h.pipeline.dismiss(first)

    h.clock.now = new Date('2026-11-06T08:00:00.000Z')
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'schedule' })
    let file = await h.settle(ref)
    expect(file.retro).toBe(true)
    expect(file.routineCommit).toMatch(/^[0-9a-f]{40}$/)
    await h.pipeline.approve(ref, 'approve', [note])
    file = await h.settle(ref)

    // The retro waits for Done, so it can read my "What could be better?" note.
    expect(file.steps.report.state).toBe('waiting')
    expect(file.steps.retro.state).toBe('pending')
    expect(h.calls.filter((c) => c.prompt.includes('# Retro'))).toHaveLength(0)

    await h.pipeline.done(ref, 'Shorter, please.')
    file = await h.settle(ref)
    expect(file.steps['retro-approve'].state).toBe('waiting')
    const retro = callFor(h, '# Retro')
    expect(retro.prompt).toContain(join(h.root, 'runs', ref.date, 'standup', ref.runId))
    expect(retro.prompt).toContain(join(h.root, 'runs', first.date, 'standup', first.runId))
    expect(retro.prompt).toContain('analyse.md')
    expect(h.flag(retro, '--permission-mode')).toBe('dontAsk')
    const run = await h.pipeline.get(ref)
    expect(run?.waitingStepId).toBe('retro-approve')
    expect(run?.things?.things.map((t) => t.id)).toEqual(['better-analyse'])
    expect(run?.report?.summary).toBe('Your standup went out.')
    expect(run?.feedback).toBe('Shorter, please.')

    // The apply target is the gate's own, whatever comes back from the screen.
    await h.pipeline.approve(ref, 'retro-approve', [
      { ...proposal, apply: { file: 'routine.md', fromBlock: 'new-text' } }
    ])
    file = await h.settle(ref)

    expect(file.state).toBe('done')
    expect(await readFile(join(h.root, 'routines/standup/analyse.md'), 'utf8')).toBe(
      'TASK:analyse Three bullets only.\n'
    )
    const log = execFileSync('git', ['log', '-1', '--format=%s', '--name-only'], {
      cwd: h.root,
      encoding: 'utf8'
    })
    expect(log).toContain('Retro: improve standup')
    expect(log).toContain('routines/standup/analyse.md')

    const third = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    expect((await h.settle(third)).retro).toBe(false)
  })
})

describe('a retro after a report I dismiss', () => {
  it('starts when I dismiss the report, with no note', async () => {
    h = await harness(
      standupClaude({
        retro: { files: { 'things.json': JSON.stringify({ things: [] }), 'output.md': 'Fine.' } }
      })
    )
    await addStandup(h, { retro: 'daily' })
    await h.repo.commitDefinitions('Add standup')
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(ref)
    await h.pipeline.approve(ref, 'approve', [note])
    expect((await h.settle(ref)).steps.retro.state).toBe('pending')

    await h.pipeline.dismiss(ref)
    const file = await h.settle(ref)

    expect(file.steps.report.state).toBe('skipped')
    expect(file.steps.retro.state).toBe('done')
    expect((await h.pipeline.get(ref))?.feedback).toBeUndefined()
  })
})

describe('the runs for a retro I start myself', () => {
  it('finds one run, or the runs of a period', async () => {
    h = await harness(standupClaude())
    await addStandup(h)
    const first = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(first)
    h.clock.now = new Date('2026-11-06T08:00:00.000Z')
    const second = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(second)
    const dir = (ref: RunRef): string => join(h.root, 'runs', ref.date, 'standup', ref.runId)

    expect(await h.pipeline.retroRuns('standup', { kind: 'run', run: first })).toEqual([
      { forDate: first.date, state: 'waiting', dir: dir(first) }
    ])
    const all = await h.pipeline.retroRuns('standup', {
      kind: 'period',
      from: first.date,
      to: '2026-11-06'
    })
    expect(all.map((run) => run.dir)).toEqual([dir(second), dir(first)])
    expect(
      await h.pipeline.retroRuns('standup', {
        kind: 'period',
        from: '2026-11-06',
        to: '2026-11-06'
      })
    ).toHaveLength(1)
  })
})

describe('recovery after a restart', () => {
  it('fails a step that was left running, and moves a run that stopped between steps on', async () => {
    h = await harness(standupClaude())
    await addStandup(h)
    const ref = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(ref)
    const runFile = join(h.root, 'runs', ref.date, 'standup', ref.runId, 'run.json')
    const saved = JSON.parse(await readFile(runFile, 'utf8'))
    saved.state = 'running'
    saved.steps.approve = { state: 'pending' }
    saved.steps.analyse = { state: 'running' }
    await h.put(runFile.slice(h.root.length + 1), JSON.stringify(saved))

    await h.pipeline.recoverRuns()
    const file = await h.settle(ref)

    expect(file.state).toBe('failed')
    expect(file.steps.analyse.error).toBe(
      'The app stopped while this step ran. Retry from this step.'
    )
  })

  it('does not tell about failures found at start-up', async () => {
    h = await harness(
      standupClaude({ analyse: { status: 'error', error: 'MCP server timed out' } })
    )
    await addStandup(h)
    const failedBefore = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(failedBefore)
    const interrupted = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(interrupted)
    const runFile = join(h.root, 'runs', interrupted.date, 'standup', interrupted.runId, 'run.json')
    const saved = JSON.parse(await readFile(runFile, 'utf8'))
    saved.state = 'running'
    saved.steps.analyse = { state: 'running' }
    await h.put(runFile.slice(h.root.length + 1), JSON.stringify(saved))
    h.failed.length = 0

    await h.pipeline.recoverRuns()

    expect((await h.settle(interrupted)).steps.analyse.error).toBe(
      'The app stopped while this step ran. Retry from this step.'
    )
    expect(h.failed).toEqual([])
  })
})

describe('routines by last run', () => {
  it('puts the routine with the newest run first, from the folder names alone', async () => {
    h = await harness(standupClaude())
    for (const folder of [
      '2026-11-08/bill/0700-aaaa',
      '2026-11-10/standup/0900-bbbb',
      '2026-11-10/journal/0800-cccc',
      '2026-11-10/journal/1300-dddd',
      '2026-11-09/standup/0900-eeee'
    ]) {
      await mkdir(join(h.root, 'runs', folder), { recursive: true })
    }

    expect(await h.pipeline.routinesByLastRun()).toEqual(['journal', 'standup', 'bill'])
  })
})

describe('covered days', () => {
  const at = (day: number): Date => new Date(2026, 10, day, 8, 0)
  const sourceCallsFor = (day: string): number =>
    h.calls.filter((c) => c.prompt.includes('SOURCE:github') && c.prompt.includes(`(${day})`))
      .length

  it('covers every day since the last approved run, and replaces the run that waits', async () => {
    h = await harness(standupClaude())
    await addStandup(h, { covers: 'sinceApproved', skipWeekends: true })

    // Mon 2 Nov: no approved run yet, so it covers the Friday before.
    h.clock.now = at(2)
    const monday = await h.pipeline.startRun({ routineId: 'standup', trigger: 'schedule' })
    expect((await h.settle(monday)).covers).toEqual(['2026-10-30'])
    expect(callFor(h, 'SOURCE:github').prompt).toContain(
      'Collect for Friday 30 October 2026 (2026-10-30), local time, from 00:00 to 24:00.'
    )
    // Approving nothing still says "I looked at these days".
    await h.pipeline.approve(monday, 'approve', [])
    await h.settle(monday)
    expect(await h.pipeline.coveredUntil('standup')).toBe('2026-10-30')

    // Tue 3 Nov: I'm off, so it waits at its gate.
    h.clock.now = at(3)
    const tuesday = await h.pipeline.startRun({ routineId: 'standup', trigger: 'schedule' })
    expect((await h.settle(tuesday)).covers).toEqual(['2026-11-02'])
    expect(await h.pipeline.replacedAtGate('standup')).toBe(1)

    // Wed 4 Nov: covers Monday and Tuesday, and replaces Tuesday's run.
    h.clock.now = at(4)
    const wednesday = await h.pipeline.startRun({ routineId: 'standup', trigger: 'schedule' })
    const file = await h.settle(wednesday)
    expect(file.covers).toEqual(['2026-11-02', '2026-11-03'])
    expect(file.steps.collect.state).toBe('done')
    const replaced = await h.settle(tuesday)
    expect(replaced.state).toBe('replaced')
    expect(replaced.replacedBy).toEqual(wednesday)
    expect(replaced.steps.approve.state).toBe('skipped')
    // Only Monday's report and Wednesday's gate wait for me.
    const waiting = (await h.pipeline.list({ states: ['waiting'] })).entries
    expect(waiting.map((run) => run.ref.runId).sort()).toEqual(
      [monday.runId, wednesday.runId].sort()
    )
    // Monday was saved by Tuesday's run, so only Tuesday is collected again.
    expect(sourceCallsFor('2026-11-02')).toBe(1)
    expect(sourceCallsFor('2026-11-03')).toBe(1)
    const prompt = await readFile(stepPath(h, wednesday, 'analyse', 'prompt.md'), 'utf8')
    expect(prompt).toContain('It covers 2 days: Monday 2 November 2026, Tuesday 3 November 2026.')
    expect(prompt).toContain(
      `  - Tuesday 3 November 2026: \`${stepPath(h, wednesday, 'collect', '2026-11-03/github.md')}\``
    )
    await expect(h.pipeline.retryFrom(tuesday, 'collect')).rejects.toThrow('replaced')

    // Dismissing does not move the bookmark; approving does.
    await h.pipeline.dismiss(wednesday)
    expect(await h.pipeline.coveredUntil('standup')).toBe('2026-10-30')
    h.clock.now = at(5)
    const thursday = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    expect((await h.settle(thursday)).covers).toEqual(['2026-11-02', '2026-11-03', '2026-11-04'])
    await h.pipeline.approve(thursday, 'approve', [note])
    await h.settle(thursday)
    expect(await h.pipeline.coveredUntil('standup')).toBe('2026-11-04')
  })

  it('never replaces a run that is past its gate', async () => {
    h = await harness(standupClaude())
    await addStandup(h, { covers: 'sinceApproved' })
    const first = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(first)
    await h.pipeline.approve(first, 'approve', [note])
    expect((await h.settle(first)).steps.report.state).toBe('waiting')

    const second = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(second)
    const kept = await h.settle(first)
    expect(kept.state).toBe('waiting')
    expect(kept.replacedBy).toBeUndefined()
  })

  it('does not replace runs of a routine that covers the day before', async () => {
    h = await harness(standupClaude())
    await addStandup(h)
    const first = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(first)
    const second = await h.pipeline.startRun({ routineId: 'standup', trigger: 'manual' })
    await h.settle(second)
    expect((await h.settle(first)).state).toBe('waiting')
    expect(await h.pipeline.replacedAtGate('standup')).toBe(0)
  })

  it('gives a now source the run day and the covered days, and keeps no day for it', async () => {
    h = await harness(() => ({ text: 'Fine.' }))
    await putScript(
      h,
      'sources/ci/run.sh',
      'echo "date=$DAYBREAK_DATE dates=$DAYBREAK_DATES arg=$1"'
    )
    await h.put(
      'sources/ci/source.md',
      sourceMd({ title: 'CI', prompt: '', kind: 'script', reuse: 'never' })
    )
    await h.putRoutine('ci', {
      title: 'CI',
      description: 'x',
      schedule: SCHEDULE,
      steps: [
        { id: 'collect', type: 'source', sources: ['ci'] },
        { id: 'report', type: 'report' }
      ]
    })
    const ref = await h.pipeline.startRun({ routineId: 'ci', trigger: 'manual' })
    await h.settle(ref)
    expect(await readFile(stepPath(h, ref, 'collect', 'ci.md'), 'utf8')).toBe(
      'date=2026-11-05 dates=2026-11-04 arg=2026-11-05\n'
    )
    expect(await h.repo.readData('2026-11-04', 'ci')).toBeUndefined()
  })

  it('gives a day script source the day it collects', async () => {
    h = await harness(() => ({ text: 'Fine.' }))
    await putScript(
      h,
      'sources/git/run.sh',
      'echo "date=$DAYBREAK_DATE period=$DAYBREAK_PERIOD arg=$1"'
    )
    await h.put(
      'sources/git/source.md',
      sourceMd({ title: 'Git', prompt: '', kind: 'script', reuse: 'period' })
    )
    await h.putRoutine('git', {
      title: 'Git',
      description: 'x',
      schedule: SCHEDULE,
      steps: [
        { id: 'collect', type: 'source', sources: ['git'] },
        { id: 'report', type: 'report' }
      ]
    })
    const ref = await h.pipeline.startRun({ routineId: 'git', trigger: 'manual' })
    await h.settle(ref)
    const text = 'date=2026-11-04 period=2026-11-04 arg=2026-11-04\n'
    expect(await readFile(stepPath(h, ref, 'collect', '2026-11-04/git.md'), 'utf8')).toBe(text)
    expect(await h.repo.readData('2026-11-04', 'git')).toBe(text)
  })
})
