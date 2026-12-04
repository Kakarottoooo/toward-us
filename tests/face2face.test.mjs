import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import express from "express";
import { flushAiLedger, installAiLedger, recordAiCall } from "../server/ai-ledger.mjs";
import { createAssistantRouter } from "../server/assistant-router.mjs";
import { createFaceToFaceRouter, faceTurn } from "../server/face2face-router.mjs";
import { DAY, FACE_CALLS, tickFaceCalls } from "../server/face2face-records.mjs";
import { createPrivacyRouter, setAiConsent } from "../server/privacy-router.mjs";
import { createMediator } from "../server/mediator.mjs";
import { createReminderService } from "../server/reminder-service.mjs";
import { createFileStore } from "../server/store.mjs";
import { createVoiceCallRouter } from "../server/voice-call.mjs";
import { createTogetherRouter } from "../server/together-router.mjs";
import { mockModeration } from "./helpers/moderation.mjs";

const summary = { firstNeed: "A predictable schedule", secondNeed: "A little rest", common: "Make dinner easier", nextStep: "Write tomorrow's chores together at dinner." };
const turn = { say: "What matters to each of you here?", suggestPause: false };
const SDP = "v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n";

test("the facilitator checks immediate safety when safe to answer and avoids repetitive questions", () => {
  for (const [language, name] of [["zh", "Simplified Chinese (Mandarin)"], ["en", "English"], ["es", "Spanish"]]) {
    const { instructions } = faceTurn({ language, sharedContext: {}, transcript: [] });
    assert.ok(instructions.includes(`Use short, natural language in ${name}.`));
    assert.match(instructions, /threats, coercion, controlling behavior or violence, stop mediating/);
    assert.match(instructions, /When it is safe for them to answer, ask the person at risk whether they are safe right now, without asking them to disclose details on the shared call/);
    assert.match(instructions, /Tailor each intervention to what just happened\. Ask a question only when it helps, and avoid repeating the same closing prompt/);
  }
});

async function fixture(t, { model, providerStart } = {}) {
  const base = resolve("work", "face2face-tests");
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, "case-"));
  const store = await createFileStore(join(directory, "store.json"));
  const users = ["Alex", "Blair", "Other"].map((name) => ({ id: randomUUID(), name }));
  for (const user of users) {
    await store.createUser({ ...user, email: `${user.id}@example.invalid`, passwordHash: "federated", createdAt: new Date().toISOString() });
    await store.transaction(`user:${user.id}`, (tx) => setAiConsent(tx, user.id, true));
  }
  const [a, b, c] = users.map((user) => user.id);
  const relationshipId = randomUUID();
  await store.createInvitation({ relationship: { id: relationshipId, status: "pending" }, membership: { relationshipId, userId: a, role: "A" }, invitation: { code: relationshipId, relationshipId, createdByUserId: a, expiresAt: "2099-01-01T00:00:00.000Z" } });
  await store.acceptInvitation(relationshipId, b, new Date().toISOString());
  let now = Date.now();
  const events = [], pushes = [], calls = [], voice = [], stopped = [];
  const emit = (record, eventType, owner) => events.push({ id: record.id, eventType, owner });
  const mediator = {
    async structured(params) {
      calls.push({ name: params.name, input: JSON.parse(params.input) });
      if (model) return model(params);
      return params.name === "face_summary" ? summary : params.name === "agreement_commitments" ? { commitments: [] } : turn;
    },
    async createRealtimeSession(params) {
      const providerId = `provider-${voice.push(params)}`;
      await providerStart?.();
      return params.includeProviderId ? { sdp: params.sdp, providerId } : params.sdp;
    },
    async endRealtimeById(id) { stopped.push(id); },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const user = users.find((item) => item.id === req.get("x-test-user")); if (user) req.auth = { user, session: { provider: "google", createdAt: new Date().toISOString() } }; next(); });
  const assistant = createAssistantRouter({ store, mediator, reminderService: createReminderService({ store }), emit });
  app.use("/api", assistant);
  const voiceRouter = createVoiceCallRouter({ store, mediator, clock: () => now });
  const faceRouter = createFaceToFaceRouter({ store, mediator, voiceCalls: voiceRouter, emit, notify: async (id, payload) => { pushes.push({ id, payload }); }, clock: () => now });
  app.use("/api", faceRouter);
  app.use("/api", voiceRouter);
  app.use("/api", createPrivacyRouter({ store, onPairingEnded: (members, relationshipId, ended) => Promise.all([...ended.map(faceRouter.finish), voiceRouter.stopFaceRealtime({ relationshipId })]) }));
  app.use("/api", createTogetherRouter({ store, mediator, emit }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((ready) => server.once("listening", ready));
  t.after(async () => { await new Promise((done) => server.close(done)); assert.match(relative(base, directory), /^case-[\w-]+$/); await rm(directory, { recursive: true, force: true }); });
  const request = async (path, { method = "GET", user = a, body, sdp } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { "x-test-user": user, "content-type": sdp ? "application/sdp" : "application/json" }, body: sdp || (body ? JSON.stringify(body) : undefined) });
    return { status: response.status, body: sdp && response.ok ? await response.text() : await response.json().catch(() => null) };
  };
  const start = async (mode, user, requestId = randomUUID()) => request("/face-to-face", { method: "POST", user, body: { requestId, mode, language: "en" } });
  const read = async (id, user) => (await request(`/face-to-face/${id}`, { user })).body.call;
  const actResult = (id, action, user, fields = {}) => request(`/face-to-face/${id}/action`, { method: "POST", user, body: { action, turnId: randomUUID(), ...fields } });
  const act = async (...args) => { const response = await actResult(...args); assert.equal(response.status, 200, JSON.stringify(response.body)); return response.body.call; };
  const timeline = async (user = a) => (await request("/together?language=en", { user })).body.conversation.messages;
  const voiceStart = (id, user = a, requestId = randomUUID(), sdp = SDP) => request("/voice/start", { method: "POST", user, body: { channel: "us", faceCallId: id, language: "en", requestId, sdp } });
  const transcribe = (id, user = a, sdp = SDP) => request(`/face-to-face/${id}/realtime`, { method: "POST", user, sdp });
  const reminders = createReminderService({ store, now: () => new Date(now), onAnnounce: emit });
  return { a, b, c, relationshipId, store, calls, voice, stopped, voiceStart, transcribe, pushes, events, request, start, read, actResult, act, timeline, reminders, time: () => now, advance: (ms) => { now += ms; }, tick: () => tickFaceCalls({ store, now, emit, onEnd: faceRouter.finish }) };
}

