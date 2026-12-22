import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Browser mode: the same renderer as electron.vite.config.ts, built for the local server.
export default defineConfig({
  root: resolve('src/renderer'),
  base: './',
  resolve: {
    alias: { '@shared': resolve('src/shared'), '@renderer': resolve('src/renderer') }
  },
  plugins: [react(), tailwindcss()],
  build: { outDir: resolve('out/web'), emptyOutDir: true }
})
