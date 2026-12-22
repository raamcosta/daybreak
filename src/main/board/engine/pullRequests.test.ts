import { afterEach, describe, expect, it } from 'vitest'
import { CHROME, appFocus, chromeTab, githubPr, harness, time, type Harness } from './testHarness'

let h: Harness | undefined

afterEach(async () => {
  await h?.close()
  h = undefined
})

const OLD = '2026-10-20T10:00:00Z'

describe('pull requests', () => {
  it('makes no card for a pull request nobody touched in 30 days', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(
      time(9, 0),
      githubPr({ title: 'Old work of mine', updatedAt: OLD }),
      githubPr({
        url: 'https://github.com/other/repo/pull/3',
        number: 3,
        title: 'Old review',
        author: 'alice',
        isMine: false,
        reviewAskedOfMe: true,
        updatedAt: OLD
      }),
      githubPr({
        url: 'https://github.com/example/acme-app/pull/9',
        number: 9,
        title: 'Fresh work',
        updatedAt: '2026-10-28T10:00:00Z'
      })
    )

    expect(board.snapshot().cards.map((card) => card.title)).toEqual(['Fresh work'])
  })

  it('names a card made from a pull request tab of someone else a review', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), githubPr({ author: 'Me-Login' }), appFocus(CHROME))
    await board.at(
      time(9, 1),
      chromeTab(
        'https://github.com/example/acme-app/pull/324',
        '[XYZ-205] Expose saved filters by frank · Pull Request #324 · example/acme-app'
      )
    )
    await board.at(time(9, 4))

    expect(board.card('Review: [XYZ-205] Expose saved filters')).toMatchObject({
      lane: 'focused'
    })
  })

  it('names a card made from a tab of my own pull request after the pull request', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), githubPr({ author: 'me-login' }), appFocus(CHROME))
    await board.at(
      time(9, 1),
      chromeTab(
        'https://github.com/example/acme-app/pull/77',
        'Tidy the logs by Me-Login · Pull Request #77 · example/acme-app'
      )
    )
    await board.at(time(9, 4))

    expect(board.card('Tidy the logs')).toMatchObject({ lane: 'focused' })
  })

  it('knows my GitHub login after a restart, from an older pull request of mine', async () => {
    const board = await harness({ start: time(9, 0) })
    h = board
    await board.at(time(9, 0), githubPr({ author: 'me-login' }))
    await board.restart(time(23, 0))
    await board.at(time(23, 0), appFocus(CHROME))
    await board.at(
      time(23, 1),
      chromeTab(
        'https://github.com/example/acme-app/pull/5',
        'Add a thing by alice · Pull Request #5 · example/acme-app'
      )
    )
    await board.at(time(23, 4))

    expect(board.card('Review: Add a thing')).toBeDefined()
  })
})