async function captionsAndEnd(f, id) {
  await f.act(id, "say", f.a, { value: "I need a predictable schedule." });
  await f.act(id, "say", f.a, { speakerId: f.b, value: "I need time to rest first." });
  await f.act(id, "end", f.b);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const call = await f.read(id, f.a);
    if (!call.summarizing) return call;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("Summary did not settle");
}

test("same phone attributes named captions and uses realtime speech without a server turn loop", async (t) => {
  const f = await fixture(t);
  const { id } = (await f.start("same")).body.call;
  assert.equal((await f.voiceStart(id, f.b)).status, 409);
  assert.equal((await f.voiceStart(id)).body.sdp, SDP);
  assert.match(f.voice[0].instructions, /Follow what is happening/);
  assert.equal(f.voice[0].transcriptionOnly, undefined);
  assert.equal((await f.actResult(id, "say", f.b, { value: "Not from the shared phone" })).status, 403);
  await f.act(id, "agent", f.a, { value: "I can give you both some space." });
  const ended = await captionsAndEnd(f, id);
  assert.deepEqual(ended.rows.map(({ speakerId }) => speakerId), [null, f.a, f.b]);
  assert.equal(ended.summary.needs[f.b], summary.secondNeed);
  assert.equal(ended.endedBy, f.b);
  assert.deepEqual(f.calls.map(({ name }) => name), ["face_summary"]);
  assert.equal((await f.timeline()).filter((line) => line.kind === "call").length, 1);
  const memory = await f.store.getRelationshipRecordForUser("memories", "face-history:" + id, f.b);
  assert.equal(memory.provenance.callId, id);
  assert.equal(memory.category, "history");
});

