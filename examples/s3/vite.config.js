import { defineConfig } from 'vite'
import { resolve } from 'node:path'

export default defineConfig({
  root: resolve(import.meta.dirname, 'client'),
  server: {
    port: 8080
  }
})
