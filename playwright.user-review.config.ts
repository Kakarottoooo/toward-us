import { defineConfig } from "@playwright/test";
import face from "./playwright.face2face.config";

const port = 5338;
const baseURL = `http://127.0.0.1:${port}`;
const server = face.webServer;
if (!server || Array.isArray(server)) throw new Error("Expected one local call fixture server.");

export default defineConfig({
  ...face,
  use: { ...face.use, baseURL },
  webServer: { ...server, url: `${baseURL}/api/health`, env: { ...server.env, PORT: String(port) } },
  testMatch: ["user-review-ui.spec.ts", "face2face.spec.ts"],
});