test("an invitation can join, decline or expire; the timer and push target are scoped", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.start("two", f.c)).status, 409);
  const first = (await f.start("two", f.a, "retry-start")).body.call;
  assert.equal((await f.start("two", f.a, "retry-start")).body.call.id, first.id);
  assert.equal(first.ringUntil - f.time(), 60_000);
  assert.equal(f.pushes.length, 1);
  assert.equal(f.pushes[0].id, f.b);
  assert.equal((await f.actResult(first.id, "join", f.a)).status, 403);
  assert.equal((await f.act(first.id, "decline", f.b)).status, "declined");
  const second = (await f.start("two")).body.call;
  f.advance(60_000);
  await f.tick();
  assert.equal((await f.read(second.id)).status, "missed");
  assert.equal((await f.act(second.id, "join", f.b)).status, "missed");
  const third = (await f.start("two")).body.call;
  assert.equal((await f.act(third.id, "join", f.b)).status, "active");
  assert.equal((await f.act(third.id, "end", f.a)).endedBy, f.a);
  const fourth = (await f.start("two")).body.call;
  assert.equal((await f.act(fourth.id, "end", f.a)).status, "canceled");
  const lines = await f.timeline(f.b);
  for (const ending of ["Try another time", "was missed", "connected", "canceled"]) assert.equal(lines.filter((line) => line.i18n?.en.includes(ending)).length, 1);
});

test("pause, resume, SDP and reconnect keep one authenticated session and transcript", async (t) => {
  const f = await fixture(t);
  const { id } = (await f.start("two")).body.call;
  await f.act(id, "join", f.b);
  const phase = await f.act(id, "say", f.b, { speakerId: f.a, value: "Schedule" });
  assert.equal(phase.rows.find((line) => line.text === "Schedule").speakerId, f.b);
  const call = await f.act(id, "pause", f.b, { value: 5 });
  assert.equal(call.pausedUntil - f.time(), 300_000);
  assert.equal((await f.actResult(id, "say", f.a, { value: "During pause" })).status, 409);
  assert.equal((await f.request(`/face-to-face/${id}/realtime`, { method: "POST", sdp: SDP })).status, 409);
  assert.equal((await f.act(id, "resume", f.a)).pausedUntil, null);
  assert.equal((await f.request(`/face-to-face/${id}/realtime`, { method: "POST", sdp: SDP })).body, SDP);
  const signal = `/face-to-face/${id}/signal`;
  assert.equal((await f.request(signal, { method: "POST", user: f.b, body: { epoch: 0, type: "offer", sdp: SDP } })).status, 400);
  assert.equal((await f.request(signal, { method: "POST", body: { epoch: 0, type: "offer", sdp: SDP } })).status, 204);
  assert.equal((await f.request(signal)).body.signal, null);
  assert.equal((await f.request(signal, { user: f.b })).body.signal.sdp, SDP);
  assert.equal((await f.request(signal, { user: f.c })).status, 409);
  const reconnected = await f.act(id, "reconnect", f.b);
  assert.equal(reconnected.peerEpoch, 1);
  assert.equal(reconnected.id, id);
  assert.deepEqual(reconnected.rows, phase.rows);
  assert.equal((await f.request(signal, { user: f.b })).body.signal, null);
  assert.equal((await f.act(id, "same", f.b)).hostId, f.b);
});

test("private material never enters partner projection or the model's shared input", async (t) => {
  const f = await fixture(t);
  const marker = "PRIVATE_ONLY_4C0D";
  await f.store.createRelationshipRecord("memories", { id: "private-prep", relationshipId: f.relationshipId, ownerUserId: f.a, createdByUserId: f.a, status: "active", visibility: "private", aiAccessScope: "private", text: marker });
  const prepared = (await f.request("/assistant/sessions", { method: "POST", body: { language: "en" } })).body.session;
  await f.store.updateRelationshipRecordForUser("privateAgentThreads", prepared.id, f.a, (draft) => { draft.messages.push({ id: "prep", role: "user", text: marker, createdAt: new Date().toISOString() }); });
  assert.equal((await f.request(`/assistant/sessions/${prepared.id}`, { user: f.b })).status, 404);
  const msg = "SHARED_HISTORY_3119";
  await f.store.createRelationshipRecord("memories", { id: "shared-experience", relationshipId: f.relationshipId, ownerUserId: f.a, createdByUserId: f.a, memberUserIds: [f.a, f.b], status: "active", visibility: "shared", aiAccessScope: "joint", kind: "profile", category: "history", text: msg });
  const { id } = (await f.start("same")).body.call;
  await f.voiceStart(id);
  assert.match(f.voice[0].instructions, new RegExp(msg));
  assert.doesNotMatch(f.voice[0].instructions, new RegExp(marker));
  await f.act(id, "end", f.a);
  const two = (await f.start("two")).body.call.id;
  await f.act(two, "join", f.b);
  await f.act(two, "say", f.a, { value: "Let's talk about chores" });
  assert.equal(f.calls.length, 1);
  assert.match(JSON.stringify(f.calls), new RegExp(msg));
  assert.equal((await f.request("/face-to-face/" + two, { user: f.c })).status, 409);
  assert.doesNotMatch(JSON.stringify(f.calls), new RegExp(marker));
  assert.doesNotMatch(JSON.stringify(await f.read(id, f.b)), new RegExp(marker));
  assert.doesNotMatch(JSON.stringify(await f.timeline(f.b)), new RegExp(marker));
});

