import path from 'node:path';
import { builtinModules } from 'node:module';
import { defineConfig } from 'vite';

const nodeBuiltins = [
  ...builtinModules,
  ...builtinModules.map(mod => `node:${mod}`),
];

export default defineConfig({
  resolve: {
    alias: {
      '@luypage/contracts': path.resolve(import.meta.dirname, 'packages/contracts/src/index.ts'),
      '@luypage/domain': path.resolve(import.meta.dirname, 'packages/domain/src/index.ts'),
      '@luypage/persistence': path.resolve(import.meta.dirname, 'packages/persistence/src/index.ts'),
      '@luypage/storage': path.resolve(import.meta.dirname, 'packages/storage/src/index.ts'),
    },
  },
  ssr: {
    // Bundle all runtime npm dependencies (@hono/node-server, hono, zod, drizzle-orm, etc.)
    // directly into dist/server/index.mjs so the slim runner image needs zero node_modules.
    noExternal: true,
  },
  build: {
    ssr: path.resolve(import.meta.dirname, 'apps/api/src/node/entry.ts'),
    outDir: 'dist/server',
    emptyOutDir: true,
    target: 'node22',
    sourcemap: true,
    rolldownOptions: {
      external: nodeBuiltins,
      output: {
        format: 'esm',
        entryFileNames: 'index.mjs',
      },
    },
  },
});
