import { defineConfig, mergeConfig } from 'vitest/config'
import { baseConfig } from '../../vitest.base-config.js'

export default mergeConfig(baseConfig, defineConfig({
  root: import.meta.dirname,
  test: {
    name: 'feathers-keycloak-listener',
    environment: 'node'
  }
}))