test("a shared summary drafts once and activates only after two approvals of the same version", async (t) => {
  const f = await fixture(t);
  const { id } = (await f.start("same")).body.call;
  const call = await captionsAndEnd(f, id);
  assert.equal(call.summary.nextStep, "Write tomorrow's chores together at dinner.");
  const { agreementId } = await f.act(id, "agreement", f.b);
  assert.equal((await f.act(id, "agreement", f.a)).agreementId, agreementId);
  const approval = (user, version) => f.request(`/together/agreements/${agreementId}/approve`, { method: "POST", user, body: { version, language: "en" } });
  assert.equal((await approval(f.a, 1)).status, 200);
  assert.equal((await f.store.getRelationshipRecordForUser("agreements", agreementId, f.a)).status, "awaiting_approvals");
  assert.equal((await approval(f.b, 2)).status, 409);
  assert.equal((await approval(f.b, 1)).status, 200);
  const agreement = await f.store.getRelationshipRecordForUser("agreements", agreementId, f.a);
  assert.equal(agreement.status, "active");
  assert.equal(agreement.sourceCallId, id);
  assert.equal(Date.parse(agreement.reviewAt), Date.parse(agreement.effectiveAt) + 3 * DAY);
  f.advance(3 * DAY + 5_000);
  await f.reminders.runDue(); await f.reminders.runDue();
  assert.equal((await f.timeline(f.b)).filter((line) => line.kind === "review").length, 1);
});

test("shared captions and the experience are hidden on delete, recoverable for eight seconds, and then purged", async (t) => {
  const f = await fixture(t);
  const { id } = (await f.start("same")).body.call;
  await captionsAndEnd(f, id);
  const deleted = await f.act(id, "delete", f.b);
  assert.ok(deleted.undoUntil > f.time());
  assert.deepEqual((await f.read(id, f.a)).rows, []);
  assert.equal((await f.read(id, f.a)).undoUntil, null);
  assert.equal((await f.actResult(id, "undo", f.a)).status, 409);
  assert.equal((await f.act(id, "undo", f.b)).deleted, false);
  assert.equal((await f.read(id, f.a)).rows.length, 2);
  await f.act(id, "delete", f.a);
  f.advance(8001); await f.tick();
  assert.equal((await f.actResult(id, "undo", f.a)).status, 409);
  const raw = await f.store.getRelationshipRecordForUser(FACE_CALLS, id, f.a);
  assert.deepEqual(raw.rows, []);
  assert.equal(raw.summary, null);
});

test("the model may remain silent or suggest a pause without starting the countdown", async (t) => {
  const f = await fixture(t, { model: () => ({ say: null, suggestPause: true }) });
  const { id } = (await f.start("two")).body.call;
  await f.act(id, "join", f.b);
  const turnId = randomUUID();
  const reply = await f.act(id, "say", f.b, { value: "I'm getting too upset", turnId });
  assert.equal(reply.rows.length, 1);
  assert.equal(reply.pauseSuggested, true);
  assert.equal(reply.pausedUntil, null);
  await f.act(id, "say", f.b, { value: "I'm getting too upset", turnId });
  assert.deepEqual(f.calls.map(({ name }) => name), ["face_turn"]);
});

test("AI failure keeps named captions and conversation usable, while AI consent gates transcription", async (t) => {
  const f = await fixture(t, { model: () => { throw new Error("offline"); } });
  const { id } = (await f.start("two")).body.call;
  await f.act(id, "join", f.b);
  const reply = await f.act(id, "say", f.a, { value: "I need my time to be respected" });
  assert.equal(reply.aiError, "unavailable");
  assert.equal(reply.rows.find((row) => row.text === "I need my time to be respected").speakerId, f.a);
  await f.store.transaction(`user:${f.b}`, (tx) => setAiConsent(tx, f.b, false));
  assert.equal((await f.request(`/face-to-face/${id}/realtime`, { method: "POST", sdp: SDP })).status, 403);
  assert.equal((await f.act(id, "end", f.b)).status, "ended");
});

