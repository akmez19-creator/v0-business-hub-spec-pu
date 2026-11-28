import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))

export default defineConfig({
  root: fileURLToPath(new URL('../tests/ad-intelligence/browser/', import.meta.url)),
  base: '/_next/static/ad-intelligence-browser-check/',
  build: { outDir: fileURLToPath(new URL('../.next/dev/static/ad-intelligence-browser-check/', import.meta.url)), emptyOutDir: true },
  resolve: { alias: { '@': projectRoot } },
  esbuild: { jsx: 'automatic' },
  server: { host: '0.0.0.0', port: 4318, strictPort: true, fs: { allow: [projectRoot] } },
})
