import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Many tests run the built CLI or hook as a child process. Node start-up alone can take several
    // seconds on a busy machine or a shared CI runner, so allow more than vitest's 5 s default.
    testTimeout: 30_000,
  },
});
