import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const API_PORT = Number(process.env.API_PORT ?? 8787);

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': `http://localhost:${API_PORT}`,
      '/svc': `http://localhost:${API_PORT}`,
    },
  },
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    include: ['{src,shared,server,api,tests}/**/*.test.{ts,tsx}'],
    testTimeout: 20000,
    coverage: {
      include: ['src/**', 'shared/**', 'server/**', 'api/**'],
      exclude: ['**/*.test.*', 'src/main.tsx'],
    },
  },
});
