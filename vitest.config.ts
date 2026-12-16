import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    // Agent worktrees live under .claude/; their copies of the tests are not ours
    exclude: [...configDefaults.exclude, '.claude/**', 'dist/**'],
  },
});
