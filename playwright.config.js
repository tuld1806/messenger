const {defineConfig, devices} = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  expect: {timeout: 8000},
  reporter: [['list']],
  use: {baseURL: 'http://127.0.0.1:3103', trace: 'retain-on-failure', screenshot: 'only-on-failure'},
  projects: [{name: 'chromium', use: {...devices['Desktop Chrome']}}],
  webServer: {
    command: 'node tests/e2e/server.js',
    url: 'http://127.0.0.1:3103/api/health',
    reuseExistingServer: false,
    timeout: 60000,
    env: {NODE_ENV: 'test'},
  },
});
