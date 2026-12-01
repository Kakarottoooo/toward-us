import { listPeople, personOf, personSubject } from "./people.mjs";
import { activePair, isProfileFact, visibleTo } from "./profile.mjs";
import { conversationCalendar, conversationMessages, readableConversation } from "./conversation-recall.mjs";

// 按需检索 (memory plan, founder 11-09: "做按需检索"). Portraits and the newest notes carry the big picture; a specific old
// detail (what was said on a day, the exact words of an apology) lives only in the member's own past conversations and in
// notes no longer listed. Pinky searches them when it needs to, and answers naming the day it was said. Only this member's
// own private conversations and the notes they can see are searched; never a partner's.
const squash = (value, limit) => String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
const CJK = /[㐀-鿿]/;

/** The words a query is matched on: Latin words whole, Chinese runs as overlapping pairs of characters. */
export function terms(query) {
  const out = new Set();
  for (const piece of String(query || "").toLowerCase().split(/[\s,，。.!！?？、;；:："“”'‘’()（）]+/).filter(Boolean)) {
    if (!CJK.test(piece)) { if (piece.length > 1) out.add(piece); continue; }
    const chars = [...piece];
    if (chars.length === 1) out.add(piece);
    for (let index = 0; index < chars.length - 1; index += 1) out.add(chars[index] + chars[index + 1]);
  }
  return [...out];
}

const score = (text, words) => { const lower = String(text || "").toLowerCase(); return words.filter((word) => lower.includes(word)).length; };

const rememberRequest = /^(?:(?:请|麻烦)?\s*(?:帮我\s*)?(?:记住|记一下|记下来|记下)[：:，,\s]*|(?:please\s+)?(?:remember|keep in mind)\s+(?:that\s+)?|(?:por favor,?\s+)?(?:recuerda|anota|ap[uú]nta(?:te)?)\s+(?:que\s+)?)/iu;
export const isExplicitRememberRequest = (text) => typeof text === "string" && rememberRequest.test(text.trim()) && !/[?？]\s*$/u.test(text);
const correction = /(?:更正|纠正|我之前.{0,18}说错|之前.{0,18}弄错)|(?<!\p{L})(?:correction|I was wrong|I misspoke|corrijo|me equivoqu[eé])(?!\p{L})/iu;
const rememberedQuestions = [
  /(?:让你|请你|叫你)[^。！？?]{0,12}(?:记住|记下|记的|记过)[^。！？?]{0,24}(?:什么|啥|哪|几件)/u,
  /(?:什么|啥|哪[些件个])[^。！？?]{0,24}(?:让你|请你|叫你)[^。！？?]{0,12}(?:记住|记下|记的|记过)/u,
  /\bwhat\b[^.!?]{0,45}\b(?:ask(?:ed)?|tell|told)\b[^.!?]{0,24}\b(?:remember|keep in mind|note down)\b/iu,
  /(?<!\p{L})qu[eé](?!\p{L})[^.!?]{0,36}(?<!\p{L})(?:ped[ií]|dije)(?!\p{L})[^.!?]{0,26}\b(?:record|anot|apunt)\p{L}+/iu,
];
const asksWhatWasKept = (text) => rememberedQuestions.some(pattern => pattern.test(String(text || "")));

function contactRecall(turns, name, limit) {
  const kept = turns.filter(({ text }) => isExplicitRememberRequest(text)).slice(-Math.min(4, limit));
  if (!kept.length) return null;
  const ids = new Set(kept.map(({ source }) => source.messageId));
  const topics = kept.map(({ text, at }) => {
    const detail = squash(text.trim().replace(rememberRequest, ""), 220);
    return { at, words: terms(name ? detail.replaceAll(name, " ") : detail) };
  });
  const updates = turns.filter(({ text, at, source }) => !ids.has(source.messageId) && topics.some((topic) =>
    at > topic.at && (correction.test(text) || score(text, topic.words) >= (CJK.test(text) ? 2 : 1))));
  const updateLimit = Math.min(6, limit - kept.length);
  const selected = [...kept, ...(updateLimit > 0 ? updates.slice(-updateLimit) : [])].sort((a, b) => a.at.localeCompare(b.at));
  const lines = selected.map(({ line }) => line).join("\n");
  return {
    findings: "Earlier source messages the user asked to remember, with potentially related later updates. Use only statements that answer the question. Follow the user's latest correction on a topic and treat older statements as historical when current status is unknown. When the user asks only for recorded or currently valid facts, give those facts and their source tags. Leave out extra interpretations, precautions and suggestions. If the user separately asks for advice, distinguish it from what was recorded.\n" + lines,
    sources: selected.map(({ source }) => source),
  };
}

// Explicit recall keeps its own first-pass lookup. Contact coaching can also look up a bounded set of original messages.
const recallPrompts = [
  /(?:之前|以前|上次|当时|那天|曾经).{0,50}(?:问|答|说|提过|提到|告诉|建议|聊)|(?:记得|回忆).{0,30}(?:问|答|说|建议|聊)/u,
  /\b(?:what|how).{0,60}\b(?:said|asked|answered|told|suggested|recommended)\b/i,
  /\b(?:what|which|how)\b[^.!?\n]{0,36}\bdid\s+(?:you|I|we|they)\b[^.!?\n]{0,40}\b(?:say|ask|answer|tell|suggest|propose|recommend|write)\b/i,
  /\b(?:last time|previously|back then|recall)\b/i,
  /\b(?:antes|aquella vez|la otra vez|recuerdas|dijiste|pregunté|respondiste|aconsejaste)\b/i,
  /(?<!\p{L})(?:qu[eé]|cu[aá]l|c[oó]mo)(?!\p{L})[^.?!\n]{0,48}\b(?:sugeriste|propusiste|recomendaste|escribiste)\b/iu,
];
export const asksToRecall = (text) => asksWhatWasKept(text) || recallPrompts.some((pattern) => pattern.test(String(text || "")));

const nameSegments = new Intl.Segmenter("zh", { granularity: "word" });
function mentionedPeople(people, text) {
  const message = String(text || "").normalize("NFKC").toLowerCase();
  const words = [...nameSegments.segment(message)].filter((part) => part.isWordLike);
  const ends = new Set(words.map(({ index, segment }) => index + segment.length));
  const last = words.at(-1);
  const content = last ? message.slice(words[0].index, last.index + last.segment.length) : "";
  let nameOnly = false;
  const mentioned = people.filter((person) => {
    const names = [person.name, ...(person.aliases || person.alsoCalled || [])]
      .map((alias) => alias.normalize("NFKC").trim().toLowerCase()).filter((name) => name.length > 1);
    if (names.includes(content)) nameOnly = true;
    return names.some((name) => words.some(({ index }) => message.startsWith(name, index) && ends.has(index + name.length)));
  });
  return { mentioned, nameOnly };
}

export async function findSharedQuotation({ store, userId, query, timezone }) {
  const context = await store.getRelationshipContext(userId);
  if (!activePair(context)) return null;
  const conversationId = `together:${context.relationship.id}`;
  const conversation = await readableConversation(store, userId, "us", conversationId);
  if (conversation.aiAccessScope !== "joint") return null;
  const phrase = query.toLowerCase();
  const matches = (await conversationMessages(store, userId, "us", conversation)).filter((message) =>
    message.role === "member" && (!message.kind || message.kind === "text") && !message.noAi && !message.removedAt
    && typeof message.text === "string" && message.text.toLowerCase().includes(phrase));
  if (matches.length !== 1) return null;
  const [message] = matches;
  return {
    text: message.text,
    speaker: context.members.find((member) => member.userId === message.actorUserId)?.user?.name,
    source: { channel: "us", conversationId, messageId: message.id, date: conversationCalendar(timezone)(message.createdAt) },
  };
}

export async function prefetchRecall(options, text) {
  const { privateThread, ...scope } = options;
  if (!asksToRecall(text)) {
    const people = options.people === undefined && options.personId
      ? await listPeople(options.store, options.userId, { archived: true }) : options.people;
    if (options.personId && !people?.some((person) => person.id === options.personId)) return null;
    if (!people?.length && !privateThread?.earlier?.length) return null;
    const { mentioned, nameOnly } = people?.length ? mentionedPeople(people, text) : { mentioned: [], nameOnly: false };
    if (nameOnly || mentioned.length > 1 || options.personId && mentioned.some((person) => person.id !== options.personId)) return null;
    const named = mentioned[0];
    const personId = options.personId || (named && !named.archivedAt && (!named.status || named.status === "active") ? named.id : null);
    if (personId) {
      const result = await searchMemoryResults({ ...scope, query: text, personId, minimumMatches: 2, limit: 3, ownerOriginalsOnly: true });
      return result.sources.length ? result : null;
    }
    // In a long private chat, bring back matching earlier originals when the user continues a topic.
    // An ordinary turn stays in this thread and uses originals that are still visible to the owner.
    const minimumMatches = CJK.test(text) ? 3 : 2;
    if (named || !privateThread?.earlier?.length || terms(text).length < minimumMatches) return null;
    const result = await searchMemoryResults({ ...scope, privateThread, query: text, minimumMatches, limit: 3, ownerOriginalsOnly: true });
    return result.sources.length ? result : null;
  }
  // A natural-language question has incidental overlaps (two adjacent Chinese bigrams can be just one short name).
  // Preloading must be more selective than a deliberate short search; weak hits leave query formulation to the model.
  const result = await searchMemoryResults({ ...scope, query: text, includeContactRecall: Boolean(options.personId), minimumMatches: CJK.test(text) ? 3 : 2, date: String(text).match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0] || "" });
  // Saved notes are valid recall evidence even when they have no conversation message to link.
  return result.hasMatches ? result : null;
}

export function recallLookup(result, query) {
  return { query, findings: result.findings, ...(result.sources.length ? { citationRule: "Use only exchanges answering the question. If none do, say no matching record; omit unrelated exchanges. When asked what was asked and answered, show the date, then separately quote the original question and answer verbatim instead of paraphrasing; if long, quote the relevant passage without changing its words. Put later changes under their own date, separate from the original quotation. Do not append a no-change statement unless asked about changes. Copy the exact [recall:...] tag beside the particular original message that supports what you say. When you quote an answer, use the tag beside that answer so its exact line opens. The app hides the tag and renders a source button. Never invent a tag." } : {}) };
}

// Pair before ranking, including a turn split across two storage pages. Never attach the next question to an answer.
export function conversationTurns(messages) {
  const turns = [], questions = new Map();
  for (const message of messages) {
    if (!message?.text || message.noAi || message.removedAt || message.kind && message.kind !== "text" || !["user", "assistant", "member", "agent"].includes(message.role)) continue;
    const answer = ["assistant", "agent"].includes(message.role);
    const previous = message.replyTo ? questions.get(message.replyTo) : turns.at(-1);
    if (answer && previous?.question && !previous.answer) previous.answer = message;
    else {
      const turn = answer ? { answer: message } : { question: message };
      turns.push(turn);
      if (!answer) questions.set(message.id, turn);
    }
  }
  return turns;
}

/**
 * Searches this member's own past conversations (pages included) and their notes, newest matches first among equals.
 * Inside a person's own conversation (`personId`), only that person's conversation and notes are searched.
 */
export async function searchMemory({ store, userId, query = "", date = "", personId = null, limit = 10, timezone = "UTC" }) {
  return (await searchMemoryResults({ store, userId, query, date, personId, limit, timezone })).findings;
}

export async function searchMemoryResults({ store, userId, query = "", fallbackQuery = "", date = "", personId = null, limit = 10, channel = "me", excludeMessageId = null, minimumMatches = 2, timezone = "UTC", includeContactRecall = false, ownerOriginalsOnly = false, excludeOriginalIds = null, privateThread = null }) {
  const words = terms(query);
  const fallbackWords = terms(fallbackQuery).filter((word) => word.length >= 3 || CJK.test(word));
  const fallbackThreshold = CJK.test(fallbackQuery) ? 3 : 2;
  if (!words.length && !date) return { findings: "Nothing to search for.", sources: [], hasMatches: false };
  const context = privateThread ? null : await store.getRelationshipContext(userId);
  const relationshipId = activePair(context) ? context.relationship.id : null;
  const people = channel === "us" || privateThread ? [] : await listPeople(store, userId, { archived: true });
  const nameOf = (id) => people.find((person) => person.id === id)?.name || null;
  const sharedSpeaker = (id) => context?.members.find((member) => member.userId === id)?.user?.name;
  const localDay = conversationCalendar(timezone);
  const conversationDate = (at) => !at || /^\d{4}-\d{2}(?:-\d{2})?$/.test(at) ? at || "" : localDay(at);
  const hits = [], fallbackHits = [], followingShared = new Map();
  const contactTurns = includeContactRecall && channel === "me" && personId && !date ? [] : null;
  const consider = (text, at, label, sources = [], excerpt = null, answerAt = null, nextOriginals = null) => {
    const day = conversationDate(at);
    if (date && !day.startsWith(date) && !conversationDate(answerAt).startsWith(date)) return;
    const value = words.length ? score(text, words) : 1;
    // A day asked for is the filter; words then only rank. Without a day, a short query needs its words, a long one two.
    const matched = Boolean(date) || value >= Math.min(minimumMatches, words.length);
    // A rewritten query can lose the user's original language or vocabulary. Keep literal hits from the
    // original request in the same authorized scan; use them only if the rewritten query found nothing.
    const fallbackValue = !matched && fallbackWords.length >= fallbackThreshold ? score(text, fallbackWords) : 0;
    if (!matched && fallbackValue < fallbackThreshold) return;
    (matched ? hits : fallbackHits).push({ value: matched ? value : fallbackValue, at: String(at || ""), sources, line: `[${day} · ${label}] ${excerpt || squash(text, 300)}`, nextOriginals });
  };
  const threads = channel === "us" ? [] : (privateThread ? [privateThread] : await store.listRelationshipRecordsForUser("privateAgentThreads", userId)).filter((thread) => thread.ownerUserId === userId && thread.intentType === "assistant" && thread.visibility === "private" && thread.status === "active" && !thread.archivedAt && !thread.withdrawnAt && thread.aiAccessScope === "private" && (!personId || thread.personId === personId));
  const addConversation = async (thread, scope, where) => {
    let previousMember = null;
    const turns = conversationTurns(await conversationMessages(store, userId, scope, thread))
      .filter(({ question }) => !ownerOriginalsOnly || question?.role === "user" && !question.screenshots && question.id !== excludeMessageId && !excludeOriginalIds?.has(question.id));
    const source = (line) => ({
      channel: scope, conversationId: thread.id, messageId: line.id, date: conversationDate(line.createdAt),
      ...(thread.personId ? { personId: thread.personId } : {}),
    });
    const excerpt = (line) => `${squash(line.text, 220)}${line.text.length > 220 ? "…" : ""} [recall:${line.id}]`;
    for (const [index, turn] of turns.entries()) {
      const { question } = turn;
      const answer = ownerOriginalsOnly ? null : turn.answer;
      const message = question || answer;
      if (message.id === excludeMessageId) continue;
      const sources = [question, answer].filter(Boolean).map(source);
      // Separate caps keep a long question from crowding out the answer. Mark truncation rather than invent the rest.
      const speaker = question ? scope === "us" ? sharedSpeaker(question.actorUserId) || "成员说" : "你说" : "Ourever 说";
      const label = where + " · " + speaker;
      if (contactTurns && question?.role === "user" && !question.screenshots) {
        contactTurns.push({ text: question.text, at: question.createdAt || "", source: sources[0],
          line: "[" + sources[0].date + " · " + label + "] " + excerpt(question) });
      }
      if (channel === "us" && scope === "us" && question?.role === "member") {
        // A nearby answer can be just an assent or a condition, without repeating the topic.
        const gap = Date.parse(question.createdAt) - Date.parse(previousMember?.createdAt);
        const follows = question.replyTo ? question.replyTo === previousMember?.id : gap >= 0 && gap <= 24 * 60 * 60 * 1000;
        if (previousMember && previousMember.actorUserId !== question.actorUserId && follows
          && (!date || sources[0].date.startsWith(date))) {
          const line = "[" + sources[0].date + " · " + label + "] " + excerpt(question);
          followingShared.set(previousMember.id, { at: question.createdAt, sources: [sources[0]], line });
        }
        previousMember = question;
      }
      consider([question?.text, answer?.text].filter(Boolean).join("\n"), message.createdAt, label, sources,
        [question && excerpt(question), answer && `Ourever 当时答 (${conversationDate(answer.createdAt)})：${excerpt(answer)}`].filter(Boolean).join("\n"), answer?.createdAt,
        // Follow the matched original with the next eligible turns, even if a correction uses other words.
        ownerOriginalsOnly ? () => turns.slice(index + 1, index + 3).map(({ question: next }) => ({
          at: next.createdAt || "", sources: [source(next)], line: `[${conversationDate(next.createdAt)} · ${label}] ${excerpt(next)}`,
        })) : null);
    }
  };
  for (const thread of threads) {
    const where = thread.personId ? `只聊${nameOf(thread.personId) || "TA"}` : "和 Ourever 的对话";
    await addConversation(thread, "me", where);
  }
  if (relationshipId && !personId) {
    const shared = await readableConversation(store, userId, "us", `together:${relationshipId}`).catch(() => null);
    if (shared?.aiAccessScope === "joint") await addConversation(shared, "us", "我们俩的对话");
  }
  const notes = ownerOriginalsOnly || privateThread ? [] : (await store.listRelationshipRecordsForUser("memories", userId)).filter((item) => isProfileFact(item) && visibleTo(item, userId, relationshipId) && (channel !== "us" || item.visibility === "shared" && item.aiAccessScope === "joint" && item.relationshipId === relationshipId) && (!personId || item.subjectUserId === personSubject(personId)));
  for (const note of notes) {
    const about = note.subjectUserId === userId ? "关于你" : personOf(note.subjectUserId) ? `关于${nameOf(personOf(note.subjectUserId)) || "TA"}` : note.subjectUserId ? "关于伴侣" : "关于你们";
    consider(note.text, note.evidence?.saidAt || note.createdAt, `记忆卡 · ${about}`);
    // What used to be true, with when it changed: "以前住上海" still answers "他以前住哪".
    for (const was of note.past || []) consider(was.text, was.saidAt || note.createdAt, `记忆卡 · ${about} · 以前是这样，${String(was.until || "").slice(0, 10)} 起变成：${squash(note.text, 60)}`);
  }
  if (contactTurns?.length && (asksWhatWasKept(query) || asksWhatWasKept(fallbackQuery) || !hits.length && !fallbackHits.length)) {
    const remembered = contactRecall(contactTurns, nameOf(personId), limit);
    if (remembered) return { ...remembered, hasMatches: true };
  }
  const selected = []; let size = 0;
  const capped = Math.min(10, limit);
  const ranked = (hits.length ? hits : fallbackHits).sort((a, b) => b.value - a.value || b.at.localeCompare(a.at)).slice(0, capped);
  const seenOriginals = new Set();
  for (const hit of ownerOriginalsOnly ? ranked.flatMap((hit) => [hit, ...hit.nextOriginals()]) : ranked) {
    if (selected.length >= capped) break;
    if (ownerOriginalsOnly && seenOriginals.has(hit.sources[0].messageId)) continue;
    if (size + hit.line.length + 1 > 3600) break;
    selected.push(hit); size += hit.line.length + 1;
    if (ownerOriginalsOnly) seenOriginals.add(hit.sources[0].messageId);
  }
  if (ownerOriginalsOnly) selected.sort((a, b) => a.at.localeCompare(b.at));
  if (channel === "us") {
    const included = new Set(selected.flatMap((hit) => hit.sources.map((source) => source.messageId)));
    for (const hit of selected.slice(0, 3)) {
      const followUp = followingShared.get(hit.sources[0]?.messageId);
      const id = followUp?.sources[0].messageId;
      if (!followUp || included.has(id) || size + followUp.line.length + 1 > 3600) continue;
      included.add(id);
      selected.push(followUp);
      size += followUp.line.length + 1;
    }
    selected.sort((a, b) => a.at.localeCompare(b.at));
  }
  return { findings: selected.map((hit) => hit.line).join("\n") || "No matching record in their past conversations or notes.",
    sources: selected.flatMap((hit) => hit.sources), hasMatches: selected.length > 0 };
}
