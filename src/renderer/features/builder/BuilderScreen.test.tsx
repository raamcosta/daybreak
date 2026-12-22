import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BuilderDefinitions,
  BuilderEvent,
  BuilderSubmitRequest,
  BuilderSubmitResult
} from '@shared/builder'
import { RoutineDefinition, SourceDefinition } from '@shared/pipeline'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { BuilderScreen } from './BuilderScreen'
import { emptyChat, reduceChat } from './chatState'

const SESSION = 'session-1'

const source = (id: string, title: string): BuilderDefinitions['sources']['entries'][number] => ({
  id,
  definition: SourceDefinition.parse({
    title,
    description: `${title} activity`,
    period: 'day',
    tools: []
  }),
  dir: `/routines/sources/${id}`,
  hash: `${id}-1`
})

const standup = RoutineDefinition.parse({
  title: 'Standup',
  description: 'Posts my standup.',
  schedule: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '09:00' },
  model: 'opus',
  herdrTab: 'standup',
  retro: 'weekly',
  steps: [
    {
      parallel: [
        { id: 'activity', type: 'source', sources: ['github'] },
        { id: 'count', type: 'script', run: 'count.sh', ask: 'Count my PRs.' }
      ]
    },
    {
      id: 'draft',
      type: 'agent',
      prompt: 'draft.md',
      inputs: ['activity', 'count'],
      ask: 'Write my standup.'
    },
    { id: 'approve', type: 'human', kind: 'approve', inputs: ['draft'] },
    {
      id: 'post',
      type: 'agent',
      prompt: 'post.md',
      write: true,
      mode: 'interactive',
      browser: 'chrome',
      inputs: ['approve']
    },
    { id: 'report', type: 'report', show: ['draft'], focus: 'Where it was posted.' }
  ]
})

let fake: FakeDaybreak
let submit: BuilderSubmitResult

beforeEach(() => {
  submit = { outcome: 'saved', committed: true, message: 'Update routine standup' }
  fake = installFakeDaybreak({
    'builder:definitions': () => ({
      routines: {
        entries: [
          {
            id: 'standup',
            definition: standup,
            dir: '/routines/routines/standup',
            hash: 'standup-1'
          }
        ],
        errors: [{ id: 'old', dir: '/routines/routines/old', error: 'steps: expected array' }]
      },
      sources: { entries: [source('github', 'GitHub'), source('slack', 'Slack')], errors: [] },
      unsaved: []
    }),
    'builder:submit': () => {
      if (submit.outcome === 'chat') {
        // The first events arrive before submit answers.
        fake.emit('builder:event', {
          sessionId: SESSION,
          event: { type: 'user', text: 'Build the routine morning:\n- Step `draft` is new' }
        })
      }
      return submit
    },
    'builder:send': () => undefined,
    'builder:save': () => ({ committed: true, message: 'Add routine morning' }),
    'builder:cancel': () => undefined,
    'terminal:open': () => ({ ok: true }) as never
  })
})

function emit(...events: BuilderEvent[]): void {
  for (const event of events) fake.emit('builder:event', { sessionId: SESSION, event })
}

async function renderScreen(routineId?: string): Promise<{ onDone: ReturnType<typeof vi.fn> }> {
  const onDone = vi.fn()
  render(<BuilderScreen target={{ kind: 'routine', id: routineId }} onDone={onDone} />)
  await screen.findByRole('region', { name: 'Routine' })
  return { onDone }
}

function type(label: string, value: string, scope: HTMLElement = document.body): void {
  fireEvent.change(within(scope).getByLabelText(label), { target: { value } })
}

function graph(): HTMLElement {
  return screen.getByRole('list', { name: 'Step graph' })
}

/** Clicks the step in the graph, so its fields show. */
function step(name: string): HTMLElement {
  fireEvent.click(within(graph()).getByRole('button', { name }))
  return screen.getByRole('region', { name: `Step ${name}` })
}

function report(): HTMLElement {
  fireEvent.click(within(graph()).getByRole('button', { name: 'report' }))
  return screen.getByRole('region', { name: 'Report step' })
}

