import { defineConfig, mergeConfig } from 'vitest/config'
import { baseConfig } from '../../vitest.base-config.js'

export default mergeConfig(baseConfig, defineConfig({
  root: import.meta.dirname,
  test: {
    name: 'feathers-localforage',
    environment: 'node',
    setupFiles: ['./vitest.setup.js'],
    hookTimeout: 30000
  }
}))
