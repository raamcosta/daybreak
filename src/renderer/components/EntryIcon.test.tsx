import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ENTRY_ICONS } from '@shared/icons'
import { EntryIcon } from './EntryIcon'

function iconOf(element: React.JSX.Element): SVGElement {
  const { container } = render(element)
  const svg = container.querySelector('svg')
  if (!svg) throw new Error('no icon')
  return svg
}

describe('EntryIcon', () => {
  it('shows the lucide icon of a name on the list', () => {
    const svg = iconOf(<EntryIcon kind="routine" name="git-pull-request" className="size-4" />)
    expect(svg).toHaveClass('lucide-git-pull-request', 'size-4')
    expect(svg).toHaveAttribute('data-icon', 'git-pull-request')
  })

  it('has a component for every name on the list', () => {
    for (const name of ENTRY_ICONS) {
      expect(iconOf(<EntryIcon kind="source" name={name} />)).toHaveAttribute('data-icon', name)
    }
  })

  it('falls back to # for a routine and a database for a source', () => {
    for (const name of [undefined, '', 'unicorn']) {
      const routine = iconOf(<EntryIcon kind="routine" name={name} />)
      expect(routine).toHaveClass('lucide-hash')
      expect(routine).toHaveAttribute('data-icon', 'default-routine')
      const source = iconOf(<EntryIcon kind="source" name={name} />)
      expect(source).toHaveClass('lucide-database')
      expect(source).toHaveAttribute('data-icon', 'default-source')
    }
  })
})
