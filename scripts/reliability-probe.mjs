import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const origin = name => {
  const target = new URL(process.env[name] || "");
  if (target.protocol !== "https:" || target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
    throw new Error("Configure a bare HTTPS origin for the Ourever probe.");
  }
  return target.origin;
};
const primary = origin("OUREVER_PRIMARY_ORIGIN");
const fallback = origin("OUREVER_RENDER_ORIGIN");
const isVersion = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
let failed = false;

async function probe(name, check) {
  const taskId = randomUUID(), started = performance.now();
  let result;
  try { result = await check(); } catch { result = { errorType: "connection_unavailable" }; }
  failed ||= Boolean(result.errorType);
  console.log("operation_diagnostic", JSON.stringify({
    version: isVersion(result.version) ? result.version : "unknown",
    step: `cloud_probe.${name}.${result.errorType ? "failed" : "visible"}`,
    elapsedMs: Math.round(performance.now() - started), taskId,
    ...(result.errorType ? { errorType: result.errorType } : {}),
  }));
  return result.version;
}

const ready = async origin => {
  const response = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(8_000), redirect: "error", cache: "no-store" });
  if (!response.ok) return { errorType: "service_unavailable" };
  const { ok, commit } = await response.json();
  return ok === true && isVersion(commit) ? { version: commit } : { errorType: "not_ready" };
};

const [version, fallbackVersion] = await Promise.all([
  probe("primary", () => ready(primary)), probe("fallback", () => ready(fallback)),
]);
if (version && fallbackVersion && version !== fallbackVersion) {
  await probe("version_match", () => ({ version, errorType: "version_mismatch" }));
}
await probe("welcome", async () => {
  let browser;
  try {
    browser = await chromium.launch({ headless: true, timeout: 12_000 });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "en-US" });
    await page.goto(primary, { waitUntil: "domcontentloaded", timeout: 12_000 });
    for (const control of ["home-screen", "start-button", "welcome-apple", "welcome-google"]) {
      await page.getByTestId(control).waitFor({ state: "visible", timeout: 8_000 });
    }
    return { version };
  } catch {
    return { version, errorType: browser ? "entry_not_rendered" : "browser_unavailable" };
  } finally {
    await browser?.close();
  }
});
if (failed) process.exitCode = 1;
