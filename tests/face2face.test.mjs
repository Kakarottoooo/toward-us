import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import express from "express";
import { createAssistantRouter } from "../server/assistant-router.mjs";
import { createFaceToFaceRouter } from "../server/face2face-router.mjs";
import { DAY, FACE_CALLS, tickFaceCalls } from "../server/face2face-records.mjs";
import { setAiConsent } from "../server/privacy-router.mjs";
import { createReminderService } from "../server/reminder-service.mjs";
import { createFileStore } from "../server/store.mjs";
import { createVoiceCallRouter } from "../server/voice-call.mjs";
import { createTogetherRouter } from "../server/together-router.mjs";

const summary = { firstNeed: "A predictable schedule", secondNeed: "A little rest", common: "Make dinner easier", nextStep: "Write tomorrow's chores together at dinner." };
const turn = { say: "What matters to each of you here?", suggestPause: false };
const SDP = "v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n";

async function fixture(t, { model } = {}) {
  const base = resolve("work", "face2face-tests");
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, "case-"));
  const store = await createFileStore(join(directory, "store.json"));
  const users = ["Alex", "Blair", "Other"].map((name) => ({ id: randomUUID(), name }));
  for (const user of users) {
    await store.createUser({ ...user, email: `${user.id}@example.invalid`, passwordHash: "test", createdAt: new Date().toISOString() });
    await store.transaction(`user:${user.id}`, (tx) => setAiConsent(tx, user.id, true));
  }
  const [a, b, c] = users.map((user) => user.id);
  const relationshipId = randomUUID();
  await store.createInvitation({ relationship: { id: relationshipId, status: "pending" }, membership: { relationshipId, userId: a, role: "A" }, invitation: { code: relationshipId, relationshipId, createdByUserId: a, expiresAt: "2099-01-01T00:00:00.000Z" } });
  await store.acceptInvitation(relationshipId, b, new Date().toISOString());
  let now = Date.now();
  const events = [], pushes = [], calls = [], voice = [];
  const emit = (record, eventType, owner) => events.push({ id: record.id, eventType, owner });
  const mediator = {
    async structured(params) {
      calls.push({ name: params.name, input: JSON.parse(params.input) });
      if (model) return model(params);
      return params.name === "face_summary" ? summary : params.name === "agreement_commitments" ? { commitments: [] } : turn;
    },
    async createRealtimeSession(params) { voice.push(params); return params.sdp; },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const user = users.find((item) => item.id === req.get("x-test-user")); if (user) req.auth = { user }; next(); });
  const assistant = createAssistantRouter({ store, mediator, reminderService: createReminderService({ store }), emit });
  app.use("/api", assistant);
  app.use("/api", createFaceToFaceRouter({ store, mediator, assistant: assistant.assistant, emit, notify: async (id, payload) => { pushes.push({ id, payload }); }, clock: () => now }));
  app.use("/api", createVoiceCallRouter({ store, mediator, clock: () => now }));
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
  const voiceStart = (id, user = a) => request("/voice/start", { method: "POST", user, body: { channel: "us", faceCallId: id, language: "en", requestId: randomUUID(), sdp: SDP } });
  const reminders = createReminderService({ store, now: () => new Date(now), onAnnounce: emit });
  return { a, b, c, relationshipId, store, calls, voice, voiceStart, pushes, events, request, start, read, actResult, act, timeline, reminders, time: () => now, advance: (ms) => { now += ms; }, tick: () => tickFaceCalls({ store, now, emit }) };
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
