import express from "express";
import { createHash, randomUUID } from "node:crypto";
import { asAiUser } from "./ai-budget.mjs";
import { requireAiPermission } from "./ai-permission.mjs";
import { createRelationshipRecord } from "./relationship-domain.mjs";
import { draftAgreementFromTogether, togetherI18n } from "./together-domain.mjs";
import { facilitatorInstructions } from "./voice-call.mjs";
import { CALL_TIME, DAILY_TIME, DAY, FACE_CALLS, RING_TIME, UNDO_TIME, emitFace, endFace, faceContext, faceExpired, faceInviteOutcome, faceLive, faceSummaryDue, faceTitle, hasPair, invitationWords, namedFaceRows, ownsFace, projectFace, saveFace, saveFaceSummary } from "./face2face-records.mjs";

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const roomKey = (ctx) => `relationship:${ctx.relationship.id}`;
const other = (call, id) => call.memberIds.find((member) => member !== id);
const error = (statusCode, code) => Object.assign(new Error(code), { statusCode, code });
const object = (properties) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const optionalText = { type: ["string", "null"] };
const clean = (value, limit) => typeof value === "string" ? value.trim().replace(/\0/g, "").slice(0, limit) : "";

export function faceTurn({ language, sharedContext, transcript }) {
  return {
    name: "face_turn", maxOutputTokens: 250,
    instructions: facilitatorInstructions(language) + " Return say as null when you choose silence, and suggestPause as true only when you suggest a break.",
    schema: object({ say: optionalText, suggestPause: { type: "boolean" } }),
    input: JSON.stringify({ sharedContext, transcript }),
  };
}

