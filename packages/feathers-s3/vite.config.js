import { defineConfig, mergeConfig } from 'vite'
import { baseConfig } from '../../vite.base-config.js'

export default mergeConfig(baseConfig, defineConfig({
  root: import.meta.dirname,
  build: {
    lib: {
      entry: {
        server: 'src/server/index.js',
        client: 'src/client/index.js'
      }
    }
  }
}))
