import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  root: 'apps/web', plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)),
      '@luypage/domain': fileURLToPath(new URL('./packages/domain/src/index.ts', import.meta.url)),
      '@luypage/contracts': fileURLToPath(new URL('./packages/contracts/src/index.ts', import.meta.url)),
    },
  },
  server: { port: 5173, strictPort: true, proxy: { '/api': { target: process.env.LUYPAGE_API_ORIGIN ?? 'http://127.0.0.1:8787', timeout: 180_000, proxyTimeout: 180_000 } } },
  build: { outDir: 'dist', emptyOutDir: true },
});
