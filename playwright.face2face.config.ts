import { defineConfig } from "@playwright/test";
import { offlineServerEnv } from "./tests/helpers/offline-server-env.mjs";

const port = 5197;
const url = `http://127.0.0.1:${port}`;
const run = `work/face2face-ui/${Date.now()}`;

export default defineConfig({
  testDir: "./tests",
  testMatch: "face2face.spec.ts",
  workers: 1,
  timeout: 110_000,
  expect: { timeout: 12_000 },
  outputDir: `${run}/artifacts`,
  use: {
    baseURL: url,
    viewport: { width: 375, height: 812 },
    actionTimeout: 8_000,
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--disable-background-networking"] },
    trace: "retain-on-failure",
  },
  webServer: {
    command: "node tests/helpers/face2face-server.mjs",
    url: `${url}/api/health`,
    env: { ...offlineServerEnv(run), PORT: String(port), TOWARD_US_DATA_FILE: `${run}/store.json`, CHARACTER_MAKER: "fake" },
  },
});