test("empty summaries keep named captions without creating a shared experience", async (t) => {
  for (const model of [() => ({ firstNeed: "", secondNeed: null, common: " ", nextStep: null }), () => { throw new Error("offline"); }]) {
    const f = await fixture(t, { model });
    const { id } = (await f.start("same")).body.call;
    const ended = await captionsAndEnd(f, id);
    assert.deepEqual(ended.rows.map((row) => row.speakerId), [f.a, f.b]);
    assert.equal(await f.store.getRelationshipRecordForUser("memories", "face-history:" + id, f.a), null);
  }
});

test("a stale summary claim can be taken over after a restart", async (t) => {
  const f = await fixture(t);
  const { id } = (await f.start("same")).body.call;
  await captionsAndEnd(f, id);
  await f.store.transaction(`relationship:${f.relationshipId}`, async (tx) => {
    await tx.deleteRelationshipRecordForUser("memories", "face-history:" + id, f.a);
    await tx.updateRelationshipRecordForUser(FACE_CALLS, id, f.a, (draft) => { draft.summary = null; draft.summaryState = f.time() - 1; });
  });
  for (let attempt = 0; attempt < 30 && !(await f.read(id, f.a)).summary; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await f.read(id, f.a)).summary?.common, summary.common);
  assert.equal(f.calls.filter((call) => call.name === "face_summary").length, 2);
});

test("face realtime dedupes both transports, meters seconds, and stops replaced, paused, ended and expired sessions", async (t) => {
  const f = await fixture(t);
  mockModeration(t);
  installAiLedger({ store: f.store, now: () => new Date(f.time()), log: { log() {}, warn() {}, error() {} } });
  t.after(() => installAiLedger({}));
  const same = (await f.start("same")).body.call.id;
  assert.equal((await f.voiceStart(same, f.a, "same")).status, 200);
  assert.equal((await f.voiceStart(same, f.a, "same")).status, 200);
  assert.equal((await f.voiceStart(same, f.a, "same", SDP + "a=changed")).body.code, "voice_already_active");
  assert.equal(f.voice.length, 1);
  f.advance(12_000);
  assert.equal((await f.voiceStart(same)).status, 200);
  assert.deepEqual(f.stopped, ["provider-1"]);
  assert.equal((await f.voiceStart(same, f.a, "same")).body.code, "voice_start_already_attempted");
  f.advance(8_000);
  await f.act(same, "pause", f.b);
  assert.deepEqual(f.stopped, ["provider-1", "provider-2"]);
  await f.act(same, "resume", f.a);
  assert.equal((await f.voiceStart(same)).status, 200);
  f.advance(10_000);
  await f.act(same, "end", f.b);
  const two = (await f.start("two")).body.call.id;
  await f.act(two, "join", f.b);
  assert.equal((await f.transcribe(two)).status, 200);
  assert.equal((await f.transcribe(two)).status, 200);
  assert.equal((await f.transcribe(two, f.b)).status, 200);
  assert.equal(f.voice.length, 5);
  f.advance(30 * 60_000);
  await f.tick();
  assert.deepEqual(f.stopped.sort(), ["provider-1", "provider-2", "provider-3", "provider-4", "provider-5"]);
  await flushAiLedger();
  const rows = (await f.store.listRecordsForJob("aiUsage")).filter((row) => row.kind === "ai_ledger" && row.feature === "voice_call");
  assert.deepEqual(rows.map((row) => row.audioSeconds).sort((a, b) => a - b), [8, 10, 12, 1800, 1800]);
  assert.equal(rows.filter((row) => row.ownerUserId === f.b).length, 1);
  assert.ok(rows.every((row) => row.spaceId === f.relationshipId));
  assert.ok(rows.every((row) => row.estUsd > 0));
});

