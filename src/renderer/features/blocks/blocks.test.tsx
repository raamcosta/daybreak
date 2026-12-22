import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Block } from '@shared/model'
import { BlockView } from './BlockView'
import { sampleProposal } from './fixtures'
import type { BlockOfType } from './blockEdits'

function block<T extends Block['type']>(type: T): BlockOfType<T> {
  const found = sampleProposal().blocks.find((b) => b.type === type)
  if (!found) throw new Error(`no ${type} block in fixture`)
  return found as BlockOfType<T>
}

function renderBlock(
  b: Block,
  readOnly = false
): { onChange: ReturnType<typeof vi.fn>; onOpen: ReturnType<typeof vi.fn> } {
  const onChange = vi.fn()
  const onOpen = vi.fn()
  render(<BlockView block={b} onChange={onChange} onOpen={onOpen} readOnly={readOnly} />)
  return { onChange, onOpen }
}

describe('standard blocks', () => {
  it('markdown: shows a diff against the original, then edits the text', () => {
    const md = block('markdown')
    const { onChange } = renderBlock(md)

    const diff = screen.getByLabelText('Changes')
    expect(diff.querySelector('[data-diff="removed"]')).toHaveTextContent('Old text.')
    expect(diff.querySelector('[data-diff="added"]')).toHaveTextContent('Fix the login bug.')

    fireEvent.click(screen.getByRole('tab', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Edit Ticket description'), {
      target: { value: 'New **text**' }
    })
    expect(onChange).toHaveBeenCalledWith({ ...md, text: 'New **text**' })
  })

  it('markdown: renders markdown and has no edit tab when read-only', () => {
    renderBlock({ ...block('markdown'), original: undefined, text: '**bold** and ~~gone~~' }, true)

    expect(screen.getByText('bold').tagName).toBe('STRONG')
    expect(screen.getByText('gone').tagName).toBe('DEL')
    expect(screen.queryByRole('tab', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('form: edits text and select fields', () => {
    const form = block('form')
    const { onChange } = renderBlock(form)

    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Fix logout' } })
    expect(onChange).toHaveBeenLastCalledWith({
      ...form,
      fields: [{ ...form.fields[0], value: 'Fix logout' }, form.fields[1]]
    })

    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'Bug' } })
    expect(onChange).toHaveBeenLastCalledWith({
      ...form,
      fields: [form.fields[0], { ...form.fields[1], value: 'Bug' }]
    })
  })

  it('tableRow: marks changed cells and edits a value', () => {
    const row = block('tableRow')
    const { onChange } = renderBlock(row)

    expect(screen.getByLabelText('Progress').closest('[data-changed]')).toHaveAttribute(
      'data-changed',
      'true'
    )
    expect(screen.getByText('Nothing')).toBeInTheDocument()
    expect(screen.getByLabelText('Problems').closest('[data-changed]')).toHaveAttribute(
      'data-changed',
      'false'
    )

    fireEvent.change(screen.getByLabelText('Problems'), { target: { value: 'Flaky CI' } })
    expect(onChange).toHaveBeenCalledWith({
      ...row,
      columns: [row.columns[0], { ...row.columns[1], value: 'Flaky CI' }]
    })
  })

  it('tableRow: shows the row as a table with multi-line cells', () => {
    const list = '- Search\n\t- Saved filters'
    renderBlock({
      ...block('tableRow'),
      columns: [
        { key: 'progress', label: 'Progress', value: list, original: '' },
        { key: 'next', label: 'Next', value: '' }
      ]
    })

    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Progress',
      'Next'
    ])
    const cell = screen.getByRole('textbox', { name: 'Progress' })
    expect(cell.tagName).toBe('TEXTAREA')
    expect(cell).toHaveValue(list)
    // An empty "was" says nothing that the changed mark does not.
    expect(screen.queryByText(/Was:/)).not.toBeInTheDocument()
  })

  it('tableRow: shows plain text when not editable', () => {
    renderBlock({ ...block('tableRow'), editable: false })
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByText('Shipped X')).toBeInTheDocument()
  })

  it('checklist: toggles an item', () => {
    const list = block('checklist')
    const { onChange } = renderBlock(list)

    fireEvent.click(screen.getByRole('checkbox', { name: 'Review PRs' }))
    expect(onChange).toHaveBeenCalledWith({ ...list, items: [{ ...list.items[0], checked: true }] })
  })

  it('checklist: is disabled when read-only', () => {
    renderBlock(block('checklist'), true)
    expect(screen.getByRole('checkbox', { name: 'Review PRs' })).toBeDisabled()
  })

  it('links: open buttons call onOpen with the target, even when read-only', () => {
    const links = block('links')
    const { onOpen } = renderBlock(links, true)

    fireEvent.click(within(screen.getByRole('region')).getByRole('button', { name: 'Open PR' }))
    expect(onOpen).toHaveBeenCalledWith({ kind: 'url', url: 'https://example.com/pr/12' })
  })
})
