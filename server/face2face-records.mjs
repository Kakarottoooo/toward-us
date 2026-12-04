import { createRelationshipRecord } from "./relationship-domain.mjs";
import { appendTogetherMessage, buildTogetherContext, togetherI18n } from "./together-domain.mjs";

export const FACE_CALLS = "faceToFaceCalls";
export const DAY = 86_400_000;
export const CALL_TIME = 30 * 60_000;
export const DAILY_TIME = 90 * 60_000;
export const RING_TIME = 60_000;
export const UNDO_TIME = 8_000;
export const faceLive = (call) => ["ringing", "active"].includes(call?.status);
export const faceSummaryDue = (call, now) => call.status === "ended" && !call.deleteAt && !call.summary
  && (call.summaryState === "pending" || (typeof call.summaryState === "number" && call.summaryState <= now));
export const hasPair = (context) => context?.relationship.status === "active" && context.members.length === 2;
export const ownsFace = (call, context, userId) => call?.relationshipId === context?.relationship?.id && call?.memberIds?.includes(userId) && context.members.some((member) => member.userId === userId);
const say = (lang, zh, en, es) => ({ zh, en, es })[lang];

export function projectFace(call, userId, now) {
  const live = call.status === "active";
  const visible = !call.deleteAt;
  const ended = call.status === "ended" && visible;
  return {
    id: call.id, version: call.version, status: call.status, mode: call.mode, inviterId: call.ownerUserId,
    startedAt: call.startedAt, ringUntil: call.ringUntil, deadline: call.deadline, pausedUntil: call.pausedUntil > now ? call.pausedUntil : null,
    endedAt: call.endedAt, endedBy: call.endedBy, deleted: Boolean(call.deleteAt), undoUntil: call.deletedBy === userId && call.deleteAt > now ? call.deleteAt : null,
    peerEpoch: call.peerEpoch, language: call.language, names: call.names, members: call.memberIds, hostId: call.hostId,
    speakingIds: live ? Object.entries(call.speaking || {}).filter(([, until]) => until > now).map(([id]) => id) : [],
    rows: visible ? call.rows : [], working: live && call.pending?.until > now, aiError: live ? call.aiError : null,
    pauseSuggested: live && call.pauseSuggested, summary: ended ? call.summary : null,
    summarizing: ended && !call.summary && (faceSummaryDue(call, now) || call.summaryState > now),
    summaryFailed: ended && call.summaryState === "failed",
    agreementId: visible ? call.agreementId : null,
  };
}

export async function saveFace(tx, call, change, userId = call.ownerUserId) {
  return tx.updateRelationshipRecordForUser(FACE_CALLS, call.id, userId, (draft) => {
    change(draft);
    draft.version += 1;
  });
}

export function faceTitle(lang) { return say(lang, "当面说开", "Talk it through", "Hablemos cara a cara"); }

export const invitationWords = (lang, name, result, mine = false) => {
  if (mine) {
    if (result === "joined") return say(lang, "你发起的「当面说开」已接通。", "Your Talk It Through call connected.", "Se conectó tu llamada.");
    if (result === "declined") return say(lang, "你想和 TA 说开。晚点再聊。", "You invited your partner to talk it through. Try another time.", "Tú propusiste hablarlo con tu pareja. Será en otro momento.");
    if (result === "missed") return say(lang, "你想和 TA 说开，没接上。", "You invited your partner to talk it through. The call was missed.", "Tú propusiste hablarlo con tu pareja. No contestaron la llamada.");
    if (result === "canceled") return say(lang, "你取消了通话邀请。", "You canceled the call invitation.", "Tú cancelaste la invitación a la llamada.");
  }
  if (result === "joined") return say(lang, `${name} 发起的「当面说开」已接通。`, `${name}'s Talk It Through call connected.`, `Se conectó la llamada de ${name}.`);
  if (result === "declined") return say(lang, `${name} 想一起说开。晚点再聊。`, `${name} invited you to talk it through. Try another time.`, `${name} propuso hablar. Será en otro momento.`);
  if (result === "missed") return say(lang, `${name} 想一起说开，没接上。`, `${name} invited you to talk it through. The call was missed.`, `${name} propuso hablar. No se contestó la llamada.`);
  if (result === "canceled") return say(lang, `${name} 取消了通话邀请。`, `${name} canceled the call invitation.`, `${name} canceló la invitación a la llamada.`);
  return say(lang, `${name} 想和你一起说开。`, `${name} invited you to talk it through.`, `${name} quiere hablar contigo.`);
};

export async function faceInviteOutcome(tx, call, status) {
  const i18n = togetherI18n((lang) => invitationWords(lang, call.names[call.ownerUserId], status));
  return appendTogetherMessage(tx, { relationshipId: call.relationshipId, userId: call.ownerUserId, source: "voice", kind: "text", text: i18n[call.language], i18n, refs: [{ type: "face_invite", id: call.id, subject: call.ownerUserId, status }], noAi: true, handle: `face:${call.id}:invite` });
}

const inviteOutcomes = ["joined", "declined", "missed", "canceled"];

export async function personalizeFaceInvites(store, userId, messages) {
  return Promise.all(messages.map(async (line) => {
    if (line.role !== "agent" || line.source !== "voice" || !line.handle?.startsWith("face:") || !line.handle.endsWith(":invite")) return line;
    const ref = (line.refs || []).find(({ type }) => type === "face_invite");
    let status = ref?.subject === userId ? ref.status : null;
    if (!ref) {
      const call = await store.getRelationshipRecordForUser(FACE_CALLS, line.handle.split(":")[1], userId);
      if (call?.ownerUserId === userId) status = inviteOutcomes.find((result) => line.i18n?.en === invitationWords("en", call.names[userId], result));
    }
    if (!inviteOutcomes.includes(status)) return line;
    const i18n = togetherI18n((lang) => invitationWords(lang, "", status, true));
    return { ...line, i18n, text: i18n[Object.keys(i18n).find((lang) => line.i18n?.[lang] === line.text)] || i18n.en };
  }));
}

