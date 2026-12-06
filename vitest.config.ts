import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string): string =>
  fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against TypeScript sources so no build step is needed first.
    alias: {
      '@weave/crdt': src('crdt'),
      '@weave/protocol': src('protocol'),
      '@weave/client': src('client'),
      '@weave/server': src('server'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
  },
});