/** Adds a step before the report with the + above it, and names it. The step shows at once. */
function addStep(label: string, name: string, current: string): HTMLElement {
  const before = /^Add a step before report/
  if (!within(graph()).queryByRole('group', { name: before })) {
    fireEvent.click(within(graph()).getAllByRole('button', { name: before }).at(-1)!)
  }
  const choices = within(graph()).getByRole('group', { name: before })
  fireEvent.click(within(choices).getByRole('button', { name: label }))
  type('Short name', name, screen.getByRole('region', { name: `Step ${current}` }))
  return screen.getByRole('region', { name: `Step ${name}` })
}

function graphNames(): string[] {
  return within(graph())
    .getAllByRole('button')
    .filter((node) => node.hasAttribute('aria-pressed'))
    .map((node) => node.getAttribute('aria-label') ?? '')
}

function lastSubmit(): BuilderSubmitRequest {
  return fake.calls('builder:submit').at(-1) as BuilderSubmitRequest
}

/** A morning routine: GitHub data, a draft, a gate, a post to Slack that can write, the report. */
async function fillMorning(): Promise<void> {
  await renderScreen()
  type('Title', 'Morning')
  type('Description', 'Drafts and posts my standup.')
  type('Time', '09:15')

  const data = addStep('Source', 'activity', 'data')
  fireEvent.click(within(data).getByRole('checkbox', { name: /GitHub/ }))
  type('Ask', 'What I did yesterday.', data)

  const draft = addStep('Agent', 'draft', 'agent')
  expect(within(draft).getByRole('checkbox', { name: 'activity' })).toBeChecked()
  expect(within(draft).getByLabelText('Prompt file')).toHaveValue('draft.md')
  type('Ask', 'Write my standup in three bullets.', draft)

  addStep('Approve gate', 'approve', 'approve')

  const post = addStep('Agent', 'post', 'agent')
  fireEvent.click(within(post).getByRole('checkbox', { name: /Can write/ }))
  type('Mode', 'interactive', post)
  fireEvent.click(within(post).getByRole('checkbox', { name: /Use Chrome/ }))
  type('Ask', 'Post it in #team.', post)

  const end = report()
  type('Focus', 'Where it was posted.', end)
  fireEvent.click(within(end).getByRole('checkbox', { name: 'draft' }))
}

