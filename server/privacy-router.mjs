import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { rm } from "node:fs/promises";
import express from "express";
import { AI_NOTICE_VERSION, AI_PROVIDERS, acceptedAt } from "./ai-permission.mjs";
export { aiConsentAt } from "./ai-permission.mjs";
import { photoFile } from "./photo-store.mjs";
import { feedbackFile } from "./feedback-images.mjs";
import { importFile } from "./chat-import.mjs";
import { clearSessionCookie, hashPassword, nameWasChosen, normalizeEmail, validEmail, validPassword, verifyPassword } from "./auth.mjs";
import { canViewRecord, createRelationshipRecord, hideUnrevealedAnswers, projectRecord } from "./relationship-domain.mjs";
import { deleteReferralAccount } from "./referrals.mjs";
import { COLLECTION as MATCHES, viewMatch } from "./matches/index.mjs";
import { REWARD_LOCK } from "./reward-ledger.mjs";
import { createEmailSender, resetMessage } from "./email.mjs";
import { createAuthLimits, tooManyTries } from "./auth-limits.mjs";
import { requestLanguage } from "./request-language.mjs";
import { endFaceCallsForPair, hasPair } from "./face2face-records.mjs";

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
// The request's language, else the signed-in member's saved interface language, else the browser's, else zh.
const local = (req, zh, en, es) => { const language = requestLanguage(req); return language === "zh" ? zh : language === "es" ? es : en; };
const hiddenCollections = new Set(["accountSettings", "pushSubscriptions", "deliveryJobs", "deliveryPreferences", "productEvents", "nativePushDevices", "aiUsage", "referrals"]);

// Consent to third-party AI (App Review 5.1.2(i), founder 11-12 App Store prep): before anything this person writes, says
// or picks is sent to an outside AI provider, they agree to it explicitly; they can withdraw it in Settings. The time they
// agreed lives on their own private account settings, and each change is a consent event in their history.
export async function setAiConsent(tx, userId, agree, at = new Date().toISOString()) {
  const id = `account:${userId}`;
  const apply = (record) => { if (agree) { record.aiConsentAt = at; record.aiNoticeVersion = AI_NOTICE_VERSION; record.aiConsentProviders = AI_PROVIDERS; } else { delete record.aiConsentAt; delete record.aiNoticeVersion; delete record.aiConsentProviders; } };
  const current = await tx.getRelationshipRecordForUser("accountSettings", id, userId);
  if (current) await tx.updateRelationshipRecordForUser("accountSettings", id, userId, (record) => { apply(record); record.version += 1; });
  else { const record = createRelationshipRecord({ relationshipId: null, userId, visibility: "private", aiAccessScope: "none", privateRetentionDays: null }); record.id = id; apply(record); await tx.createRelationshipRecord("accountSettings", record); }
  await tx.createRelationshipRecord("consentEvents", createRelationshipRecord({ relationshipId: null, userId, visibility: "private", aiAccessScope: "none", aiNoticeVersion: AI_NOTICE_VERSION, eventType: agree ? "privacy.ai_consent_given" : "privacy.ai_consent_withdrawn", status: "recorded" }));
  return agree ? at : null;
}