export function createFaceToFaceRouter({ store, mediator, voiceCalls, emit = () => {}, tell = () => {}, notify = async () => {}, clock = Date.now }) {
  const router = express.Router();
  const timers = new Map(), generating = new Map(), signals = new Map();
  router.finish = (call) => {
    if (!faceLive(call)) {
      clearTimeout(timers.get(call.id)); timers.delete(call.id);
      generating.get(call.id)?.abort(); signals.delete(call.id);
    }
    if (faceSummaryDue(call, clock())) void summarize(call).catch(() => {});
    if (!faceLive(call) || call.pausedUntil > clock()) return voiceCalls.stopFaceRealtime({ faceCallId: call.id });
  };
  const emitResult = (result) => {
    emitFace(result, emit);
    return router.finish(result.call);
  };
  const member = async (db, userId, id = null) => {
    const ctx = await db.getRelationshipContext(userId);
    if (!hasPair(ctx)) throw error(409, "pairing_required");
    if (!id) return { ctx };
    const call = await db.getRelationshipRecordForUser(FACE_CALLS, id, userId);
    if (!ownsFace(call, ctx, userId)) throw error(404, "face_not_found");
    return { ctx, call };
  };
  const transact = async (userId, id, work) => {
    const { ctx } = await member(store, userId);
    return store.transaction(roomKey(ctx), async (tx) => {
      const fresh = await member(tx, userId, id);
      return work(tx, fresh.call, fresh.ctx);
    });
  };
  const recover = async (call, userId) => {
    if (!faceExpired(call, clock())) return call;
    const result = await transact(userId, call.id, async (tx, current) => faceExpired(current, clock()) ? endFace(tx, current, { now: clock() }) : { call: current });
    await emitResult(result);
    return result.call;
  };
  const alarm = (call) => {
    clearTimeout(timers.get(call.id));
    if (!faceLive(call)) return;
    const wake = () => { timers.delete(call.id); void recover(call, call.ownerUserId).catch(() => {}); };
    const timer = setTimeout(wake, Math.max(1, (call.status === "ringing" ? call.ringUntil : call.deadline) - clock()));
    timer.unref?.(); timers.set(call.id, timer);
  };
  const canSpeak = (call, userId) => call.mode === "two" || call.hostId === userId;
  const speakerOf = (call, userId, chosen) => call.mode === "same" && call.hostId === userId && call.memberIds.includes(chosen) ? chosen : userId;
  const ask = async (call, userId, params, signal) => {
    for (const id of call.memberIds) await requireAiPermission(store, id, call.language);
    signal.throwIfAborted();
    return asAiUser({ userId, language: call.language }, () => mediator.structured({ ...params, signal, maxRetries: 0 }));
  };
  const present = (call, userId) => ({ call: call ? projectFace(call, userId, clock()) : null });
  async function summarize(finished) {
    const userId = finished.ownerUserId;
    const claim = clock() + 60_000;
    const call = await transact(userId, finished.id, (tx, current) => faceSummaryDue(current, clock()) ?
      saveFace(tx, current, (draft) => { draft.summaryState = claim; }) : null);
    if (!call) return;
    let summary = null;
    try {
      const transcript = call.rows.map(({ speakerId, text }) => ({ speaker: speakerId ? call.memberIds.indexOf(speakerId) + 1 : "Ourever", text }));
      const result = await ask(call, userId, {
        name: "face_summary", maxOutputTokens: 600,
        instructions: facilitatorInstructions(call.language) + " The call has ended. Summarize each person's expressed needs in their own words and any genuine common ground. Use null for missing information. Include at most one next step that both actually chose; use null if none. For threats, control, or violence, omit any shared next step. The numbered speakers match the two names in order.",
        schema: object({ firstNeed: optionalText, secondNeed: optionalText, common: optionalText, nextStep: optionalText }),
        input: JSON.stringify({ names: call.memberIds.map((id) => call.names[id]), transcript }),
      }, AbortSignal.timeout(40_000));
      summary = {
        needs: Object.fromEntries(call.memberIds.map((id, index) => [id, clean(index ? result.secondNeed : result.firstNeed, 600)]).filter(([, text]) => text)),
        common: clean(result.common, 600), nextStep: clean(result.nextStep, 500),
      };
    } catch { /* Keep named captions available if the summary fails. */ }
    const final = await transact(userId, call.id, (tx, current) => current.summaryState === claim && current.version === call.version && !current.deleteAt ?
      saveFaceSummary(tx, current, summary, clock()) : { call: current });
    emitResult(final);
  }
  router.use("/face-to-face", (req, res, next) => req.auth ? next() : res.status(401).json({ code: "sign_in_required" }));

  router.get("/face-to-face", async (req, res) => {
    const userId = req.auth.user.id;
    const { ctx } = await member(store, userId);
    const entries = (await store.listRelationshipRecordsForUser(FACE_CALLS, userId)).filter((call) => ownsFace(call, ctx, userId) && faceLive(call));
    const call = entries.length ? await recover(entries.at(-1), userId) : null;
    if (faceLive(call) && !timers.has(call.id)) alarm(call);
    res.json(present(faceLive(call) ? call : null, userId));
  });

  router.get("/face-to-face/:id", async (req, res) => {
    const userId = req.auth.user.id;
    const { call } = await member(store, userId, req.params.id);
    const current = await recover(call, userId);
    await router.finish(current);
    res.json(present(current, userId));
  });

  router.post("/face-to-face", async (req, res) => {
    const userId = req.auth.user.id;
    const { mode, requestId } = req.body || {};
    if (!["two", "same"].includes(mode) || !ID.test(requestId || "")) throw error(400, "face_invalid");
    const language = ["zh", "en", "es"].includes(req.body.language) ? req.body.language : "en";
    const result = await transact(userId, null, async (tx, _call, ctx) => {
      const now = clock(), relationshipId = ctx.relationship.id;
      const existing = (await tx.listRelationshipRecordsForUser(FACE_CALLS, userId)).filter((item) => ownsFace(item, ctx, userId));
      const repeat = existing.find((item) => item.ownerUserId === userId && item.requestId === requestId);
      if (repeat) return { call: repeat };
      const active = existing.find(faceLive);
      if (active && !faceExpired(active, now)) return { call: active };
      const expired = active ? await endFace(tx, active, { now }) : null;
      const used = existing.filter((item) => item.startedAt && item.startedAt > now - DAY).reduce((sum, item) => sum + Math.max(0, Math.min(CALL_TIME, (item.endedAt || now) - item.startedAt - (item.pauseSpent || 0))), 0);
      const allowance = Math.min(CALL_TIME, DAILY_TIME - used);
      if (allowance < 60_000) throw error(429, "voice_daily_limit");
      const memberIds = ctx.members.map((entry) => entry.userId);
      const names = Object.fromEntries(ctx.members.map((entry, index) => [entry.userId, entry.user?.name || ({ zh: "成员", en: "Partner", es: "Integrante" }[language] + ` ${index + 1}`)]));
      if (names[memberIds[0]].trim().toLowerCase() === names[memberIds[1]].trim().toLowerCase()) {
        memberIds.forEach((id, index) => { names[id] += ` (${index + 1})`; });
      }
      const record = createRelationshipRecord({
        relationshipId, userId, visibility: "shared", aiAccessScope: "joint", approvalPolicy: "both",
        status: mode === "same" ? "active" : "ringing", requestId, mode, hostId: userId, peerEpoch: 0, allowance,
        startedAt: mode === "same" ? now : null, ringUntil: mode === "two" ? now + RING_TIME : null,
        deadline: mode === "same" ? now + allowance : null, memberIds, names, language, rows: [],
      });
      await tx.createRelationshipRecord(FACE_CALLS, record);
      return { call: record, created: true, expired };
    });
    if (result.expired) await emitResult(result.expired);
    if (result.created) {
      emitResult(result); alarm(result.call);
      if (mode === "two") void Promise.resolve(notify(other(result.call, userId), { body: togetherI18n((lang) => invitationWords(lang, result.call.names[userId], "ringing")), url: "/?channel=us", tag: `face-${result.call.relationshipId}` })).catch(() => {});
    }
    res.status(result.created ? 201 : 200).json(present(result.call, userId));
  });

  router.post("/face-to-face/:id/action", async (req, res) => {
    const userId = req.auth.user.id, id = req.params.id;
    const { action, value, speakerId: chosen, turnId } = req.body || {};
    const result = await transact(userId, id, async (tx, call) => {
      const now = clock();
      if (faceExpired(call, now)) return endFace(tx, call, { now });
      const update = async (change) => ({ call: await saveFace(tx, call, change, userId) });
      if (["join", "decline"].includes(action)) {
        if (call.ownerUserId === userId) throw error(403, "face_invalid");
        if (call.status !== "ringing") return { call };
        const changed = await saveFace(tx, call, (draft) => { draft.status = action === "join" ? "active" : "declined"; if (action === "join") { draft.startedAt = now; draft.deadline = now + call.allowance; } });
        return { call: changed, conversation: (await faceInviteOutcome(tx, changed, action === "join" ? "joined" : "declined")).conversation };
      }
      if (action === "end") return endFace(tx, call, { now, actor: userId });
      if (action === "undo" || action === "delete") {
        const undo = action === "undo";
        if (undo ? call.deletedBy !== userId || !(call.deleteAt > now) : call.status !== "ended" || call.deleteAt) throw error(409, "face_invalid");
        const memoryId = "face-history:" + id;
        const memory = await tx.getRelationshipRecordForUser("memories", memoryId, userId) &&
          await tx.updateRelationshipRecordForUser("memories", memoryId, userId, (draft) => { draft.archivedAt = undo ? null : new Date(now).toISOString(); });
        return { ...await update((draft) => {
          draft.deleteAt = undo ? null : now + UNDO_TIME;
          draft.deletedBy = undo ? null : userId;
          if (!undo && typeof draft.summaryState === "number") draft.summaryState = "failed";
          if (undo && !draft.summary && draft.rows.some((row) => row.speakerId)) draft.summaryState = "pending";
        }), memory };
      }
      if (action === "agreement" && call.status === "ended" && !call.deleteAt && call.summary?.nextStep) {
        if (call.agreementId) return { call };
        const { nextStep } = call.summary;
        const agreement = await draftAgreementFromTogether(tx, { relationshipId: call.relationshipId, userId, values: { title: faceTitle(call.language), summary: nextStep, terms: [nextStep] }, source: "voice", language: call.language, sourceCallId: call.id });
        return { ...await update((draft) => { draft.agreementId = agreement.id; }), agreement };
      }
      if (call.status !== "active") throw error(409, "face_ended");
      const paused = call.pausedUntil > now;
      if (action === "pause") {
        if (paused) return { call };
        const duration = [5, 10, 20].includes(value) ? value : 10;
        return update((draft) => { const delay = duration * 60_000; draft.pausedUntil = now + delay; draft.pauseSpent = (draft.pauseSpent || 0) + delay; draft.deadline += delay; draft.pauseSuggested = false; draft.pending = null; draft.speaking = {}; });
      }
      if (action === "resume") {
        if (!paused) return { call };
        return update((draft) => { const remaining = draft.pausedUntil - now; draft.deadline -= remaining; draft.pauseSpent -= remaining; draft.pausedUntil = null; });
      }
      if (action === "same" && call.mode === "two") return update((draft) => { draft.mode = "same"; draft.hostId = userId; draft.peerEpoch += 1; });
      if (action === "reconnect") return call.mode === "two" ? update((draft) => { draft.peerEpoch += 1; }) : { call };
      if (paused) throw error(409, "face_paused");
      if (!canSpeak(call, userId)) throw error(403, "face_invalid");
      const speakerId = speakerOf(call, userId, chosen);
      if (action === "speaking") return update((draft) => { draft.speaking = { ...draft.speaking, [speakerId]: value === "stop" ? now : now + 8000 }; });
      const agent = action === "agent" && call.mode === "same";
      const line = clean(value, 1200);
      if ((!agent && action !== "say") || !ID.test(turnId || "") || !line) throw error(400, "face_invalid");
      if (call.rows.some((row) => row.id === turnId)) return { call };
      if (call.pending?.until > now) throw error(409, "face_processing");
      if (call.rows.length >= 500) throw error(429, "face_caption_limit");
      const turn = call.mode === "two" ? { id: turnId, until: now + 28_000 } : null;
      return { ...await update((draft) => {
        draft.rows.push({ id: turnId, speakerId: agent ? null : speakerId, text: line });
        draft.speaking = { ...draft.speaking, [speakerId]: now };
        draft.pending = turn;
      }), turn };
    });
    if (action === "pause") generating.get(id)?.abort();
    await emitResult(result);
    if (action === "same" && result.call.mode === "same") await voiceCalls.stopFaceRealtime({ faceCallId: id, mode: "two" });
    if (["join", "pause", "resume"].includes(action)) alarm(result.call);
    if (!result.turn) return res.json(present(result.call, userId));

    const controller = new AbortController();
    generating.set(id, controller);
    let reply = null, aiError = null;
    try {
      const call = result.call;
      const transcript = namedFaceRows(call, call.rows.slice(-24));
      const sharedContext = await faceContext(store, userId, call, transcript.at(-1).text);
      reply = await ask(call, userId, faceTurn({ language: call.language, sharedContext, transcript }), AbortSignal.any([controller.signal, AbortSignal.timeout(24_000)]));
    } catch (failure) { aiError = failure?.cost ? "quota" : "unavailable"; }
    finally { if (generating.get(id) === controller) generating.delete(id); }
    const final = await transact(userId, id, async (tx, call) => {
      if (call.status !== "active" || call.pending?.id !== turnId) return { call };
      if (faceExpired(call, clock())) return endFace(tx, call, { now: clock() });
      return { call: await saveFace(tx, call, (draft) => {
        const text = clean(reply?.say, 600);
        if (text) draft.rows.push({ id: "reply-" + turnId, speakerId: null, text });
        Object.assign(draft, { pending: null, aiError, pauseSuggested: reply?.suggestPause === true });
      }) };
    });
    await emitResult(final);
    res.json(present(final.call, userId));
  });

  // SDP stays short-lived and only the other authenticated participant receives it. SSE carries an invalidation without SDP.
  router.route("/face-to-face/:id/signal").get(async (req, res) => {
    const userId = req.auth.user.id;
    const { call } = await member(store, userId, req.params.id);
    const mailbox = signals.get(call.id);
    res.json({ epoch: call.peerEpoch, signal: call.status === "active" && !faceExpired(call, clock()) && mailbox?.epoch === call.peerEpoch ? mailbox[other(call, userId)] || null : null });
  }).post(async (req, res) => {
    const userId = req.auth.user.id;
    const { call } = await member(store, userId, req.params.id);
    const { epoch, type, sdp } = req.body || {};
    if (call.status !== "active" || call.mode !== "two" || faceExpired(call, clock()) || epoch !== call.peerEpoch) throw error(409, "face_signal_stale");
    if (type !== (userId === call.hostId ? "offer" : "answer") || typeof sdp !== "string" || sdp.length > 64_000 || !sdp.startsWith("v=0")) throw error(400, "face_invalid");
    const current = signals.get(call.id);
    const mailbox = current?.epoch === epoch ? current : { epoch };
    mailbox[userId] = { type, sdp };
    signals.set(call.id, mailbox);
    tell([other(call, userId)], { eventType: "face.signal", objectId: call.id, version: epoch });
    res.status(204).end();
  });

  router.post("/face-to-face/:id/realtime", express.text({ type: "application/sdp", limit: "64kb" }), async (req, res) => {
    const userId = req.auth.user.id;
    const sdp = req.body;
    if (typeof sdp !== "string" || !sdp.startsWith("v=0")) throw error(400, "face_invalid");
    const { sdp: answer } = await voiceCalls.startFaceRealtime({ faceCallId: req.params.id, userId, mode: "two", sdp, requestId: createHash("sha256").update(sdp).digest("hex") });
    res.type("application/sdp").send(answer);
  });

  router.use((error, _req, res, next) => {
    if (!error.statusCode) return next(error);
    const code = error.cost ? "voice_daily_limit" : error.code || (/^voice_/.test(error.message) ? error.message : "face_unavailable");
    res.status(error.statusCode).json({ code, error: code });
  });
  return router;
}
