import { defineConfig } from '@playwright/test';

const isolatedStudio = process.env.READLINE_SECURITY_TEST === '1';
const studioUrl = 'http://localhost:3039';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const launchOptions = executablePath ? { executablePath, args: ['--no-sandbox'] } : undefined;

export default defineConfig(isolatedStudio ? {
  testDir: './tests',
  testMatch: ['**/security/*.spec.ts', '**/e2e/security-headers.spec.ts'],
  workers: 1,
  use: {
    baseURL: studioUrl,
    browserName: 'chromium',
    serviceWorkers: 'block',
    launchOptions,
  },
  webServer: {
    command: 'node tests/security/mock-auth.mjs',
    url: studioUrl + '/login',
    reuseExistingServer: false,
    timeout: 180_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
  },
} : {
  testDir: './tests/e2e',
  workers: 1, // Studio tests share the disposable database and job queue.
  testIgnore: '**/security-headers.spec.ts',
  use: { baseURL: 'http://127.0.0.1:3000', launchOptions },
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: !process.env.CI,
  },
});
