import { describe, expect, it } from 'vitest'
import { Proposal } from './model'
import { editSize, isLargeEdit, textChange } from './editSize'

const note =
  '- Fixed the login bug in PR #12\n- Reviewed PR #15 for the search page\n- Paired with Alice on the sync'

function proposal(): Proposal {
  return Proposal.parse({
    id: 'daily-note',
    kind: 'proposal',
    title: 'Daily note',
    summary: 'Fill the note.',
    blocks: [
      { id: 'what-i-did', type: 'markdown', label: 'What I did', text: note },
      {
        id: 'row',
        type: 'tableRow',
        columns: [{ key: 'progress', label: 'Progress', value: 'Fixed login' }]
      },
      {
        id: 'todo',
        type: 'checklist',
        items: [
          { id: 'a', label: 'A', checked: true },
          { id: 'b', label: 'B', checked: true },
          { id: 'c', label: 'C', checked: true },
          { id: 'd', label: 'D', checked: true }
        ]
      },
      { id: 'links', type: 'links', links: [] }
    ],
    actions: [
      { id: 'write-note', title: 'Write', target: 'Notes', tool: 'w', contentFrom: [] },
      { id: 'write-row', title: 'Row', target: 'Confluence', tool: 'w', contentFrom: [] }
    ]
  })
}

function withMarkdown(p: Proposal, text: string): Proposal {
  return {
    ...p,
    blocks: p.blocks.map((b) => (b.type === 'markdown' ? { ...b, text } : b))
  }
}

function toggle(p: Proposal, ids: string[]): Proposal {
  return {
    ...p,
    blocks: p.blocks.map((b) =>
      b.type === 'checklist'
        ? {
            ...b,
            items: b.items.map((i) => (ids.includes(i.id) ? { ...i, checked: !i.checked } : i))
          }
        : b
    )
  }
}

describe('edit size', () => {
  it('finds no edits when nothing changed', () => {
    const p = proposal()
    expect(editSize(p, p)).toEqual({ blocks: [], switchedOff: [] })
    expect(isLargeEdit(p, p)).toBe(false)
  })

  it('treats a typo fix as a small edit', () => {
    const p = proposal()
    const edited = withMarkdown(p, note.replace('Reviewed', 'Reveiwed'))
    const size = editSize(p, edited)
    expect(size.blocks).toHaveLength(1)
    expect(size.blocks[0].ratio).toBeLessThan(0.05)
    expect(isLargeEdit(p, edited)).toBe(false)
  })

  it('treats a rewritten markdown block as a large edit', () => {
    const p = proposal()
    const edited = withMarkdown(
      p,
      '- Spent the day on the release checklist and the incident review'
    )
    expect(isLargeEdit(p, edited)).toBe(true)
    expect(editSize(p, edited).blocks[0]).toMatchObject({ blockId: 'what-i-did', before: note })
  })

  it('does not count a short text change as large, however big its ratio', () => {
    const p = proposal()
    const edited = {
      ...p,
      blocks: p.blocks.map((b) =>
        b.type === 'tableRow'
          ? { ...b, columns: b.columns.map((c) => ({ ...c, value: 'Done' })) }
          : b
      )
    }
    const [edit] = editSize(p, edited).blocks
    expect(edit.ratio).toBeGreaterThan(0.25)
    expect(isLargeEdit(p, edited)).toBe(false)
  })

  it('counts toggled checklist items as a share of the list', () => {
    const p = proposal()
    expect(editSize(p, toggle(p, ['a'])).blocks[0]).toMatchObject({ ratio: 0.25, changed: 1 })
    expect(isLargeEdit(p, toggle(p, ['a']))).toBe(true)
    expect(isLargeEdit(p, toggle(toggle(p, ['a']), ['a']))).toBe(false)
  })

  it('counts a switched-off action as a large edit', () => {
    const p = proposal()
    const edited = {
      ...p,
      actions: p.actions.map((a) => (a.id === 'write-row' ? { ...a, enabled: false } : a))
    }
    expect(editSize(p, edited).switchedOff.map((a) => a.id)).toEqual(['write-row'])
    expect(isLargeEdit(p, edited)).toBe(true)
  })

  it('counts a removed block as fully changed', () => {
    const p = proposal()
    const edited = { ...p, blocks: p.blocks.filter((b) => b.id !== 'what-i-did') }
    expect(editSize(p, edited).blocks[0]).toMatchObject({ blockId: 'what-i-did', ratio: 1 })
  })

  it('measures text change over both texts', () => {
    expect(textChange('abc', 'abc')).toEqual({ ratio: 0, changed: 0 })
    expect(textChange('abc', 'xyz')).toEqual({ ratio: 1, changed: 6 })
    expect(textChange('', 'abcd').ratio).toBe(1)
  })
})
