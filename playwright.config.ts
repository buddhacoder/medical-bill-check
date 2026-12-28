import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:3101', trace: 'off', screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-webkit', testMatch: 'phone.spec.ts', use: { ...devices['iPhone 13'] } },
  ],
  webServer: { command: 'node dist/server/index.js', url: 'http://127.0.0.1:3101/api/health', reuseExistingServer: false, env: { PORT: '3101', HOST: '127.0.0.1', OPENAI_API_KEY: '', TYPESAFE_API_KEY: '' } },
});
