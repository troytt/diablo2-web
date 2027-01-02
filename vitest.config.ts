import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup-data-registry.ts'],
    environment: 'node',
    css: {
      include: [/\.css\?inline$/],
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**', 'plugins/**', 'showcase/**'],
      exclude: ['tools/**', 'samples/**']
    }
  }
})
