import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// jsdom has no matchMedia; sonner and the theme code need it.
if (!window.matchMedia) {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false
    }) as MediaQueryList
}

// jsdom has no ResizeObserver; radix's Switch measures itself with one.
if (!window.ResizeObserver) {
  const ignore = (): void => undefined
  window.ResizeObserver = class {
    observe = ignore
    unobserve = ignore
    disconnect = ignore
  }
}

afterEach(() => cleanup())
