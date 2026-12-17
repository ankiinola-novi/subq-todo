import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.js', 'tests/integration/**/*.test.js'],
    environment: 'node',
    setupFiles: ['tests/helpers/setup.js'],
    testTimeout: 15000,
    hookTimeout: 15000,
    restoreMocks: true,
  },
});
