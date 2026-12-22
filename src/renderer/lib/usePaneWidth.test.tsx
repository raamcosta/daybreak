import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { PaneDivider } from '@renderer/components/shell/PaneDivider'
import { paneStorageKey, usePaneWidth, type PaneSize } from './usePaneWidth'

const LEFT_PANE: PaneSize = {
  key: 'test-list',
  defaultWidth: 300,
  min: 200,
  max: 500,
  keep: 100,
  edge: 'right'
}
const RIGHT_PANE: PaneSize = { ...LEFT_PANE, key: 'test-detail', edge: 'left' }

function Harness({ size }: { size: PaneSize }): React.JSX.Element {
  const { pane, divider } = usePaneWidth(size)
  return (
    <div style={{ display: 'flex' }}>
      {size.edge === 'left' && <PaneDivider divider={divider} label="Resize" />}
      <div {...pane} data-testid="pane" />
      {size.edge === 'right' && <PaneDivider divider={divider} label="Resize" />}
    </div>
  )
}

const pane = (): HTMLElement => screen.getByTestId('pane')
const divider = (): HTMLElement => screen.getByRole('separator', { name: 'Resize' })
const saved = (size: PaneSize): string | null => localStorage.getItem(paneStorageKey(size.key))

function drag(from: number, to: number): void {
  fireEvent.pointerDown(divider(), { button: 0, pointerId: 1, clientX: from })
  fireEvent.pointerMove(divider(), { pointerId: 1, clientX: to })
  fireEvent.pointerUp(divider(), { pointerId: 1, clientX: to })
}

describe('usePaneWidth', () => {
  beforeEach(() => localStorage.clear())

  it('starts at the default width and describes itself as a separator', () => {
    render(<Harness size={LEFT_PANE} />)
    expect(pane()).toHaveStyle({ width: '300px' })
    expect(divider()).toHaveAttribute('aria-orientation', 'vertical')
    expect(divider()).toHaveAttribute('aria-valuenow', '300')
    expect(divider()).toHaveAttribute('aria-valuemin', '200')
    expect(divider()).toHaveAttribute('aria-valuemax', '500')
    expect(divider()).toHaveAttribute('tabindex', '0')
  })

  it('starts at the saved width on the first render', () => {
    localStorage.setItem(paneStorageKey(LEFT_PANE.key), '420')
    render(<Harness size={LEFT_PANE} />)
    expect(pane()).toHaveStyle({ width: '420px' })
  })

  it('ignores a saved width that is not a number', () => {
    localStorage.setItem(paneStorageKey(LEFT_PANE.key), 'wide')
    render(<Harness size={LEFT_PANE} />)
    expect(pane()).toHaveStyle({ width: '300px' })
  })

  it('clamps a saved width that is too wide', () => {
    localStorage.setItem(paneStorageKey(RIGHT_PANE.key), '9000')
    render(<Harness size={RIGHT_PANE} />)
    expect(pane()).toHaveStyle({ width: '500px' })
  })

  it('grows when dragged away from the pane, and saves the width when the drag ends', () => {
    render(<Harness size={LEFT_PANE} />)
    fireEvent.pointerDown(divider(), { button: 0, pointerId: 1, clientX: 300 })
    fireEvent.pointerMove(divider(), { pointerId: 1, clientX: 350 })
    expect(pane()).toHaveStyle({ width: '350px' })
    expect(divider()).toHaveAttribute('data-dragging')
    expect(saved(LEFT_PANE)).toBeNull()

    fireEvent.pointerUp(divider(), { pointerId: 1, clientX: 350 })
    expect(saved(LEFT_PANE)).toBe('350')
    expect(divider()).not.toHaveAttribute('data-dragging')
  })

  it('grows a pane on the right of its divider when dragged to the left', () => {
    render(<Harness size={RIGHT_PANE} />)
    drag(500, 420)
    expect(pane()).toHaveStyle({ width: '380px' })
    expect(saved(RIGHT_PANE)).toBe('380')
  })

  it('stays between the min and max width while dragging', () => {
    render(<Harness size={LEFT_PANE} />)
    drag(300, 2000)
    expect(pane()).toHaveStyle({ width: '500px' })
    drag(300, -2000)
    expect(pane()).toHaveStyle({ width: '200px' })
    expect(saved(LEFT_PANE)).toBe('200')
  })

  it('ignores pointer moves when no drag is going on', () => {
    render(<Harness size={LEFT_PANE} />)
    fireEvent.pointerMove(divider(), { pointerId: 1, clientX: 400 })
    expect(pane()).toHaveStyle({ width: '300px' })
  })

  it('resizes with the arrow keys, in bigger steps with Shift, and jumps with Home and End', () => {
    render(<Harness size={LEFT_PANE} />)
    fireEvent.keyDown(divider(), { key: 'ArrowRight' })
    expect(divider()).toHaveAttribute('aria-valuenow', '316')
    fireEvent.keyDown(divider(), { key: 'ArrowLeft', shiftKey: true })
    expect(divider()).toHaveAttribute('aria-valuenow', '252')
    expect(saved(LEFT_PANE)).toBe('252')

    fireEvent.keyDown(divider(), { key: 'End' })
    expect(pane()).toHaveStyle({ width: '500px' })
    fireEvent.keyDown(divider(), { key: 'ArrowRight' })
    expect(pane()).toHaveStyle({ width: '500px' })
    fireEvent.keyDown(divider(), { key: 'Home' })
    expect(pane()).toHaveStyle({ width: '200px' })
  })

  it('makes a pane on the right of its divider wider with ArrowLeft', () => {
    render(<Harness size={RIGHT_PANE} />)
    fireEvent.keyDown(divider(), { key: 'ArrowLeft' })
    expect(pane()).toHaveStyle({ width: '316px' })
  })

  it('puts the default width back on double-click and forgets the saved one', () => {
    render(<Harness size={LEFT_PANE} />)
    drag(300, 450)
    expect(saved(LEFT_PANE)).toBe('450')

    fireEvent.doubleClick(divider())
    expect(pane()).toHaveStyle({ width: '300px' })
    expect(saved(LEFT_PANE)).toBeNull()
  })

  it('keeps room for the panes next to it', () => {
    render(<Harness size={LEFT_PANE} />)
    expect(pane().style.maxWidth).toBe('calc(100% - 100px)')
  })
})
