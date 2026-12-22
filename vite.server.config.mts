import { resolve } from 'path'
import { defineConfig } from 'vite'

// Browser mode: the Node server that runs the main-process code without Electron.
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  build: {
    ssr: resolve('src/server/index.ts'),
    outDir: resolve('out/server'),
    emptyOutDir: true,
    target: 'node22',
    rollupOptions: { output: { format: 'es', entryFileNames: 'index.mjs' } }
  }
})