test("an in-flight face start reserves the slot and a concurrent pause stops the late provider answer", async (t) => {
  const sent = Promise.withResolvers(), provider = Promise.withResolvers();
  const f = await fixture(t, { providerStart: () => { sent.resolve(); return provider.promise; } });
  const { id } = (await f.start("same")).body.call;
  const first = f.voiceStart(id);
  let paused;
  try {
    await sent.promise;
    assert.equal((await f.voiceStart(id)).body.code, "voice_already_active");
    paused = f.act(id, "pause", f.b);
    for (let attempt = 0; attempt < 30 && !(await f.store.getRelationshipRecordForUser(FACE_CALLS, id, f.a)).pausedUntil; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok((await f.store.getRelationshipRecordForUser(FACE_CALLS, id, f.a)).pausedUntil);
  } finally { provider.resolve(); }
  assert.equal((await first).body.code, "voice_session_ended");
  await paused;
  assert.deepEqual(f.stopped, ["provider-1"]);
});

test("face realtime enforces kill switch and monthly/daily spend before opening either transport", async (t) => {
  const f = await fixture(t);
  installAiLedger({ store: f.store, log: { log() {}, warn() {}, error() {} } });
  t.after(() => installAiLedger({}));
  const same = (await f.start("same")).body.call.id;
  const previous = process.env.AI_KILL_SWITCH;
  process.env.AI_KILL_SWITCH = "1";
  try { assert.equal((await f.voiceStart(same)).body.code, "voice_paused"); }
  finally { if (previous === undefined) delete process.env.AI_KILL_SWITCH; else process.env.AI_KILL_SWITCH = previous; }
  await f.act(same, "end", f.a);
  const { id } = (await f.start("two")).body.call;
  await f.act(id, "join", f.b);
  recordAiCall({ userId: f.a, feature: "voice_call", provider: "openai", reportedUsd: 16 });
  recordAiCall({ userId: f.b, feature: "voice_call", provider: "openai", reportedUsd: 2 });
  await flushAiLedger();
  assert.equal((await f.transcribe(id, f.a)).body.code, "voice_monthly_limit");
  assert.equal((await f.transcribe(id, f.b)).body.code, "voice_daily_limit");
  assert.equal(f.voice.length, 0);
});

test("leaving a pairing ends or misses its face call and due deletion still purges the former pair's record", async (t) => {
  for (const mode of ["same", "two"]) {
    const f = await fixture(t);
    const saved = (await f.start("same")).body.call.id;
    await captionsAndEnd(f, saved);
    await f.act(saved, "delete", f.b);
    const { id } = (await f.start(mode)).body.call;
    if (mode === "same") assert.equal((await f.voiceStart(id)).status, 200);
    const left = await f.request("/privacy/leave", { method: "POST", user: f.b, body: { confirm: true } });
    assert.equal(left.status, 200);
    assert.deepEqual(f.stopped, mode === "same" ? ["provider-1"] : []);
    assert.equal((await f.request(`/face-to-face/${id}`)).status, 409);
    f.advance(8001);
    await f.tick();
    const { graph } = await f.store.getPrivacySnapshot(f.a);
    assert.equal(graph.faceToFaceCalls.find((call) => call.id === id).status, mode === "same" ? "ended" : "missed");
    const purged = graph.faceToFaceCalls.find((call) => call.id === saved);
    assert.deepEqual(purged.rows, []);
    assert.equal(purged.summary, null);
    assert.equal(graph.memories.find((memory) => memory.id === "face-history:" + saved).text, "");
  }
});

test("a face agreement in draft is revised in place by the normal Us agreement route", async (t) => {
  const f = await fixture(t);
  const { id } = (await f.start("same")).body.call;
  await captionsAndEnd(f, id);
  const { agreementId } = await f.act(id, "agreement", f.a);
  const change = await f.request(`/together/agreements/${agreementId}/request-change`, { method: "POST", user: f.b, body: { version: 1 } });
  assert.equal(change.body.agreement.status, "draft");
  const version = change.body.agreement.version;
  assert.equal((await f.request("/together")).body.revisableFaceAgreements[0].id, agreementId);
  const body = { agreementId, version, confirmed: true, title: "Plan", summary: "Talk after dinner", terms: ["Write down two chores"] };
  assert.equal((await f.request("/together/agreements/draft", { method: "POST", body: { ...body, version: 1 } })).status, 409);
  const revised = await f.request("/together/agreements/draft", { method: "POST", body });
  assert.equal(revised.status, 201);
  assert.equal(revised.body.agreement.id, agreementId);
  assert.equal(revised.body.agreement.sourceCallId, id);
  assert.equal(revised.body.agreement.version, version + 1);
  assert.deepEqual(revised.body.agreement.approvedBy, []);
  assert.deepEqual(revised.body.agreement.terms, body.terms);
});

test("face realtime uses the configured ASR in both modes and retains the default's VAD and language hints", async (t) => {
  const sessions = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/hangup")) return new Response(null, { status: 204 });
    sessions.push(JSON.parse(options.body.get("session")));
    return new Response(SDP, { status: 201, headers: { location: "/v1/realtime/calls/rtc_test" } });
  });
  const previous = process.env.OPENAI_TRANSCRIBE_MODEL, mediator = createMediator({ apiKey: "test-key" });
  t.after(() => { if (previous === undefined) delete process.env.OPENAI_TRANSCRIBE_MODEL; else process.env.OPENAI_TRANSCRIBE_MODEL = previous; });
  process.env.OPENAI_TRANSCRIBE_MODEL = "gpt-4o-transcribe";
  const args = { sdp: SDP, language: "es", includeProviderId: true };
  assert.deepEqual(await mediator.createRealtimeSession({ ...args, transcriptionOnly: true }), { sdp: SDP, providerId: "rtc_test" });
  await mediator.createRealtimeSession({ ...args, instructions: "Facilitate." });
  delete process.env.OPENAI_TRANSCRIBE_MODEL;
  await mediator.createRealtimeSession({ ...args, transcriptionOnly: true });
  await mediator.endRealtimeById("rtc_test");
  assert.deepEqual(sessions.map((session) => session.audio.input.transcription), [
    { model: "gpt-4o-transcribe", language: "es" }, { model: "gpt-4o-transcribe", language: "es" }, { model: "gpt-live-transcribe", languages: ["es"] },
  ]);
  assert.deepEqual(sessions[1].output_modalities, ["audio"]);
  assert.deepEqual(sessions[2].output_modalities, ["text"]);
  assert.deepEqual([sessions[2].audio.input.turn_detection.type, sessions[2].audio.input.turn_detection.create_response], ["server_vad", false]);
});

