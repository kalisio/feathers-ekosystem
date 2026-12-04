import { defineConfig, mergeConfig } from 'vitest/config'
import { baseConfig } from '../../vitest.base-config.js'

export default mergeConfig(baseConfig, defineConfig({
  root: import.meta.dirname,
  test: {
    name: 'feathers-distributed',
    environment: 'node',
    // beforeAll hook needs a lot of time to setup cote and stuff
    hookTimeout: 30000
  }
}))
