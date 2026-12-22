import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { linkKey, type HerdrPaneInfo } from '@shared/board'
import { linkInfos, withHerdrNow } from './links'
import { resumePlace, sessionKeeper } from './resume'
import { BoardStore } from './store'

const SESSION = 'sess-1'

function pane(fields: Partial<HerdrPaneInfo> = {}): HerdrPaneInfo {
  return {
    workspaceId: 'w1',
    workspaceLabel: 'acme',
    tabId: 'w1:t2',
    tabLabel: 'analytics',
    paneId: 'w1:p3',
    paneLabel: 'review',
    cwd: '/pane',
    repoPath: null,
    branch: null,
    agent: 'claude',
    agentStatus: 'idle',
    title: null,
    agentSessionId: SESSION,
    ...fields
  }
}

let dir: string
let store: BoardStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'board-resume-'))
  store = BoardStore.open(dir, () => 10)
  store.appendEvents([
    {
      id: 'h1',
      source: 'herdr',
      kind: 'agent-status',
      ts: 1,
      keys: [linkKey.herdrPane('w1:p3')],
      payload: { ...pane(), previous: null }
    },
    {
      id: 'c1',
      source: 'claude',
      kind: 'session',
      ts: 2,
      keys: [linkKey.claudeSession(SESSION)],
      payload: {
        sessionId: SESSION,
        title: 'Analytics PR',
        prompts: [],
        cwd: '/repo',
        repos: [],
        updatedAt: 2
      }
    }
  ])
})

afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('resuming a closed Claude session', () => {
  it('offers it only while its pane is closed and Claude Code keeps it', () => {
    const card = store.createCard(
      { title: 'Analytics', links: [linkKey.claudeSession(SESSION)] },
      { actor: 'rules', reason: 'test' }
    )
    const kept = (): boolean => true
    expect(linkInfos(store, [card], [], kept)[0].resumable).toBe(true)
    expect(linkInfos(store, [card], [], () => false)[0].resumable).toBe(false)
    expect(linkInfos(store, [card], [pane()], kept)[0].resumable).toBe(false)
    expect(linkInfos(store, [card], [])[0].resumable).toBe(false)
  })

  it("gives a past day's links the herdr of now", () => {
    const card = store.createCard(
      { title: 'Analytics', links: [linkKey.claudeSession(SESSION), linkKey.herdrPane('w1:p3')] },
      { actor: 'rules', reason: 'test' }
    )
    const saved = linkInfos(store, [card], [pane()])
    expect(saved.find((info) => info.key === linkKey.claudeSession(SESSION))?.pane).not.toBeNull()

    const now = withHerdrNow(saved, [card], [], () => true)
    expect(now.find((info) => info.key === linkKey.claudeSession(SESSION))).toMatchObject({
      title: 'Analytics PR',
      pane: null,
      resumable: true
    })
    expect(now.find((info) => info.key === linkKey.herdrPane('w1:p3'))?.pane).toBeNull()
    const moved = pane({ tabId: 'w1:t8', tabLabel: 'moved' })
    expect(
      withHerdrNow([], [card], [moved]).find((info) => info.key === linkKey.claudeSession(SESSION))
        ?.pane
    ).toMatchObject({ tabId: 'w1:t8', tab: 'moved' })
  })

  it('goes back to its tab when the tab is still open', () => {
    const other = pane({ paneId: 'w1:p4', paneLabel: null, agentSessionId: null })
    expect(resumePlace(store, SESSION, [other])).toEqual({
      workspaceId: 'w1',
      workspaceLabel: 'acme',
      tabId: 'w1:t2',
      tabName: 'analytics',
      paneName: 'review',
      cwd: '/repo'
    })
  })

  it('makes a tab of the same name when the tab is gone, and the workspace when that is too', () => {
    const elsewhere = pane({ tabId: 'w1:t9', paneId: 'w1:p9', agentSessionId: null })
    expect(resumePlace(store, SESSION, [elsewhere])).toMatchObject({
      workspaceId: 'w1',
      tabId: null,
      tabName: 'analytics'
    })
    expect(resumePlace(store, SESSION, [])).toMatchObject({
      workspaceId: null,
      workspaceLabel: 'acme',
      tabId: null
    })
  })

  it('knows no place for a session herdr never showed', () => {
    expect(resumePlace(store, 'other', [])).toBeNull()
  })
})

describe('sessionKeeper', () => {
  it('finds a transcript in any project folder', async () => {
    const projects = join(dir, 'projects')
    await mkdir(join(projects, '-repo'), { recursive: true })
    await writeFile(join(projects, '-repo', `${SESSION}.jsonl`), '{}\n')
    const kept = sessionKeeper(projects)
    expect(kept(SESSION)).toBe(true)
    expect(kept('gone')).toBe(false)
    expect(sessionKeeper(join(dir, 'missing'))(SESSION)).toBe(false)
  })
})
