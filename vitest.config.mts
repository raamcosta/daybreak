import { resolve } from 'path'
import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Agent worktrees hold copies of the tests; they must never run with this checkout's.
const exclude = [...configDefaults.exclude, '.worktrees/**']

const alias = {
  '@shared': resolve('src/shared'),
  '@renderer': resolve('src/renderer')
}

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'main',
          environment: 'node',
          // Many of these tests run git and a fake claude several times; with the whole
          // suite on every core, one can take well past the default 5 s.
          testTimeout: 15_000,
          exclude,
          include: [
            'src/main/**/*.test.ts',
            'src/preload/**/*.test.ts',
            'src/server/**/*.test.ts',
            'src/shared/**/*.test.ts'
          ]
        }
      },
      {
        plugins: [react()],
        resolve: { alias },
        test: {
          name: 'renderer',
          environment: 'jsdom',
          exclude,
          include: ['src/renderer/**/*.test.{ts,tsx}'],
          setupFiles: ['src/renderer/test/setup.ts']
        }
      },
      {
        resolve: { alias },
        test: {
          name: 'e2e',
          environment: 'node',
          exclude,
          include: ['test/e2e/**/*.test.ts']
        }
      }
    ]
  }
})
