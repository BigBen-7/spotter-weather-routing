import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;

/**
 * Browser tests run against a production build. The API and the basemap are intercepted
 * in the tests, so nothing here reaches a network or spends provider quota.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  timeout: 60_000,
  // Software WebGL can hold the main thread for seconds when tests run in parallel.
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    // WebGL2 in headless Chromium, for MapLibre.
    launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm build && pnpm exec next start --port ${PORT}`,
    url: `http://localhost:${PORT}`,
    // Never reuse a server: it might have been built to call the real API.
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NEXT_PUBLIC_API_BASE_URL: "https://api.spotter.test",
      NEXT_PUBLIC_EXPOSE_MAP: "true",
    },
  },
});
