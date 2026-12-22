import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BuilderDefinitions,
  BuilderSubmitResult,
  BuilderSubmitSourceRequest,
  BuilderWriteDraftRequest,
  RoutineEntry,
  SourceEntry
} from '@shared/builder'
import { RoutineDefinition, SourceDefinition } from '@shared/pipeline'
import type { BuilderOpen } from '@renderer/app/navigation'
import { installFakeDaybreak, type FakeDaybreak } from '@renderer/test/fakeDaybreak'
import { BuilderScreen } from './BuilderScreen'

const SESSION = 'session-1'

/** Stands in for main's hash of the file: it changes when the content does. */
function contentHash(definition: unknown): string {
  return JSON.stringify(definition)
}

function source(id: string, title: string, extra: Partial<SourceDefinition> = {}): SourceEntry {
  const definition = SourceDefinition.parse({
    title,
    description: `${title} activity`,
    tools: [],
    ...extra
  })
  return { id, definition, dir: `/routines/sources/${id}`, hash: contentHash(definition) }
}

function routine(id: string, definition: RoutineDefinition): RoutineEntry {
  return { id, definition, dir: `/routines/routines/${id}`, hash: contentHash(definition) }
}

const standup = routine(
  'standup',
  RoutineDefinition.parse({
    title: 'Standup',
    description: 'Posts my standup.',
    schedule: { days: ['mon'], time: '09:00' },
    steps: [
      { id: 'activity', type: 'source', sources: ['github'] },
      { id: 'report', type: 'report' }
    ]
  })
)

let fake: FakeDaybreak
let definitions: BuilderDefinitions
let submit: BuilderSubmitResult

beforeEach(() => {
  definitions = {
    routines: { entries: [standup], errors: [] },
    sources: {
      entries: [
        source('github', 'GitHub', {
          reuse: 'period',
          model: 'haiku',
          tools: ['mcp__github__search'],
          ask: 'My PRs.'
        })
      ],
      errors: []
    },
    unsaved: []
  }
  submit = { outcome: 'saved', committed: true, message: 'Update source github' }
  fake = installFakeDaybreak({
    'builder:definitions': () => definitions,
    'builder:submitSource': () => submit,
    'builder:submit': () => submit,
    'builder:writeDraft': (request) => ({
      outcome: 'written',
      hash: contentHash(request.definition)
    }),
    'builder:discard': () => ({ outcome: 'restored' }),
    'builder:cancel': () => undefined
  })
})

async function renderBuilder(target: BuilderOpen): Promise<{ onDone: ReturnType<typeof vi.fn> }> {
  const onDone = vi.fn()
  render(<BuilderScreen target={target} onDone={onDone} />)
  await screen.findByRole('region', { name: target.kind === 'source' ? 'Source' : 'Routine' })
  return { onDone }
}

function type(label: string, value: string, scope: HTMLElement = document.body): void {
  fireEvent.change(within(scope).getByLabelText(label), { target: { value } })
}

function problems(): HTMLElement {
  return screen.getByRole('region', { name: 'Problems' })
}

function drafts(): BuilderWriteDraftRequest[] {
  return fake.calls('builder:writeDraft') as BuilderWriteDraftRequest[]
}

/** Longer than the form waits before it writes. */
function pause(): Promise<void> {
  return new Promise((done) => setTimeout(done, 800))
}

function lastSubmit(): BuilderSubmitSourceRequest {
  return fake.calls('builder:submitSource').at(-1) as BuilderSubmitSourceRequest
}

