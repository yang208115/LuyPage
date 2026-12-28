import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
export default defineConfig(async () => ({
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.local.jsonc' },
    miniflare: {
      r2Buckets: ['TEST_FILES'],
      bindings: {
        LUYPAGE_MASTER_KEY: 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00',
        TEST_MIGRATIONS: await readD1Migrations('./packages/persistence/migrations'),
      },
    },
  })],
  resolve: { tsconfigPaths: true },
  test: { include: ['tests/integration/**/*.test.ts'], setupFiles: ['./tests/integration/setup.ts'], fileParallelism: false },
}));