test("undo reclaims an unfinished summary and discards the original in-flight result", async (t) => {
  const first = Promise.withResolvers();
  let attempts = 0;
  const f = await fixture(t, { model: () => ++attempts === 1 ? first.promise : summary });
  const { id } = (await f.start("same")).body.call;
  await f.act(id, "say", f.a, { value: "Let's talk about chores." });
  await f.act(id, "end", f.a);
  for (let attempt = 0; attempt < 30 && !attempts; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(attempts, 1);
  await f.act(id, "delete", f.b);
  assert.equal((await f.act(id, "undo", f.b)).summarizing, true);
  first.resolve({ ...summary, common: "Old result" });
  for (let attempt = 0; attempt < 30 && !(await f.read(id, f.a)).summary; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await f.read(id, f.a)).summary.common, summary.common);
  assert.equal(attempts, 2);
});

test("face maintenance queries only due calls and fail-open keeps the agreement reminder", async (t) => {
  const f = await fixture(t);
  const { id } = (await f.start("same")).body.call;
  await captionsAndEnd(f, id);
  assert.deepEqual(await f.store.listFaceCallsForJob({ now: f.time() }), []);
  const { agreementId } = await f.act(id, "agreement", f.a);
  for (const user of [f.a, f.b]) await f.request(`/together/agreements/${agreementId}/approve`, { method: "POST", user, body: { version: 1 } });
  f.advance(3 * DAY + 5000);
  t.mock.method(f.store, "listFaceCallsForJob", async () => { throw new Error("temporary store error"); });
  await f.reminders.runDue();
  assert.equal((await f.timeline()).filter((line) => line.kind === "review").length, 1);
});


test("the caller reads missed-call copy in the second person and the partner sees the caller’s name", async (t) => {
  const f = await fixture(t);
  const { body: { call } } = await f.start("two", f.a);
  f.advance(61000);
  await f.read(call.id, f.a);
  const mine = (await f.timeline(f.a)).find((line) => line.handle === `face:${call.id}:invite`);
  const theirs = (await f.timeline(f.b)).find((line) => line.handle === `face:${call.id}:invite`);
  assert.deepEqual(mine.i18n, {
    zh: "你想和 TA 说开，没接上。",
    en: "You invited your partner to talk it through. The call was missed.",
    es: "Tú propusiste hablarlo con tu pareja. No contestaron la llamada.",
  });
  assert.match(theirs.i18n.en, /^Alex invited you/);
  assert.equal((await f.read(call.id, f.a)).status, "missed");
});
