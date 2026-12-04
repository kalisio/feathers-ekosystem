import { defineConfig, mergeConfig } from 'vite'
import { baseConfig } from '../../vite.base-config.js'

export default mergeConfig(baseConfig, defineConfig({
  root: import.meta.dirname,
  build: {
    lib: {
      entry: 'src/index.js'
    },
    rolldownOptions: {
      output: {
        // The entry mixes default and named exports: CJS consumers get the
        // default export through require(...).default
        exports: 'named'
      }
    }
  }
}))