describe('source form', () => {
  it('makes a new source and opens the chat with what to build', async () => {
    await renderBuilder({ kind: 'source' })
    expect(screen.getByRole('heading', { name: 'New source' })).toBeInTheDocument()
    expect(problems()).toHaveTextContent('Give the source a title.')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    type('Title', 'Slack mentions')
    type('Description', 'Messages that mention me.')
    fireEvent.click(screen.getByRole('radio', { name: /What is true now/ }))
    type('Model', 'sonnet')
    type('Read tools', 'mcp__slack__search, mcp__slack__read')
    type('Ask', 'Every Slack message that mentions me.')
    expect(screen.getByLabelText('Source id')).toHaveValue('slack-mentions')
    expect(screen.getByRole('radio', { name: /One day/ })).toHaveAccessibleName(
      /Collects the day a routine asks for/
    )
    expect(problems()).toHaveTextContent('No problems.')

    submit = {
      outcome: 'chat',
      sessionId: SESSION,
      cwd: '/Users/me/routines',
      tasks: [{ reason: 'new', file: 'source.md', text: 'Source `slack-mentions` is new' }]
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fake.emit('builder:event', {
      sessionId: SESSION,
      event: { type: 'user', text: 'Build the source slack-mentions' }
    })

    const log = await screen.findByRole('log', { name: 'Builder chat' })
    expect(log).toHaveTextContent('Build the source slack-mentions')
    expect(lastSubmit()).toEqual({
      sourceId: 'slack-mentions',
      isNew: true,
      askClaude: false,
      sessionId: undefined,
      definition: {
        title: 'Slack mentions',
        description: 'Messages that mention me.',
        reuse: 'never',
        kind: 'prompt',
        model: 'sonnet',
        tools: ['mcp__slack__search', 'mcp__slack__read'],
        ask: 'Every Slack message that mentions me.'
      }
    })
    expect(SourceDefinition.safeParse(lastSubmit().definition).success).toBe(true)
    expect(screen.getByRole('heading', { name: 'Edit slack-mentions' })).toBeInTheDocument()
  })

  it('says when a new id is taken', async () => {
    await renderBuilder({ kind: 'source' })
    type('Title', 'GitHub')
    type('Description', 'x')
    expect(problems()).toHaveTextContent('A source with the id "github" already exists.')
    type('Source id', 'github-2')
    expect(problems()).toHaveTextContent('No problems.')
  })

  it('fills in the form from a source, and saves a change of what it collects with no chat', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })

    expect(screen.getByRole('heading', { name: 'Edit github' })).toBeInTheDocument()
    expect(screen.getByLabelText('Title')).toHaveValue('GitHub')
    expect(screen.getByLabelText('Source id')).toHaveAttribute('readonly')
    expect(screen.getByRole('radio', { name: /One day/ })).toBeChecked()
    expect(screen.getByLabelText('Model')).toHaveValue('haiku')
    expect(screen.getByLabelText('Read tools')).toHaveValue('mcp__github__search')
    expect(screen.getByLabelText('Ask')).toHaveValue('My PRs.')

    fireEvent.click(screen.getByRole('radio', { name: /What is true now/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Saved')
    expect(lastSubmit()).toMatchObject({
      sourceId: 'github',
      isNew: false,
      definition: { reuse: 'never' }
    })
  })

  it('hides the model and tools for a script source, and sends none', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    fireEvent.click(screen.getByRole('radio', { name: /Script/ }))

    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Read tools')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(lastSubmit().definition).toMatchObject({ kind: 'script', tools: [], model: undefined })
    )
  })
})

describe('reloading the lists', () => {
  it('shows a new source in the routine form without losing my edits', async () => {
    await renderBuilder({ kind: 'routine', id: 'standup' })
    type('Title', 'Morning standup')
    const activity = screen.getByRole('region', { name: 'Step activity' })
    expect(within(activity).queryByRole('checkbox', { name: /Slack/ })).not.toBeInTheDocument()

    definitions = {
      ...definitions,
      sources: {
        ...definitions.sources,
        entries: [...definitions.sources.entries, source('slack', 'Slack')]
      }
    }
    fake.emit('builder:definitionsChanged', {})

    expect(await within(activity).findByRole('checkbox', { name: /Slack/ })).not.toBeChecked()
    expect(screen.getByLabelText('Title')).toHaveValue('Morning standup')
    expect(within(activity).getByRole('checkbox', { name: /GitHub/ })).toBeChecked()
  })

  it('says to make sources on the Sources tab when there are none', async () => {
    definitions = { ...definitions, sources: { entries: [], errors: [] } }
    await renderBuilder({ kind: 'routine', id: 'standup' })
    expect(screen.getByText('No sources yet. Make one on the Sources tab.')).toBeInTheDocument()
  })
})

