import { defineConfig, mergeConfig } from 'vite'
import { baseConfig } from '../../vite.base-config.js'

export default mergeConfig(baseConfig, defineConfig({
  root: import.meta.dirname,
  build: {
    lib: {
      entry: 'src/index.js'
    }
  }
}))