export function createPrivacyRouter({ store, production = false, closeConnections = () => {}, onPairingEnded = async () => {}, onAiWithdrawal = async () => {}, email = createEmailSender(), oauthProviders, authLimits = createAuthLimits() }) {
  const router = express.Router(); const attempts = new Map();
  const limited = (key) => {
    const now = Date.now(); const recent = (attempts.get(key) || []).filter((at) => at > now - 15 * 60_000);
    if (recent.length >= 6) return true;
    recent.push(now); attempts.set(key, recent);
    if (attempts.size > 5000) for (const [candidate, times] of attempts) if (times.every((at) => at < now - 15 * 60_000)) attempts.delete(candidate);
    return false;
  };
  const settings = async (userId, tx = store) => (await tx.getRelationshipRecordForUser("accountSettings", `account:${userId}`, userId)) || null;
  const updateSettings = async (userId, updater, tx = store) => {
    const current = await settings(userId, tx);
    if (current) return tx.updateRelationshipRecordForUser("accountSettings", current.id, userId, (record) => { updater(record); record.version += 1; });
    const record = createRelationshipRecord({ relationshipId: null, userId, visibility: "private", aiAccessScope: "none", privateRetentionDays: null });
    record.id = `account:${userId}`; updater(record); return tx.createRelationshipRecord("accountSettings", record);
  };
  const reauthenticate = async (req, tx) => {
    if (limited(`reauth:${req.ip}:${req.auth.user.id}`)) throw fail(429, local(req, "尝试过多，请稍后再试。", "Too many attempts. Try later.", "Demasiados intentos. Inténtalo más tarde."));
    const user = await tx.getUserForUpdate(req.auth.user.id);
    if (user?.passwordHash === "federated" && req.auth.session.provider &&
        Date.now() - Date.parse(req.auth.session.createdAt) <= 5 * 60_000) {
      attempts.delete(`reauth:${req.ip}:${user.id}`);
      return;
    }
    if (user?.passwordHash === "federated") throw fail(403, local(req, "请退出并使用原登录方式重新登录，然后在五分钟内重试。", "Sign out and sign in again with your provider, then retry within five minutes.", "Cierra la sesión y vuelve a entrar con tu proveedor. Reinténtalo en los cinco minutos siguientes."));
    if (!user || !await verifyPassword(String(req.body?.password || ""), user.passwordHash)) throw Object.assign(fail(403, local(req, "这个密码不对。", "That password isn't right.", "Esa contraseña no es correcta.")), { code: "wrong_password" });
    attempts.delete(`reauth:${req.ip}:${req.auth.user.id}`);
  };
  const confirm = (req) => { if (req.body?.confirm !== true) throw fail(400, local(req, "请明确确认这项操作。", "Explicit confirmation is required.", "Se requiere una confirmación explícita.")); };
  const audit = async (tx, userId, eventType, extras = {}) => tx.createRelationshipRecord("consentEvents", createRelationshipRecord({ relationshipId: null, userId, visibility: "private", aiAccessScope: "none", eventType, status: "recorded", ...extras }));
  // Seconds until every [key, max] may try again, at most `max` tries each in 15 minutes; 0 means go, and the try counts
  // against all of them (a blocked try counts against none, so hammering one bucket can't drain the others).
  const waitFor = (limits) => {
    const now = Date.now(); const recent = limits.map(([key]) => (attempts.get(key) || []).filter((at) => at > now - 15 * 60_000));
    const wait = Math.max(0, ...limits.map(([, max], index) => recent[index].length >= max ? Math.max(1, Math.ceil((recent[index][recent[index].length - max] + 15 * 60_000 - now) / 1000)) : 0));
    if (!wait) limits.forEach(([key], index) => attempts.set(key, [...recent[index], now]));
    return wait;
  };
  // A recovery code is hex, shown in dashed groups of 8; typed back with any case, spaces or dashes it still matches (QA round 3).
  // Limited per account from one network (QA round 4: one IP-wide limit locked out a second person on the same Wi-Fi), with
  // a looser cap per network against spraying; the answer says how long to wait.
  // QA round 5: a too-short new password is refused before anything counts, and guesses on one account from rotating
  // networks back off exponentially (with the wait shown) instead of a fixed lock; email reset stays open throughout.
  router.post("/auth/recover", async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!validPassword(req.body?.password)) throw fail(400, local(req, "新密码需要10–128个字符。", "Use 10–128 characters for the new password.", "Usa entre 10 y 128 caracteres para la nueva contraseña."));
    const wait = authLimits.recoveryWait(email) || waitFor([[`recovery:${req.ip}:${hash(email)}`, 6], [`recovery-ip:${req.ip}`, 30]]);
    if (wait) return res.status(429).set("Retry-After", String(wait)).json({ code: "rate_limited", retryAfter: wait, retryAfterSeconds: wait, error: tooManyTries(local(req, "zh", "en", "es"), wait) });
    const user = await store.getUserByEmail(email);
    const result = user && await store.transaction(`user:${user.id}`, async (tx) => {
      const liveUser = await tx.getUserForUpdate(user.id); if (!liveUser || liveUser.email !== email || liveUser.passwordHash === "deleted") return false;
      const current = await settings(user.id, tx);
      // NFKC first: a code typed on a full-width (CJK) keyboard is the same letters and digits (QA round 4).
      const provided = hash(String(req.body?.recoveryCode || "").normalize("NFKC").toLowerCase().replace(/[\s\-\u2010-\u2015\u2212\u30fc_.]/g, ""));
      const expected = current?.recoveryCodeHash || "0".repeat(64);
      if (!timingSafeEqual(Buffer.from(provided, "hex"), Buffer.from(expected, "hex")) || !current?.recoveryCodeHash) return false;
      await tx.updateUserPassword(user.id, await hashPassword(req.body.password));
      await tx.deleteUserSessions(user.id);
      await updateSettings(user.id, (record) => { delete record.recoveryCodeHash; delete record.widgetToken; record.recoveryUsedAt = new Date().toISOString(); }, tx);
      await audit(tx, user.id, "account.recovered"); return true;
    });
    if (!result) authLimits.recoveryFailed(email); else authLimits.passwordReset(email);
    if (!result) throw fail(401, local(req, "邮箱或恢复码不正确，或恢复码已被使用。", "Email or recovery code is invalid, or the code was already used.", "El correo o código es incorrecto, o el código ya se utilizó."));
    closeConnections([user.id]); clearSessionCookie(res, production); res.status(204).end();
  });
  // Password reset by email. The token is "<userId>.<secret>"; only sha256(secret) is stored, on the owner's private accountSettings record.
  const RESET_TTL_MS = 30 * 60_000; const resetRequests = new Map();
  const resetLimited = (key, max, cooldownMs = 0) => {
    const now = Date.now(); const recent = (resetRequests.get(key) || []).filter((at) => at > now - 3_600_000);
    const over = recent.length >= max || (recent.length > 0 && now - recent.at(-1) < cooldownMs);
    if (!over) recent.push(now);
    resetRequests.set(key, recent);
    if (resetRequests.size > 5000) for (const [candidate, times] of resetRequests) if (times.every((at) => at < now - 3_600_000)) resetRequests.delete(candidate);
    return over;
  };
  router.post("/auth/reset-request", async (req, res) => {
    const base = process.env.TOWARD_US_BASE_URL || (production ? "" : `${req.protocol}://${req.get("host")}`);
    const url = URL.canParse(base) ? new URL(base) : null;
    if (!email.configured || !url || !(production ? url.protocol === "https:" : ["http:", "https:"].includes(url.protocol)))
      throw fail(503, local(req, "暂时无法发送重设邮件，请稍后重试。", "Reset email is temporarily unavailable. Try again later.", "El correo de recuperación no está disponible. Vuelve a intentarlo más tarde."));
    const address = normalizeEmail(req.body?.email);
    // Count each IP before allocating an address bucket. Registered and unknown addresses follow the same limits.
    const eligible = !resetLimited(`ip:${req.ip}`, 20) && validEmail(address) && !resetLimited(`email:${hash(address)}`, 3, 30_000);
    const user = eligible ? await store.getUserByEmail(address) : null;
    if (user && user.email === address && user.passwordHash !== "deleted") {
      const secret = randomBytes(32).toString("base64url");
      const issued = await store.transaction(`user:${user.id}`, async (tx) => {
        const live = await tx.getUserForUpdate(user.id);
        if (!live || live.email !== address || live.passwordHash === "deleted") return false;
        await updateSettings(user.id, (record) => { record.passwordReset = { hash: hash(secret), expiresAt: new Date(Date.now() + RESET_TTL_MS).toISOString() }; }, tx);
        return true;
      });
      if (issued) {
        // A fragment stays out of HTTP access logs when the recipient opens the link.
        const link = `${url.origin}/#reset=${user.id}.${secret}`;
        const language = ["zh", "en", "es"].includes(req.body?.language) ? req.body.language : user.language || "zh";
        // Reply independently of the provider's latency or delivery outcome.
        void Promise.resolve().then(() => email.send({ to: address, link, ...resetMessage(language, link) })).catch(() => console.error("[email] password reset delivery failed"));
      }
    }
    res.json({ ok: true });
  });
  router.post("/auth/reset", async (req, res) => {
    if (limited(`reset:${req.ip}`)) throw fail(429, local(req, "尝试过多，请稍后再试。", "Too many attempts. Try later.", "Demasiados intentos. Inténtalo más tarde."));
    if (!validPassword(req.body?.password)) throw fail(400, local(req, "新密码需要10–128个字符。", "Use 10–128 characters for the new password.", "Usa entre 10 y 128 caracteres para la nueva contraseña."));
    const invalid = () => fail(400, local(req, "这个重设链接无效或已过期，请重新申请。", "This reset link is invalid or has expired. Request a new one.", "Este enlace no es válido o ya caducó. Solicita uno nuevo."));
    const [userId, secret, ...extra] = String(req.body?.token || "").split(".");
    if (!userId || !secret || extra.length || userId.length > 80 || secret.length > 80) throw invalid();
    const done = await store.transaction(`user:${userId}`, async (tx) => {
      const liveUser = await tx.getUserForUpdate(userId); if (!liveUser || liveUser.passwordHash === "deleted") return false;
      const reset = (await settings(userId, tx))?.passwordReset;
      if (!reset?.hash || !(Date.parse(reset.expiresAt) > Date.now())) return false;
      if (!timingSafeEqual(Buffer.from(hash(secret), "hex"), Buffer.from(reset.hash, "hex"))) return false;
      await tx.updateUserPassword(userId, await hashPassword(req.body.password));
      // Mailbox recovery supersedes a Google account that could only attest to historical control of this address.
      await tx.deleteUnverifiedGoogleIdentity(userId);
      await tx.deleteUserSessions(userId);
      await updateSettings(userId, (record) => { delete record.passwordReset; delete record.widgetToken; }, tx);
      await audit(tx, userId, "account.password_reset"); return liveUser.email;
    });
    if (!done) throw invalid();
    // Proving the mailbox clears any sign-in or recovery backoff on this account.
    authLimits.passwordReset(done);
    closeConnections([userId]); clearSessionCookie(res, production); res.status(204).end();
  });
  router.use("/privacy", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    return req.auth ? next() : res.status(401).json({ error: local(req, "请先登录。", "Please sign in.", "Inicia sesión.") });
  });
  // This salutation is private to the member. Account names and invitations keep their verified profile name.
  // A member whose account name the server made up ("我", an email's local part) gets the name they gave first run as their
  // account name too, so the partner sees it (QA round 6, finding 3). Members who answered before this fix are caught up here.
  router.route("/privacy/us-intro").get(async (req, res) => {
    const userId = req.auth.user.id, context = await store.getRelationshipContext(userId);
    const invited = hasPair(context) && context.members.some((member) => member.userId === userId && member.role === "B");
    res.json({ show: Boolean(invited && (await settings(userId))?.usIntroRelationshipId !== context.relationship.id) });
  }).put(async (req, res) => {
    const userId = req.auth.user.id, context = await store.getRelationshipContext(userId);
    if (!hasPair(context) || context.relationship.id !== req.body?.relationshipId || !context.members.some((member) => member.userId === userId && member.role === "B")) {
      return res.sendStatus(409);
    }
    await store.transaction(`account:${userId}`, (tx) => updateSettings(userId, (record) => { record.usIntroRelationshipId = context.relationship.id; }, tx));
    res.sendStatus(204);
  });

  router.get("/privacy/first-run", async (req, res) => {
    const record = await settings(req.auth.user.id);
    if (record?.firstRunName && !nameWasChosen(req.auth.user)) {
      const userId = req.auth.user.id;
      await store.transaction(`user:${userId}`, async tx => { const user = await tx.getUserForUpdate(userId); if (user && !nameWasChosen(user)) await tx.updateUserName(userId, record.firstRunName); });
    }
    res.json({ preferredName: record?.firstRunName || "", completed: Boolean(record?.firstRunCompletedAt) });
  });
  router.put("/privacy/first-run", async (req, res) => {
    const { preferredName } = req.body || {};
    if (typeof preferredName !== "string" || !preferredName.trim() || preferredName.trim().length > 24)
      return res.status(400).json({ code: "invalid_display_name" });
    const userId = req.auth.user.id;
    await store.transaction(`user:${userId}`, async tx => {
      await updateSettings(userId, record => {
        record.firstRunName = preferredName.trim();
        record.firstRunCompletedAt ||= new Date().toISOString();
      }, tx);
      const user = await tx.getUserForUpdate(userId);
      if (user && !nameWasChosen(user)) await tx.updateUserName(userId, preferredName.trim());
    });
    res.status(204).end();
  });
  router.patch("/privacy/account", async (req, res) => {
    const userId = req.auth.user.id;
    const { name, newPassword } = req.body || {};
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.trim().length > 24))
      return res.status(400).json({ code: "invalid_display_name" });
    if (newPassword !== undefined && !validPassword(newPassword))
      return res.status(400).json({ code: "invalid_password_length" });
    if (name === undefined && newPassword === undefined) return res.status(400).json({ code: "invalid_input" });
    await store.transaction(`user:${userId}`, async tx => {
      // A new display name is everyday profile editing, like the private salutation above; only a password change
      // re-checks the current password (or a fresh provider sign-in).
      if (newPassword !== undefined) await reauthenticate(req, tx);
      if (name !== undefined) await tx.updateUserName(userId, name.trim());
      if (newPassword !== undefined) {
        await tx.updateUserPassword(userId, await hashPassword(newPassword));
        await tx.deleteUserSessions(userId, req.auth.session.id);
        await updateSettings(userId, record => { delete record.passwordReset; delete record.widgetToken; }, tx);
      }
    });
    if (newPassword !== undefined) closeConnections([userId]);
    res.status(204).end();
  });
  router.get("/privacy", async (req, res) => {
    const userId = req.auth.user.id; const current = await settings(userId); const snapshot = await store.getPrivacySnapshot(userId);
    const privateCount = Object.entries(snapshot.graph).filter(([collection]) => !hiddenCollections.has(collection) && collection !== "consentEvents").reduce((count, [, records]) => count + records.filter((record) => record.ownerUserId === userId && ["private", "private_surprise"].includes(record.visibility)).length, 0);
    res.json({ privateRetentionDays: current?.privateRetentionDays ?? null, recoveryEnabled: Boolean(current?.recoveryCodeHash), privateCount, aiConsentAt: acceptedAt(current), aiProviders: AI_PROVIDERS,
      relationships: snapshot.relationships,
      sharedSummaries: snapshot.graph.summaries.filter((record) => record.ownerUserId === userId).map(({ id, relationshipId, issueId, text, version, status, aiAccessScope, withdrawnAt }) => ({ id, relationshipId, issueId, text, version, status, aiAccessScope, withdrawnAt })),
      consentHistory: snapshot.graph.consentEvents.filter((record) => record.ownerUserId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50).map(({ eventType, createdAt, objectId, sourceVersion }) => ({ eventType, createdAt, objectId, sourceVersion })),
    });
  });
  // 「Pinky 能看到什么」(founder 11-07, trust you can see): counts of everything the AI can draw on for this member, in one
  // place, with nothing of its content. The partner's private material is never counted here: it is never theirs to see.
  router.get("/privacy/ai-access", async (req, res) => {
    const userId = req.auth.user.id;
    const snapshot = await store.relationshipSnapshotForUser(userId);
    const context = await store.getRelationshipContext(userId);
    const relationshipId = context?.relationship?.status === "active" ? context.relationship.id : null;
    const live = (collection) => (snapshot[collection] || []).filter((record) => !record.archivedAt && !record.withdrawnAt && canViewRecord(record, userId));
    const mine = (collection) => live(collection).filter((record) => record.ownerUserId === userId);
    const memories = live("memories"), own = memories.filter((record) => record.ownerUserId === userId && record.visibility === "private");
    const us = relationshipId ? (snapshot.togetherConversations || []).find((record) => record.relationshipId === relationshipId) : null;
    res.json({
      paired: Boolean(relationshipId),
      facts: { used: own.filter((record) => record.aiAccessScope !== "none").length, off: own.filter((record) => record.aiAccessScope === "none").length, together: memories.filter((record) => record.visibility !== "private").length },
      privateChat: mine("privateAgentThreads").filter((record) => record.intentType === "assistant").reduce((count, record) => count + (record.messages || []).length, 0),
      us: us ? (us.messages || []).length : 0,
      imports: mine("chatImports").length,
      photos: mine("photos").length,
      checkins: mine("checkins").length,
      reminders: mine("reminders").length,
      privateItems: mine("spaceItems").filter((record) => record.visibility === "private").length,
      sharedByYou: (snapshot.consentEvents || []).filter((record) => record.ownerUserId === userId).length,
    });
  });
  router.patch("/privacy", async (req, res) => {
    const days = req.body?.privateRetentionDays;
    if (![null, 7, 30, 90, 365].includes(days)) throw fail(400, "Unsupported retention period.");
    confirm(req);
    await store.transaction(`user:${req.auth.user.id}`, async (tx) => {
      await reauthenticate(req, tx);
      await updateSettings(req.auth.user.id, (record) => { record.privateRetentionDays = days; }, tx);
      await audit(tx, req.auth.user.id, "privacy.retention_changed", { privateRetentionDays: days });
    }); res.json({ privateRetentionDays: days });
  });
  router.post("/privacy/recovery-code", async (req, res) => {
    const code = randomBytes(24).toString("hex");
    await store.transaction(`user:${req.auth.user.id}`, async (tx) => {
      await reauthenticate(req, tx);
      await updateSettings(req.auth.user.id, (record) => { record.recoveryCodeHash = hash(code); record.recoveryCreatedAt = new Date().toISOString(); }, tx);
      await audit(tx, req.auth.user.id, "account.recovery_code_rotated");
    });
    res.json({ recoveryCode: code.match(/.{1,8}/g).join("-"), shownOnce: true });
  });
  router.post("/privacy/ai-consent", async (req, res) => {
    if (req.body?.agree === true && req.body.noticeVersion !== AI_NOTICE_VERSION) throw fail(409, local(req, "请阅读当前版本的授权说明。", "Read the current permission notice first.", "Lee primero el aviso de permiso vigente."));
    if (typeof req.body?.agree !== "boolean") throw fail(400, local(req, "请选择同意或不同意。", "Choose agree or not.", "Elige si aceptas o no."));
    const at = await store.transaction(`user:${req.auth.user.id}`, (tx) => setAiConsent(tx, req.auth.user.id, req.body.agree));
    let activeCallMayNeedHangup = false;
    if (!req.body.agree) try { await onAiWithdrawal(req.auth.user.id); } catch { activeCallMayNeedHangup = true; }
    res.json({ aiConsentAt: at, aiProviders: AI_PROVIDERS, activeCallMayNeedHangup });
  });
  router.post("/privacy/export", async (req, res) => {
    const snapshot = await store.transaction(`user:${req.auth.user.id}`, async (tx) => { await reauthenticate(req, tx); return tx.getPrivacySnapshot(req.auth.user.id); });
    res.setHeader("Content-Disposition", 'attachment; filename="ourever-export.json"');
    res.json(privacyExport(snapshot, req.auth.user));
  });
  // Private photos and imported chats keep their bytes in files beside the data; deleting the records deletes those too.
  const privateFiles = async (db, userId) => [
    ...(await db.listRelationshipRecordsForUser("feedback", userId)).filter((row) => row.ownerUserId === userId).flatMap((row) => (row.attachmentIds || []).map(feedbackFile)),
    ...(await db.listRelationshipRecordsForUser("photos", userId)).filter((record) => record.ownerUserId === userId && record.visibility === "private").map(photoFile),
    ...(await db.listRelationshipRecordsForUser("chatImports", userId)).filter((record) => record.ownerUserId === userId && record.visibility === "private").map(importFile),
  ];
  const removeFiles = (paths) => Promise.all(paths.map((path) => rm(path, { force: true }).catch(() => {})));
  router.post("/privacy/delete-private", async (req, res) => {
    confirm(req);
    const { deleted, files } = await store.transaction(`user:${req.auth.user.id}`, async (tx) => {
      await reauthenticate(req, tx);
      const files = await privateFiles(tx, req.auth.user.id);
      const count = await tx.deletePrivateData(req.auth.user.id); await audit(tx, req.auth.user.id, "privacy.private_data_deleted"); return { deleted: count, files };
    }); await removeFiles(files); res.json({ deleted });
  });
  router.post("/privacy/leave", async (req, res) => {
    confirm(req); const context = await store.getRelationshipContext(req.auth.user.id);
    const ended = await store.transaction(context ? `relationship:${context.relationship.id}` : `user:${req.auth.user.id}`, async (tx) => {
      await reauthenticate(req, tx);
      // The partner left behind is told once, by the name they knew, next time they open the App (QA round 7).
      const partner = context?.relationship.status === "active" ? context.members.find((member) => member.userId !== req.auth.user.id) : null;
      if (partner) await updateSettings(partner.userId, (record) => { record.partnerDeleted = { name: context.members.find((member) => member.userId === req.auth.user.id)?.user?.name || "", relationshipId: context.relationship.id, at: new Date().toISOString(), seenAt: null, reason: "left" }; }, tx);
      const current = await tx.getRelationshipContext(req.auth.user.id);
      const faceCalls = hasPair(current) ? await endFaceCallsForPair(tx, current.relationship.id, Date.now()) : [];
      const result = await tx.leaveRelationship(req.auth.user.id);
      return result && { ...result, faceCalls };
    });
    // Both members hear "pairing.updated" (status "ended") before their streams close, and their Just me greetings stop
    // naming each other.
    if (ended) { await onPairingEnded(ended.memberIds, ended.relationshipId, ended.faceCalls); closeConnections(ended.memberIds); }
    await audit(store, req.auth.user.id, "relationship.left"); res.json({ ended: Boolean(ended) });
  });
  router.delete("/privacy/account", async (req, res) => {
    confirm(req);
    const context = await store.getRelationshipContext(req.auth.user.id);
    const { files, faceCalls } = await store.transaction(context ? `relationship:${context.relationship.id}` : `user:${req.auth.user.id}`, async (tx) => {
      await tx.acquireRewardLock?.(REWARD_LOCK);
      await reauthenticate(req, tx);
      const paths = await privateFiles(tx, req.auth.user.id);
      await deleteReferralAccount(tx, req.auth.user.id);
      for (const identity of await tx.getUserOAuthIdentities(req.auth.user.id)) {
        if (identity.provider === "apple" && identity.revocation) {
          try { await oauthProviders.revokeApple(identity.revocation); }
          catch { throw fail(503, local(req, "暂时无法撤销 Apple 授权，请重试。", "Apple authorization could not be revoked. Please retry.", "No se pudo revocar la autorización de Apple. Inténtalo de nuevo.")); }
        }
      }
      // What they wrote in Us stays for the partner, as the deletion copy promises: the partner is told once, by the name they
      // knew, and keeps their shared history to read (GET /privacy/former-us), read-only.
      const partner = context?.relationship.status === "active" ? context.members.find((member) => member.userId !== req.auth.user.id) : null;
      if (partner) await updateSettings(partner.userId, (record) => { record.partnerDeleted = { name: context.members.find((member) => member.userId === req.auth.user.id)?.user?.name || "", relationshipId: context.relationship.id, at: new Date().toISOString(), seenAt: null }; }, tx);
      const current = await tx.getRelationshipContext(req.auth.user.id);
      const faceCalls = hasPair(current) ? await endFaceCallsForPair(tx, current.relationship.id, Date.now()) : [];
      await tx.deleteAccount(req.auth.user.id); return { files: paths, faceCalls };
    });
    await removeFiles(files);
    // The partner left behind hears the pairing ended, and their Just me greeting no longer names the deleted account.
    if (context && context.members.length > 1) await onPairingEnded(context.members.map((member) => member.userId), context.relationship.id, faceCalls).catch(() => {});
    closeConnections(context?.members.map((member) => member.userId) || [req.auth.user.id]);
    await onAiWithdrawal(req.auth.user.id).catch(() => {});
    clearSessionCookie(res, production); res.status(204).end();
  });
  // The Us history of a pairing that ended because the partner deleted their account: read-only, for the member left behind.
  router.get("/privacy/former-us", async (req, res) => {
    const userId = req.auth.user.id, gone = (await settings(userId))?.partnerDeleted;
    if (!gone) return res.json({ former: null });
    // A partner who left (rather than deleted their account) leaves a notice only; the shared history isn't offered.
    if (gone.reason === "left") return res.json({ former: { name: gone.name, endedAt: gone.at, seen: Boolean(gone.seenAt), reason: "left", messages: [] } });
    const snapshot = await store.getPrivacySnapshot(userId);
    if (!snapshot.relationships.some((relationship) => relationship?.id === gone.relationshipId)) return res.json({ former: null });
    const conversation = snapshot.graph.togetherConversations?.find((record) => record.id === `together:${gone.relationshipId}`);
    const seq = (record) => Number(String(record.id).split(":").at(-1)) || 0;
    const archives = (snapshot.graph.togetherArchives || []).filter((record) => record.relationshipId === gone.relationshipId).sort((a, b) => seq(a) - seq(b));
    const language = ["zh", "en", "es"].includes(req.query?.language) ? req.query.language : req.auth.user.language || "zh";
    const lines = hideUnrevealedAnswers({ messages: [...archives.flatMap((record) => record.messages || []), ...(conversation?.messages || [])] }, userId).messages
      .filter((line) => !line.removedAt && (line.text || line.i18n || line.photoIds?.length))
      .slice(-1000)
      .map((line) => ({ id: line.id, role: line.role, mine: line.actorUserId === userId, kind: line.kind, text: line.i18n?.[language] ?? line.translations?.[language]?.text ?? line.text ?? "", createdAt: line.createdAt }));
    res.json({ former: { name: gone.name, endedAt: gone.at, seen: Boolean(gone.seenAt), messages: lines } });
  });
  router.post("/privacy/former-us/seen", async (req, res) => {
    const userId = req.auth.user.id;
    await store.transaction(`user:${userId}`, (tx) => updateSettings(userId, (record) => { if (record.partnerDeleted) record.partnerDeleted.seenAt ||= new Date().toISOString(); }, tx));
    res.json({ seen: true });
  });
  router.post("/privacy/summaries/:id/withdraw", async (req, res) => {
    confirm(req); const userId = req.auth.user.id;
    const current = await store.getRelationshipRecordForUser("summaries", req.params.id, userId);
    if (!current || current.ownerUserId !== userId) throw fail(404, "Shared summary not found.");
    await store.transaction(`relationship:${current.relationshipId}`, async (tx) => {
      const summary = await tx.getRelationshipRecordForUser("summaries", current.id, userId);
      if (summary.version !== Number(req.body.version)) throw fail(409, "The shared version changed. Refresh first.");
      await tx.updateRelationshipRecordForUser("summaries", summary.id, userId, (record) => { record.withdrawnAt = new Date().toISOString(); record.aiAccessScope = "none"; record.version += 1; });
      // Previously confirmed agreements stay intact; new options must use current consent.
      const snapshot = await tx.relationshipSnapshotForUser(userId);
      for (const proposal of snapshot.proposals.filter((record) => record.issueId === summary.issueId)) await tx.updateRelationshipRecordForUser("proposals", proposal.id, userId, (record) => { record.archivedAt = new Date().toISOString(); record.aiAccessScope = "none"; });
      await tx.updateRelationshipRecordForUser("issues", summary.issueId, userId, (record) => { record.sharedContext = ""; record.version += 1; });
      await audit(tx, userId, "summary.ai_access_withdrawn", { objectId: summary.id, sourceVersion: summary.version });
    }); res.json({ withdrawn: true });
  });
  // A wrong password in a confirm sheet says so, with a code the App can map (QA round 7).
  router.use((error, _req, res, next) => error?.code === "wrong_password" ? res.status(403).json({ code: error.code, error: error.message }) : next(error));
  return router;
}