describe('discarding changes', () => {
  it('asks first, then puts the files back and reads the form again', async () => {
    definitions = { ...definitions, unsaved: [{ kind: 'source', id: 'github', state: 'changed' }] }
    await renderBuilder({ kind: 'source', id: 'github' })
    type('Title', 'Typed but not saved')

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    const dialog = await screen.findByRole('dialog', { name: 'Discard your changes?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep them' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(fake.calls('builder:discard')).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard changes' })
    )

    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('GitHub'))
    expect(fake.calls('builder:discard')).toEqual([
      { target: { kind: 'source', id: 'github' }, sessionId: undefined }
    ])
  })

  it('says plainly that a draft is deleted, and closes the builder', async () => {
    definitions = { ...definitions, unsaved: [{ kind: 'routine', id: 'standup', state: 'new' }] }
    fake.answer('builder:discard', () => ({ outcome: 'deleted' }))
    const { onDone } = await renderBuilder({ kind: 'routine', id: 'standup' })

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete this draft?' })
    expect(dialog).toHaveTextContent('deletes its folder and every file in it')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete the draft' }))

    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  it('has nothing to discard when there are no unsaved changes', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument()
  })
})

describe('when the file changes outside the form', () => {
  /** Main read the files again after the chat (or another app) changed one. */
  function changeOnDisk(patch: Partial<BuilderDefinitions>): void {
    definitions = { ...definitions, ...patch }
    fake.emit('builder:definitionsChanged', {})
  }

  const chatTools = [
    'mcp__plugin_slack_slack__slack_search_public_and_private',
    'mcp__plugin_slack_slack__slack_read_thread'
  ]

  it('shows the new values of source.md when I have no edits', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    expect(screen.getByLabelText('Read tools')).toHaveValue('mcp__github__search')

    changeOnDisk({
      sources: {
        entries: [
          source('github', 'GitHub', { reuse: 'period', model: 'haiku', tools: chatTools })
        ],
        errors: []
      }
    })

    await waitFor(() =>
      expect(screen.getByLabelText('Read tools')).toHaveValue(chatTools.join(', '))
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(lastSubmit().definition.tools).toEqual(chatTools))
  })

  it('reads source.md again when I open the Form tab', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    submit = { outcome: 'chat', sessionId: SESSION, cwd: '/Users/me/routines', tasks: [] }
    type('Ask', 'My PRs and reviews.')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('log', { name: 'Builder chat' })

    // No change event: the watcher can miss one.
    definitions = {
      ...definitions,
      sources: {
        entries: [
          source('github', 'GitHub', {
            reuse: 'period',
            model: 'haiku',
            tools: chatTools,
            ask: 'My PRs and reviews.'
          })
        ],
        errors: []
      }
    }
    fireEvent.click(screen.getByRole('button', { name: 'Form' }))

    await waitFor(() =>
      expect(screen.getByLabelText('Read tools')).toHaveValue(chatTools.join(', '))
    )
  })

  it('keeps my edits and warns before a save writes over the change', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    type('Title', 'GitHub, edited')

    changeOnDisk({
      sources: {
        entries: [
          source('github', 'GitHub', { reuse: 'period', model: 'haiku', tools: chatTools })
        ],
        errors: []
      }
    })

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('source.md changed on disk')
    expect(screen.getByLabelText('Title')).toHaveValue('GitHub, edited')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    fireEvent.click(within(alert).getByRole('button', { name: 'Load the file' }))
    expect(screen.getByLabelText('Title')).toHaveValue('GitHub')
    expect(screen.getByLabelText('Read tools')).toHaveValue(chatTools.join(', '))
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('can keep my edits and save them over the change', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    type('Title', 'GitHub, edited')
    changeOnDisk({
      sources: { entries: [source('github', 'GitHub', { tools: chatTools })], errors: [] }
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Keep my edits' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(lastSubmit().definition.title).toBe('GitHub, edited'))
  })

  it('shows the new values of routine.md, and warns when I have edits', async () => {
    const changed = (title: string): BuilderDefinitions['routines'] => ({
      entries: [routine('standup', { ...standup.definition, title })],
      errors: []
    })
    await renderBuilder({ kind: 'routine', id: 'standup' })

    changeOnDisk({ routines: changed('Standup from the chat') })
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('Standup from the chat'))

    type('Title', 'My title')
    changeOnDisk({ routines: changed('Standup, second chat edit') })
    expect(await screen.findByRole('alert')).toHaveTextContent('routine.md changed on disk')
    expect(screen.getByLabelText('Title')).toHaveValue('My title')
  })
})