describe('routine form', () => {
  it('makes a new routine and opens the chat with what to build', async () => {
    await fillMorning()
    expect(screen.getByLabelText('Routine id')).toHaveValue('morning')
    expect(screen.getByRole('region', { name: 'Problems' })).toHaveTextContent('No problems.')

    submit = {
      outcome: 'chat',
      sessionId: SESSION,
      cwd: '/Users/me/routines',
      tasks: [{ stepId: 'draft', reason: 'new', file: 'draft.md', text: 'Step `draft` is new' }]
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const log = await screen.findByRole('log', { name: 'Builder chat' })
    expect(log).toHaveTextContent('Build the routine morning: - Step `draft` is new')
    expect(lastSubmit()).toEqual({
      routineId: 'morning',
      isNew: true,
      askClaude: false,
      sessionId: undefined,
      definition: {
        title: 'Morning',
        description: 'Drafts and posts my standup.',
        schedule: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], time: '09:15' },
        missedRuns: 'latest',
        covers: 'dayBefore',
        skipWeekends: false,
        retro: 'off',
        paused: false,
        steps: [
          {
            id: 'activity',
            type: 'source',
            sources: ['github'],
            inputs: [],
            ask: 'What I did yesterday.'
          },
          {
            id: 'draft',
            type: 'agent',
            prompt: 'draft.md',
            tools: [],
            write: false,
            mode: 'headless',
            inputs: ['activity'],
            ask: 'Write my standup in three bullets.'
          },
          { id: 'approve', type: 'human', kind: 'approve', inputs: ['draft'] },
          {
            id: 'post',
            type: 'agent',
            prompt: 'post.md',
            tools: [],
            write: true,
            mode: 'interactive',
            browser: 'chrome',
            inputs: ['approve'],
            ask: 'Post it in #team.'
          },
          {
            id: 'report',
            type: 'report',
            inputs: [],
            show: ['draft'],
            focus: 'Where it was posted.'
          }
        ]
      }
    })
    expect(RoutineDefinition.safeParse(lastSubmit().definition).success).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Form' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ask Claude anyway' }))
    await waitFor(() => expect(lastSubmit()).toMatchObject({ isNew: false, askClaude: true }))
    expect(lastSubmit().sessionId).toBe(SESSION)
  })

  it('fills in the form from an existing routine', async () => {
    await renderScreen('standup')

    expect(screen.getByRole('heading', { name: 'Edit standup' })).toBeInTheDocument()
    expect(screen.getByLabelText('Title')).toHaveValue('Standup')
    expect(screen.getByLabelText('Routine id')).toHaveAttribute('readonly')
    expect(screen.getByLabelText('Repeats')).toHaveValue('workdays')
    expect(screen.getByLabelText('Time')).toHaveValue('09:00')
    expect(screen.getByLabelText('Default model')).toHaveValue('opus')
    expect(screen.getByLabelText('herdr tab')).toHaveValue('standup')
    expect(screen.getByLabelText('Retro')).toHaveValue('weekly')

    expect(graphNames()).toEqual(['activity', 'count', 'draft', 'approve', 'post', 'report'])
    const together = within(graph()).getByRole('group', {
      name: 'Run at the same time: activity, count'
    })
    expect(within(together).getAllByRole('button')).toHaveLength(2)
    // The first step shows first, inside its group's controls.
    const group = screen.getByRole('region', { name: 'Parallel group 1' })
    expect(within(group).getByRole('region', { name: 'Step activity' })).toBeInTheDocument()
    expect(within(step('count')).getByLabelText('Script file')).toHaveValue('count.sh')
    expect(within(step('count')).getByLabelText('Ask')).toHaveValue('Count my PRs.')
    expect(within(step('draft')).getByRole('checkbox', { name: 'count' })).toBeChecked()
    // The steps that draft reads are marked in the graph.
    expect(within(graph()).getByRole('button', { name: 'count' })).toHaveAccessibleDescription(
      'count.sh. The selected step reads it.'
    )
    expect(within(graph()).getByRole('button', { name: 'draft' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(within(step('approve')).getByLabelText('Type')).toHaveValue('human')
    expect(within(step('post')).getByRole('checkbox', { name: /Can write/ })).toBeChecked()
    expect(within(step('post')).getByRole('checkbox', { name: /Use Chrome/ })).toBeChecked()
    const end = report()
    expect(within(end).getByLabelText('Focus')).toHaveValue('Where it was posted.')
    expect(within(end).getByRole('checkbox', { name: 'draft' })).toBeChecked()
    expect(within(end).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument()
  })

  it('saves a schedule change with no chat', async () => {
    await renderScreen('standup')
    type('Repeats', 'weekly')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tue' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Thu' }))

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Saved')
    expect(lastSubmit()).toMatchObject({ routineId: 'standup', isNew: false, askClaude: false })
    expect(lastSubmit().definition.schedule).toEqual({ days: ['mon', 'wed', 'fri'], time: '09:00' })
    expect(lastSubmit().definition.steps).toEqual(standup.steps)
    expect(screen.queryByRole('log')).not.toBeInTheDocument()
  })

  it('switches to a monthly schedule, keeps the time, and back to weekly with my days', async () => {
    await renderScreen('standup')
    type('Repeats', 'weekly')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tue' }))
    type('Repeats', 'monthly')

    expect(screen.queryByRole('checkbox', { name: 'Mon' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Time')).toHaveValue('09:00')
    expect(screen.getByText(/runs on its last day instead/)).toBeInTheDocument()
    const days = screen.getByRole('group', { name: 'Days of the month' })
    expect(within(days).getAllByRole('button')).toHaveLength(31)
    // A new monthly schedule starts on the 1st.
    expect(within(days).getByRole('button', { name: 'Day 1' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    fireEvent.click(within(days).getByRole('button', { name: 'Day 1' }))
    expect(await screen.findByText('Pick at least one day of the month.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    fireEvent.click(within(days).getByRole('button', { name: 'Day 31' }))
    fireEvent.click(within(days).getByRole('button', { name: 'Day 15' }))

    type('Repeats', 'weekly')
    expect(screen.queryByRole('group', { name: 'Days of the month' })).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Tue' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Wed' })).toBeChecked()
    expect(screen.getByLabelText('Time')).toHaveValue('09:00')
    type('Repeats', 'monthly')

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved')
    expect(lastSubmit().definition.schedule).toEqual({ monthDays: [15, 31], time: '09:00' })
    expect(lastSubmit().askClaude).toBe(false)
  })

  it('fills in a monthly schedule from an existing routine', async () => {
    const invoices = RoutineDefinition.parse({
      ...standup,
      title: 'Invoices',
      schedule: { monthDays: [5], time: '08:30' }
    })
    fake.answer('builder:definitions', () => ({
      routines: {
        entries: [
          { id: 'invoices', definition: invoices, dir: '/routines/routines/invoices', hash: 'i-1' }
        ],
        errors: []
      },
      sources: { entries: [source('github', 'GitHub')], errors: [] },
      unsaved: []
    }))
    await renderScreen('invoices')

    expect(screen.getByLabelText('Repeats')).toHaveValue('monthly')
    expect(screen.getByLabelText('Time')).toHaveValue('08:30')
    const days = screen.getByRole('group', { name: 'Days of the month' })
    const pressed = within(days)
      .getAllByRole('button')
      .filter((day) => day.getAttribute('aria-pressed') === 'true')
    expect(pressed.map((day) => day.textContent)).toEqual(['5'])

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved')
    expect(lastSubmit().definition).toEqual(invoices)
  })

  it('groups steps to run at the same time, and splits them again', async () => {
    await renderScreen()
    type('Title', 'Data')
    type('Description', 'Gets data.')
    const github = addStep('Source', 'github', 'data')
    fireEvent.click(within(github).getByRole('checkbox', { name: /GitHub/ }))
    const slack = addStep('Source', 'slack', 'data')
    fireEvent.click(within(slack).getByRole('checkbox', { name: /Slack/ }))
    expect(within(slack).getByRole('checkbox', { name: 'github' })).toBeChecked()
    addStep('Agent', 'sum-up', 'agent')

    fireEvent.click(
      within(step('github')).getByRole('button', {
        name: 'Run github at the same time as the next step'
      })
    )
    expect(
      within(graph()).getByRole('group', { name: 'Run at the same time: github, slack' })
    ).toBeInTheDocument()
    expect(within(step('slack')).queryByRole('checkbox', { name: 'github' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Problems' })).toHaveTextContent('No problems.')

    fireEvent.click(within(step('sum-up')).getByRole('checkbox', { name: 'github' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(fake.calls('builder:submit')).toHaveLength(1))
    expect(lastSubmit().definition.steps.slice(0, 2)).toEqual([
      {
        parallel: [
          { id: 'github', type: 'source', sources: ['github'], inputs: [] },
          { id: 'slack', type: 'source', sources: ['slack'], inputs: [] }
        ]
      },
      expect.objectContaining({ id: 'sum-up', inputs: ['github', 'slack'] })
    ])

    step('github')
    const group = screen.getByRole('region', { name: 'Parallel group 1' })
    fireEvent.click(within(group).getByRole('button', { name: 'Split the group' }))
    expect(screen.queryByRole('region', { name: /Parallel group/ })).not.toBeInTheDocument()
    expect(within(graph()).queryByRole('group')).not.toBeInTheDocument()
    expect(step('slack')).toBeInTheDocument()
  })

  it('shows the problems next to the form and blocks Save until they are fixed', async () => {
    await renderScreen()
    const problems = screen.getByRole('region', { name: 'Problems' })
    expect(problems).toHaveTextContent('Give the routine a title.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    type('Title', 'Twice')
    type('Description', 'Two steps with one name.')
    addStep('Agent', 'retro', 'agent')
    addStep('Script', 'check', 'script')
    type('Short name', 'retro', step('check'))
    expect(problems).toHaveTextContent('Step id "retro" is kept for the app.')
    expect(problems).toHaveTextContent('Two steps have the id "retro".')
    expect(screen.getByRole('button', { name: 'Ask Claude anyway' })).toBeDisabled()

    const [first, second] = within(graph()).getAllByRole('button', { name: 'retro' })
    fireEvent.click(first)
    type('Short name', 'draft', screen.getByRole('region', { name: 'Step retro' }))
    fireEvent.click(second)
    type('Short name', 'check', screen.getByRole('region', { name: 'Step retro' }))
    expect(problems).toHaveTextContent('No problems.')

    submit = { outcome: 'problems', problems: ['Step "data" reads an unknown source: jira.'] }
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await within(problems).findByText(/unknown source: jira/)).toBeInTheDocument()
  })

  it('moves and removes steps, and keeps inputs only to earlier steps', async () => {
    await renderScreen()
    addStep('Agent', 'one', 'agent')
    addStep('Agent', 'two', 'agent')
    expect(within(step('two')).getByRole('checkbox', { name: 'one' })).toBeChecked()

    fireEvent.click(within(step('two')).getByRole('button', { name: 'Move two up' }))
    expect(graphNames()).toEqual(['two', 'one', 'report'])
    expect(within(step('two')).getByText('No earlier steps.')).toBeInTheDocument()

    fireEvent.click(within(step('one')).getByRole('button', { name: 'Remove one' }))
    expect(graphNames()).toEqual(['two', 'report'])
    // The removed step's fields go, and the first step shows instead.
    expect(screen.getByRole('region', { name: 'Step two' })).toBeInTheDocument()
  })

  it('adds a step between two steps with the + on the line between them', async () => {
    await renderScreen()
    addStep('Agent', 'one', 'agent')
    addStep('Agent', 'two', 'agent')

    fireEvent.click(within(graph()).getByRole('button', { name: 'Add a step before two' }))
    const choices = within(graph()).getByRole('group', { name: 'Add a step before two' })
    fireEvent.click(within(choices).getByRole('button', { name: 'Script' }))

    expect(graphNames()).toEqual(['one', 'script', 'two', 'report'])
    // The new step shows at once and reads the step before it. The next step keeps its inputs.
    const script = screen.getByRole('region', { name: 'Step script' })
    expect(within(script).getByRole('checkbox', { name: 'one' })).toBeChecked()
    expect(within(step('two')).getByRole('checkbox', { name: 'one' })).toBeChecked()
    expect(within(step('two')).getByRole('checkbox', { name: 'script' })).not.toBeChecked()
  })

  it('shows the step choices at once for a routine with no steps', async () => {
    await renderScreen()

    const choices = within(graph()).getByRole('group', { name: 'Add a step before report' })
    expect(
      within(choices)
        .getAllByRole('button')
        .map((b) => b.textContent)
    ).toEqual(['Source', 'Agent', 'Script', 'Approve gate', ''])
    // The routine's own fields come first, so the choices do not take the focus.
    expect(within(choices).getByRole('button', { name: 'Source' })).not.toHaveFocus()
  })

  it('closes the step choices with Escape, and adds nothing', async () => {
    await renderScreen()
    addStep('Agent', 'one', 'agent')

    fireEvent.click(within(graph()).getByRole('button', { name: 'Add a step before report' }))
    const choices = within(graph()).getByRole('group', { name: 'Add a step before report' })
    fireEvent.keyDown(within(choices).getByRole('button', { name: 'Source' }), { key: 'Escape' })

    expect(within(graph()).queryByRole('group', { name: /Add a step/ })).not.toBeInTheDocument()
    expect(graphNames()).toEqual(['one', 'report'])
  })

  it('opens a routine that cannot be read under its own id', async () => {
    await renderScreen('old')
    expect(screen.getByRole('alert')).toHaveTextContent("Its routine.md can't be read")
    expect(screen.getByLabelText('Routine id')).toHaveValue('old')
  })
})

describe('builder chat', () => {
  async function openChat(): Promise<{ onDone: ReturnType<typeof vi.fn> }> {
    const result = await renderScreen('standup')
    submit = { outcome: 'chat', sessionId: SESSION, cwd: '/Users/me/routines', tasks: [] }
    fireEvent.click(screen.getByRole('button', { name: 'Ask Claude anyway' }))
    await screen.findByRole('log', { name: 'Builder chat' })
    return result
  }

  it('streams the answer with numbered questions and collapses tools', async () => {
    await openChat()
    emit(
      { type: 'turn-start' },
      { type: 'tool', id: 't1', name: 'Read', detail: 'CATALOG.md' },
      { type: 'tool', id: 't2', name: 'Glob', detail: 'sources/*' }
    )
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    const toolLine = screen.getByRole('button', { name: /2 tool calls: Read, Glob/ })
    expect(screen.queryByText('CATALOG.md')).not.toBeInTheDocument()
    fireEvent.click(toolLine)
    expect(screen.getByText('CATALOG.md')).toBeInTheDocument()

    emit(
      { type: 'tool-result', id: 't1', isError: false },
      {
        type: 'text',
        text: '**Round 1**\n\n1. One bullet or three?\n   Recommended: three.'
      },
      { type: 'turn-end', status: 'success', claudeSessionId: 'claude-1' }
    )
    const log = screen.getByRole('log', { name: 'Builder chat' })
    expect(within(log).getByText(/One bullet or three\?/)).toBeInTheDocument()
    const questions = within(log)
      .getAllByRole('list')
      .find((list) => list.tagName === 'OL')
    expect(questions?.querySelector('li br')).not.toBeNull()
  })

  it('sends on Enter, keeps Shift+Enter as a new line, and stops a running turn', async () => {
    await openChat()
    const box = screen.getByRole('textbox', { name: 'Message the builder' })
    fireEvent.change(box, { target: { value: '1 yes' } })
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(fake.calls('builder:send')).toEqual([])

    fireEvent.keyDown(box, { key: 'Enter' })
    expect(fake.calls('builder:send')).toEqual([{ sessionId: SESSION, text: '1 yes' }])
    expect(box).toHaveValue('')

    emit({ type: 'user', text: '1 yes' }, { type: 'turn-start' })
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(fake.calls('builder:cancel')).toEqual([SESSION])
  })

  it('shows validation problems and blocks Save until they are fixed', async () => {
    await openChat()
    emit({
      type: 'validation',
      changes: [{ kind: 'routine', id: 'standup', state: 'changed' }],
      problems: [{ kind: 'routine', id: 'standup', message: 'step draft: draft.md is missing' }]
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'routines/standup: step draft: draft.md is missing'
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    emit({
      type: 'validation',
      changes: [{ kind: 'routine', id: 'standup', state: 'changed' }],
      problems: []
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(fake.calls('builder:save')).toEqual([SESSION])
  })

  it('opens the same Claude session in the terminal', async () => {
    await openChat()
    emit(
      { type: 'turn-start' },
      { type: 'turn-end', status: 'success', claudeSessionId: 'claude-1' }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open in terminal' }))
    expect(fake.calls('terminal:open')).toEqual([
      { kind: 'builder', cwd: '/Users/me/routines', sessionId: 'claude-1' }
    ])
  })

  it('closes, stopping a running turn', async () => {
    const { onDone } = await openChat()
    emit({ type: 'turn-start' })
    fireEvent.click(screen.getByRole('button', { name: 'Close the builder' }))
    expect(fake.calls('builder:cancel')).toEqual([SESSION])
    expect(onDone).toHaveBeenCalled()
  })
})

describe('chat state', () => {
  it('turns a failed turn into an error on the assistant message', () => {
    const state = [
      { type: 'turn-start' },
      { type: 'text', text: 'Hi' },
      { type: 'turn-end', status: 'usage-limit', error: 'Limit reached' }
    ].reduce((s, e) => reduceChat(s, e as BuilderEvent), emptyChat)
    expect(state.busy).toBe(false)
    expect(state.messages).toEqual([
      {
        kind: 'assistant',
        id: '0',
        parts: [{ type: 'text', text: 'Hi' }],
        status: 'error',
        error: 'Limit reached'
      }
    ])
  })
})