export async function endFace(tx, call, { now, actor = null, summarize = true } = {}) {
  if (!faceLive(call)) return { call };
  const status = call.status === "ringing" ? (actor ? "canceled" : "missed") : "ended";
  const record = await saveFace(tx, call, (draft) => Object.assign(draft, {
    status, endedAt: now, endedBy: actor, pending: null, speaking: {}, pausedUntil: null,
    summaryState: summarize && status === "ended" && call.rows.some((row) => row.speakerId) ? "pending" : "done",
  }));
  if (status !== "ended") return { call: record, conversation: (await faceInviteOutcome(tx, record, status)).conversation };
  const i18n = togetherI18n(faceTitle);
  const { conversation } = await appendTogetherMessage(tx, { relationshipId: call.relationshipId, userId: call.ownerUserId, source: "voice", kind: "call", text: i18n[call.language], i18n, refs: [{ type: "face_call", id: call.id }], noAi: true, handle: `face:${call.id}:record` });
  return { call: record, conversation };
}

export async function saveFaceSummary(tx, call, summary, now) {
  const needs = Object.entries(summary?.needs || {}).filter(([, need]) => need?.trim()).map(([id, need]) => `${call.names[id]} · ${need}`);
  const text = [...needs, summary?.common, summary?.nextStep].filter((line) => line?.trim()).join("\n");
  const updated = await saveFace(tx, call, (draft) => Object.assign(draft, { summary: text ? summary : null, summaryState: summary ? "done" : "failed" }));
  if (!text) return { call: updated };
  const memory = createRelationshipRecord({
    relationshipId: call.relationshipId, userId: call.ownerUserId, visibility: "shared", aiAccessScope: "joint", approvalPolicy: "both",
    kind: "profile", category: "history", subjectUserId: null, memberUserIds: call.memberIds,
    text, evidence: { channel: "together", callId: call.id, saidAt: new Date(now).toISOString() },
    provenance: { source: "face_to_face", callId: call.id, createdByUserId: call.ownerUserId, createdAt: new Date(now).toISOString() },
  });
  memory.id = `face-history:${call.id}`;
  await tx.createRelationshipRecord("memories", memory);
  return { call: updated, memory };
}

export function faceExpired(call, now) {
  return (call.status === "ringing" && call.ringUntil <= now) || (call.status === "active" && call.deadline <= now);
}

export async function endFaceCallsForPair(tx, relationshipId, now) {
  const ended = [];
  for (const call of await tx.listFaceCallsForJob({ relationshipId })) ended.push((await endFace(tx, call, { now, summarize: false })).call);
  return ended;
}

export async function tickFaceCalls({ store, now, emit = () => {}, onEnd }) {
  for (const entry of await store.listFaceCallsForJob({ now })) {
    try {
      const result = await store.transaction(`relationship:${entry.relationshipId}`, async (tx) => {
        if (entry.deleteAt) return tx.updatePurgedFaceCall(entry.id, entry.relationshipId, now);
        const userId = entry.ownerUserId;
        const ctx = await tx.getRelationshipContext(userId);
        const call = await tx.getRelationshipRecordForUser(FACE_CALLS, entry.id, userId);
        return hasPair(ctx) && ownsFace(call, ctx, userId) && faceExpired(call, now) ? endFace(tx, call, { now }) : null;
      });
      if (result) { emitFace(result, emit); await onEnd?.(result.call); }
    } catch (error) { console.error("Talk It Through scheduled update failed", error?.code || "error"); }
  }
}

export function emitFace({ call, conversation, memory, agreement }, emit) {
  if (call) emit(call, "face.updated");
  if (conversation) emit(conversation, "together.updated", null, call?.ownerUserId);
  if (memory) emit(memory, "memory.updated");
  if (agreement) emit(agreement, "agreement.updated");
}

// Only stable, authorized shared material. Do not hand the model a raw graph or an entire chat history.
export const namedFaceRows = (call, rows) => rows.map(({ speakerId, text }) => ({ speaker: call.names[speakerId] || "Ourever", text }));

export async function faceContext(store, userId, call, query = "") {
  const snapshot = await store.relationshipSnapshotForUser(userId);
  const agreements = (snapshot.agreements || []).filter((item) => item.aiAccessScope === "joint");
  const built = buildTogetherContext({ ...snapshot, agreements }, call.relationshipId, { userId, query });
  return {
    names: call.memberIds.map((id) => call.names[id]),
    earlierTalks: namedFaceRows(call, built.messages.slice(-12).map((line) => ({ speakerId: line.actorUserId, text: line.text.slice(0, 400) }))),
    agreements: built.activeAgreements.slice(0, 8).map(({ title, terms }) => ({ title, terms: terms.slice(0, 5).map((term) => term.slice(0, 300)) })),
    experiences: (snapshot.memories || []).filter((item) => item.relationshipId === call.relationshipId && item.visibility === "shared" && item.aiAccessScope === "joint" && item.kind === "profile" && item.category === "history" && item.status === "active" && !item.archivedAt && !item.deletedAt && !item.withdrawnAt && call.memberIds.every((id) => item.memberUserIds?.includes(id))).slice(-6).map((item) => item.text.slice(0, 600)),
    ...(call.mode === "same" && call.rows.length ? { currentTalk: namedFaceRows(call, call.rows.slice(-20)) } : {}),
  };
}
