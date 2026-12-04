import { defineConfig, mergeConfig } from 'vitest/config'
import { baseConfig } from '../../vitest.base-config.js'

export default mergeConfig(baseConfig, defineConfig({
  root: import.meta.dirname,
  test: {
    name: 'feathers-webpush',
    projects: [
      {
        test: {
          name: 'server',
          environment: 'node',
          include: ['test/server/**/*.test.js']
        }
      },
      {
        test: {
          name: 'client',
          environment: 'happy-dom',
          include: ['test/client/**/*.test.js']
        }
      }
    ]
  }
}))
