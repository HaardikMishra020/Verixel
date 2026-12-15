import { defineConfig } from "@playwright/test";

/**
 * Browser smoke test: a reviewer's whole path through the web app. It runs against a stack that is
 * already up (docker compose up, or the dev servers): WEB_URL, default http://localhost:3000.
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.WEB_URL ?? "http://localhost:3000",
    acceptDownloads: true,
    trace: "retain-on-failure",
  },
  outputDir: "e2e/.results",
});
