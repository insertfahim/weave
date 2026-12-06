import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const pkg = (name: string): string =>
  fileURLToPath(new URL(`../../packages/${name}/src/index.ts`, import.meta.url));

const SERVER = process.env.WEAVE_SERVER ?? 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Compile workspace packages from source: instant HMR, no prebuild step.
    alias: {
      '@weave/crdt': pkg('crdt'),
      '@weave/protocol': pkg('protocol'),
      '@weave/client': pkg('client'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/ws': { target: SERVER.replace(/^http/, 'ws'), ws: true },
      '/healthz': SERVER,
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
