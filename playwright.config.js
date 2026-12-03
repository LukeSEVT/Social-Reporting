import {defineConfig} from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  use: {
    baseURL: 'http://127.0.0.1:3100',
    launchOptions: {executablePath: process.env.CHROME_BIN || undefined}
  },
  webServer: {
    command: 'npm start -- --hostname 127.0.0.1 --port 3100',
    url: 'http://127.0.0.1:3100',
    reuseExistingServer: false,
    env: {DATABASE_URL:''}
  }
});
