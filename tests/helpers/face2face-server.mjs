import { resolve } from "node:path";
import { createApiApp } from "../../server/app.mjs";
import { serveClient } from "../../server/client-static.mjs";
import { createMediator } from "../../server/mediator.mjs";
import { createFileStore } from "../../server/store.mjs";

// The built client and real endpoints over loopback, with disposable storage and no production HTTPS redirect.
if (process.env.TOWARD_US_TEST !== "1" || !process.env.TOWARD_US_DATA_FILE) throw new Error("Standalone browser test environment required.");
const store = await createFileStore(resolve(process.env.TOWARD_US_DATA_FILE));
const mediator = createMediator();
process.env.OPENAI_API_KEY = "fixture-screening";
const localFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(typeof input === "string" ? input : input.url || input.href);
  if (url.href === "https://api.openai.com/v1/moderations") {
    const { input: texts } = JSON.parse(options.body);
    return Promise.resolve(Response.json({ results: texts.map(() => ({ flagged: false })) }));
  }
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return localFetch(input, options);
  return Promise.reject(new Error("External requests are disabled in the offline browser fixture"));
};
const structured = mediator.structured;
mediator.createRealtimeSession = async ({ sdp, includeProviderId }) => includeProviderId ? { sdp, providerId: crypto.randomUUID() } : sdp;
mediator.endRealtimeById = async () => {};
mediator.structured = async (params) => {
  if (params.name === "face_turn") {
    await new Promise((done) => setTimeout(done, 550));
    return { say: "I hear you.", suggestPause: false };
  }
  if (params.name !== "face_summary") return structured(params);
  const { transcript } = JSON.parse(params.input);
  const need = (speaker) => transcript.find((row) => row.speaker === speaker)?.text ?? null;
  const isChinese = params.instructions.includes("Simplified Chinese");
  return { firstNeed: need(1), secondNeed: need(2), common: null, nextStep: isChinese ? "今晚晚饭时一起写下明天的家务安排" : null };
};
const app = createApiApp({ store, mediator, authLimits: { registerPerIp: { max: 100, windowMs: 60_000 }, registerGlobal: { max: 100, windowMs: 60_000 } } });
serveClient(app, resolve("dist/client"));
app.listen(Number(process.env.PORT), "127.0.0.1");
