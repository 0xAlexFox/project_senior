import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  root: fileURLToPath(new URL('../../', import.meta.url)),
  envDir: false,
  plugins: [vue()],
  test: {
    include: [
      'tests/unit/**/*.test.js',
      'tests/integration/**/*.test.js',
      'tests/component/**/*.test.js',
    ],
    environment: 'node',
    maxWorkers: 1,
    fileParallelism: false,
  },
})