export function privacyExport(snapshot, user) {
  // The export shows each record as the app shows it to this member (QA round 3): a game's state through the same per-player
  // view as /api/matches (the partner's hidden pick, lie or word stays hidden, even in a game this member started), and no
  // server bookkeeping such as the Us screening queue, whoever owns the record.
  const asShown = (collection, record) => {
    if (!record) return null;
    delete record.screeningQueue;
    if (collection === MATCHES) record.state = viewMatch(record, user.id).state;
    return record;
  };
  const graph = Object.fromEntries(Object.entries(snapshot.graph).filter(([collection]) => !hiddenCollections.has(collection)).map(([collection, records]) => [collection, records.filter((record) => record.ownerUserId === user.id || ["shared", "jointly_confirmed", "revealed"].includes(record.visibility) || (record.visibility === "shareable_summary" && record.status === "confirmed")).map((record) => { if (record.ownerUserId === user.id) return asShown(collection, hideUnrevealedAnswers(structuredClone(record), user.id)); const projected = projectRecord({ ...record, archivedAt: null, status: record.status === "archived" ? "active" : record.status }, user.id); return asShown(collection, projected ? { ...projected, status: record.status, archivedAt: record.archivedAt } : null); }).filter(Boolean)]));
  const rooms = snapshot.rooms.map((room) => {
    const ownIds = new Set(room.participants.filter((person) => person.userId === user.id).map((person) => person.id));
    return { code: room.code, relationshipId: room.relationshipId, status: room.status, messages: room.messages.filter((message) => ownIds.has(message.participantId)), sharedAnalysis: room.status === "archived" ? room.analysis?.shared || null : null, createdAt: room.createdAt, archivedAt: room.archivedAt || null };
  });
  return { exportedAt: new Date().toISOString(), user: { id: user.id, name: user.name, email: user.email, phone: snapshot.phone || null }, relationships: snapshot.relationships, graph, rooms, appActivityDates: snapshot.appActivityDates || [] };
}

export async function runPrivateRetention(store, now = new Date()) {
  let deleted = 0;
  for (const settings of await store.listRecordsForJob("accountSettings")) {
    if (![7, 30, 90, 365].includes(settings.privateRetentionDays)) continue;
    await store.transaction(`user:${settings.ownerUserId}`, async (tx) => {
      const cutoff = new Date(now.getTime() - settings.privateRetentionDays * 86400000).toISOString();
      for (const collection of ["privateAgentThreads", "memories", "checkins"]) {
        for (const record of await tx.listRelationshipRecordsForUser(collection, settings.ownerUserId)) if (record.ownerUserId === settings.ownerUserId && record.visibility === "private" && record.updatedAt < cutoff) {
          // A sealed letter waits on its thread until its day (letters.mjs); that thread is kept until it has been delivered.
          if (Array.isArray(record.letters) && record.letters.some((letter) => !letter.deliveredAt)) continue;
          await tx.deleteRelationshipRecordForUser(collection, record.id, settings.ownerUserId); deleted += 1;
        }
      }
    });
  }
  return { deleted };
}
