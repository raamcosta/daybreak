import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useZoomVar } from './useZoomVar'

function Harness(): null {
  useZoomVar()
  return null
}

let factor = 1
const zoom = (): string => document.documentElement.style.getPropertyValue('--zoom')

afterEach(() => {
  document.documentElement.style.removeProperty('--zoom')
  delete window.daybreakZoom
})

describe('useZoomVar', () => {
  it('follows the page zoom as I zoom in and out', () => {
    factor = 1.2
    window.daybreakZoom = { factor: () => factor }
    render(<Harness />)
    expect(zoom()).toBe('1.200')

    factor = 1
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(zoom()).toBe('1.000')
  })

  it('keeps the zoom while the window resizes, even when its outer width lags behind', () => {
    factor = 1.2
    window.daybreakZoom = { factor: () => factor }
    render(<Harness />)
    Object.defineProperty(window, 'outerWidth', { value: 1464, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 750, configurable: true })
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(zoom()).toBe('1.200')
  })

  it('sets no zoom in a browser', () => {
    render(<Harness />)
    expect(zoom()).toBe('')
  })
})