describe('writing the form to disk as I type', () => {
  const github = (): SourceEntry => definitions.sources.entries[0]

  it('writes my edit once I stop typing, from the file it last saw', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    type('Title', 'Git')
    type('Title', 'GitHub PRs')

    await waitFor(() => expect(drafts()).toHaveLength(1))
    expect(drafts()[0]).toMatchObject({
      target: { kind: 'source', id: 'github' },
      definition: { title: 'GitHub PRs', tools: ['mcp__github__search'] },
      expectedHash: github().hash
    })

    // Main's reload of my own write is no change.
    const written = source('github', 'GitHub PRs', {
      reuse: 'period',
      model: 'haiku',
      tools: ['mcp__github__search'],
      ask: 'My PRs.'
    })
    definitions = { ...definitions, sources: { entries: [written], errors: [] } }
    fake.emit('builder:definitionsChanged', {})
    await pause()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(drafts()).toHaveLength(1)

    type('Title', 'GitHub reviews')
    await waitFor(() => expect(drafts()).toHaveLength(2))
    expect(drafts()[1]).toMatchObject({ expectedHash: written.hash })
  })

  it('keeps my edit after the write, while main has not read the file again', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    type('Title', 'GitHub PRs')

    await waitFor(() => expect(drafts()).toHaveLength(1))
    await pause()
    expect(screen.getByLabelText('Title')).toHaveValue('GitHub PRs')
  })

  it('writes at once when I switch to the chat, so its Save commits my edit', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    submit = { outcome: 'chat', sessionId: SESSION, cwd: '/Users/me/routines', tasks: [] }
    fireEvent.click(screen.getByRole('button', { name: 'Ask Claude anyway' }))
    await screen.findByRole('log', { name: 'Builder chat' })

    fireEvent.click(screen.getByRole('button', { name: 'Form' }))
    await screen.findByRole('region', { name: 'Source' })
    fireEvent.click(screen.getByRole('radio', { name: /Script/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }))

    await waitFor(() => expect(drafts()).toHaveLength(1), { timeout: 300 })
    expect(drafts()[0]).toMatchObject({
      definition: { kind: 'script', tools: [] },
      expectedHash: github().hash,
      sessionId: SESSION
    })
  })

  it('writes nothing while the form has problems', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    type('Title', '')
    await pause()
    expect(drafts()).toEqual([])
  })

  it('writes nothing before a new source is first saved', async () => {
    await renderBuilder({ kind: 'source' })
    type('Title', 'Slack')
    type('Description', 'My Slack messages.')
    await pause()
    expect(drafts()).toEqual([])
  })

  it('warns instead of writing over a change that main saw first', async () => {
    fake.answer('builder:writeDraft', () => ({ outcome: 'conflict' }))
    await renderBuilder({ kind: 'source', id: 'github' })
    type('Title', 'Mine')
    await waitFor(() => expect(drafts()).toHaveLength(1))

    definitions = {
      ...definitions,
      sources: {
        entries: [source('github', 'GitHub', { tools: ['mcp__github__read'] })],
        errors: []
      }
    }
    fake.emit('builder:definitionsChanged', {})

    expect(await screen.findByRole('alert')).toHaveTextContent('source.md changed on disk')
    expect(screen.getByLabelText('Title')).toHaveValue('Mine')
  })
})

describe('the icon picker', () => {
  async function pick(name: string): Promise<void> {
    fireEvent.click(screen.getByRole('button', { name: /^Icon: / }))
    const grid = await screen.findByRole('listbox', { name: 'Icons' })
    fireEvent.click(within(grid).getByRole('option', { name }))
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
  }

  it('changes a source icon, writes it to the file, and goes back to the default', async () => {
    await renderBuilder({ kind: 'source', id: 'github' })
    expect(screen.getByRole('button', { name: 'Icon: Default' })).toBeInTheDocument()

    await pick('bug')

    expect(screen.getByRole('button', { name: 'Icon: bug' })).toBeInTheDocument()
    await waitFor(() => expect(drafts()).toHaveLength(1))
    expect(drafts()[0].definition).toMatchObject({ title: 'GitHub', icon: 'bug' })

    // Main read my write back; the header shows the icon of the file.
    const written = source('github', 'GitHub', {
      ...definitions.sources.entries[0].definition,
      icon: 'bug'
    })
    definitions = { ...definitions, sources: { entries: [written], errors: [] } }
    fake.emit('builder:definitionsChanged', {})
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 }).querySelector('svg')).toHaveAttribute(
        'data-icon',
        'bug'
      )
    )

    await pick('Default')
    await waitFor(() => expect(drafts()).toHaveLength(2))
    expect(drafts()[1].definition.icon).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Icon: Default' })).toBeInTheDocument()
  })

  it('keeps a name that is not on the list when I edit something else', async () => {
    definitions.sources.entries = [source('github', 'GitHub', { icon: 'unicorn' })]
    await renderBuilder({ kind: 'source', id: 'github' })
    expect(
      screen.getByRole('button', { name: 'Icon: unicorn (unknown, shows the default)' })
    ).toBeInTheDocument()

    type('Title', 'GitHub PRs')

    await waitFor(() => expect(drafts()).toHaveLength(1))
    expect(drafts()[0].definition).toMatchObject({ title: 'GitHub PRs', icon: 'unicorn' })
  })

  it('changes a routine icon and keeps it on the next edit', async () => {
    await renderBuilder({ kind: 'routine', id: 'standup' })

    await pick('megaphone')
    await waitFor(() => expect(drafts()).toHaveLength(1))
    expect(drafts()[0].definition).toMatchObject({ title: 'Standup', icon: 'megaphone' })

    type('Title', 'Daily standup')
    await waitFor(() => expect(drafts()).toHaveLength(2))
    expect(drafts()[1].definition).toMatchObject({ title: 'Daily standup', icon: 'megaphone' })
  })
})
