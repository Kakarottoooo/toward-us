import { ReportReply } from "../feedback/ReportReply";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarBlank, ArrowLeft, ArrowRight } from "@phosphor-icons/react";
import { KeyboardInput, useKeyboard } from "../../mobile";
import { languageTag, localized, type Language } from "../../i18n";
import { relationshipApi } from "../relationship/api";

export type ConversationSource = { channel: "me" | "us" | "import"; conversationId: string; messageId: string; date: string; personId?: string };
type HistoryMessage = { cards?: Array<{ id: string; kind: string }>; id: string; role: string; text: string; createdAt: string; actorUserId?: string; photoIds?: string[] };
type HistoryPage = { channel: "me" | "us"; conversationId: string; messageId: string; messages: HistoryMessage[]; before: string | null; after: string | null };
type ImportOriginal = { sender: string; text: string; at: string | null; timeLabel: string | null };
type ImportOriginalView = { userId: string; sessionId: string } & ({ status: "loading" | "unavailable" } | { status: "ready"; original: ImportOriginal });

export function RecallLinks({ sources, language, busy, onJump }: { sources?: ConversationSource[]; language: Language; busy: boolean; onJump: (source: ConversationSource) => void }) {
  if (!sources?.length) return null;
  return <div className="recall-links">{sources.map((source) => <button type="button" key={`${source.channel}:${source.conversationId}:${source.messageId}`} disabled={busy} onClick={() => onJump(source)} data-testid={source.channel === "import" ? "recall-import-source" : "recall-source"}>
    <CalendarBlank size={16} />{source.channel === "import" ? localized(language, "查看导入原文", "View imported original", "Ver mensaje original importado") : localized(language, "那天的对话", "Conversation that day", "Conversación de ese día")}{source.date && ` · ${source.date}`}
  </button>)}</div>;
}

export function useConversationRecall({ channel, sessionId, language, userId, members, photos, importCard }: { channel: "me" | "us"; sessionId?: string; language: Language; userId: string; members: Array<{ id: string; name: string }>; photos: (ids: string[]) => ReactNode; importCard: (id: string) => ReactNode }) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  const keyboard = useKeyboard();
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [importOriginal, setImportOriginal] = useState<ImportOriginalView | null>(null);
  const [picker, setPicker] = useState(false);
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [highlight, setHighlight] = useState("");
  const target = useRef<HTMLElement>(null);
  const request = useRef(0);
  const importView = importOriginal && channel === "me" && importOriginal.sessionId === sessionId && importOriginal.userId === userId ? importOriginal : null;
  const close = () => { keyboard.hide(); request.current++; setPage(null); setImportOriginal(null); setPicker(false); setBusy(false); setError(""); setHighlight(""); };
  useEffect(() => { close(); }, [channel, sessionId, userId]);
  useEffect(() => () => { request.current++; }, []);
  useEffect(() => {
    if (!page && importView?.status !== "ready") return;
    const frame = requestAnimationFrame(() => { target.current?.scrollIntoView({ block: "center" }); target.current?.focus({ preventScroll: true }); });
    const timer = window.setTimeout(() => setHighlight(""), 2400);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [page, importView]);
  const jump = async (source?: ConversationSource, direction?: "before" | "after") => {
    keyboard.hide();
    if (source?.channel === "import") {
      if (channel !== "me" || !sessionId) return;
      const ticket = ++request.current;
      const owner = { sessionId, userId };
      setPage(null); setPicker(false); setBusy(true); setError(""); setHighlight("");
      setImportOriginal({ ...owner, status: "loading" });
      const params = new URLSearchParams({ importId: source.conversationId, messageId: source.messageId });
      try {
        const original = await relationshipApi<ImportOriginal>(`/api/assistant/sessions/${encodeURIComponent(sessionId)}/import-original?${params}`, { cache: "no-store" });
        if (ticket === request.current) setImportOriginal({ ...owner, status: "ready", original });
      } catch {
        if (ticket === request.current) setImportOriginal({ ...owner, status: "unavailable" });
      } finally { if (ticket === request.current) setBusy(false); }
      return;
    }
    const scope = source?.channel || page?.channel || channel;
    const id = source?.conversationId || page?.conversationId || sessionId;
    if (scope === "me" && !id) return;
    const ticket = ++request.current;
    setBusy(true); setError("");
    const params = new URLSearchParams({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
    if (source) params.set("messageId", source.messageId); else params.set("date", date);
    if (direction) params.set("direction", direction);
    if (scope === "us" && id && source) params.set("conversationId", id);
    try {
      const result = await relationshipApi<HistoryPage>(`${scope === "me" ? `/api/assistant/sessions/${encodeURIComponent(id!)}/locate` : "/api/together/locate"}?${params}`);
      if (ticket !== request.current) return;
      setPage(result); setHighlight(result.messageId); setPicker(false);
    } catch {
      if (ticket === request.current) setError(t("没有找到可查看的对话，请检查日期或稍后重试。", "No available conversation found. Check the date or try again later.", "No se encontró una conversación disponible. Revisa la fecha o inténtalo más tarde."));
    } finally { if (ticket === request.current) setBusy(false); }
  };
  const browse = (messageId: string, direction: "before" | "after") => { if (page) void jump({ channel: page.channel, conversationId: page.conversationId, messageId, date: "" }, direction); };
  const controls = <>
    {picker && <form className="recall-date-picker" onSubmit={(event) => { event.preventDefault(); void jump(); }}>
      <label>{t("跳到日期", "Jump to date", "Ir a una fecha")}<span className={`recall-date-field${date ? "" : " is-empty"}`} data-placeholder={t("选个日期", "Pick a date", "Elige una fecha")}><KeyboardInput type="date" value={date} onChange={(event) => setDate(event.target.value)} aria-label={t("对话日期", "Conversation date", "Fecha de conversación")} data-testid="recall-date" /></span></label>
      <button type="submit" disabled={!date || busy} data-testid="recall-date-go">{t("跳转", "Go", "Ir")}</button>
    </form>}
    {(page || importView) && <div className="recall-toolbar"><span>{importView ? t("导入原文", "Imported original", "Mensaje original importado") : page?.channel === "us" ? t("我们俩 · 历史对话", "Us · Earlier conversation", "Nosotros · Conversación anterior") : t("只有我 · 历史对话", "Just me · Earlier conversation", "Solo yo · Conversación anterior")}</span><button type="button" onClick={close} data-testid="recall-latest">{t("回到最新", "Back to latest", "Volver al presente")}</button></div>}
    {error && <p className="recall-error" role="alert">{error}</p>}
  </>;
  const importAt = new Map(page?.channel === "me" ? page.messages.flatMap((message) =>
    (message.cards || []).filter(card => card.kind === "chat_import").map(card => [card.id, message.id] as const)) : []);
  const history = importView ? <>
    {importView.status === "loading" && <p role="status" data-testid="recall-import-loading">{t("正在打开导入原文…", "Opening the imported original…", "Abriendo el mensaje original importado…")}</p>}
    {importView.status === "unavailable" && <p className="recall-error" role="alert" data-testid="recall-import-error">{t("暂时无法打开这条导入原文。", "This imported original couldn’t be opened.", "No se pudo abrir el mensaje original importado.")}</p>}
    {importView.status === "ready" && <article className="conversation-message from-partner recall-original" ref={target} tabIndex={-1} data-testid="recall-import-original">
      <span>{t("发送人", "Sender", "Remitente")} · {importView.original.sender}</span>
      <time dateTime={importView.original.at || undefined} data-testid="recall-import-time">{importView.original.at?.slice(0, 19).replace("T", " ") || importView.original.timeLabel || t("原文未标时间", "No time shown in the original", "El original no indica la hora")}</time>
      <p dir="auto" data-testid="recall-import-text">{importView.original.text}</p>
    </article>}
  </> : page && <>
    {page.before && <button type="button" className="conversation-earlier" disabled={busy} onClick={() => browse(page.before!, "before")}><ArrowLeft size={16} />{t("更早的消息", "Earlier messages", "Mensajes anteriores")}</button>}
    {page.messages.map((message) => {
      const cards = message.cards?.filter(card => importAt.get(card.id) === message.id).map(card => importCard(card.id));
      if (page.channel === "me" && message.role === "assistant" && !message.text?.trim() && !message.photoIds?.length) {
        return cards?.length ? <section key={message.id} ref={message.id === page.messageId ? target : undefined} tabIndex={-1} data-message-id={message.id}>{cards}</section> : null;
      }
      const mine = message.role === "user" || message.actorUserId === userId;
      const agent = message.role === "assistant" || message.role === "agent";
      const author = agent ? "Ourever" : members.find((member) => member.id === message.actorUserId)?.name || (mine ? t("我", "Me", "Yo") : t("对方", "Your partner", "Tu pareja"));
      const row = <article key={message.id} ref={message.id === page.messageId ? target : undefined} tabIndex={-1} data-message-id={message.id} data-highlighted={highlight === message.id ? "true" : undefined}
        className={`conversation-message ${mine ? "from-me" : agent ? "from-agent" : "from-partner"} recall-original${highlight === message.id ? " is-highlighted" : ""}`}>
        {agent && page.channel === "me" && <ReportReply messageMenu replyText={message.text} language={language} channel="me" conversationId={page.conversationId} messageId={message.id} />}<span>{author}</span><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString(languageTag(language), { dateStyle: "medium", timeStyle: "short" })}</time>
        {!!message.photoIds?.length && photos(message.photoIds)}{message.text && <p>{message.text}</p>}
      </article>;
      return agent && page.channel === "us" ? <div key={message.id} className="shared-reportable">{row}
        <ReportReply messageMenu replyText={message.text} language={language} channel="us" conversationId={page.conversationId} messageId={message.id} />
      </div> : cards?.length ? <Fragment key={message.id}>{row}{cards}</Fragment> : row;
    })}
    {page.after && <button type="button" className="conversation-earlier" disabled={busy} onClick={() => browse(page.after!, "after")}>{t("较新的消息", "Newer messages", "Mensajes más recientes")}<ArrowRight size={16} /></button>}
  </>;
  return { active: Boolean(page || importView), busy, jump, close, controls, history, dateButton: <button type="button" className="conversation-call" disabled={busy || Boolean(importView) || channel === "me" && !sessionId} onClick={() => { keyboard.hide(); setPicker(!picker); setError(""); }} aria-expanded={picker} aria-label={t("按日期查找对话", "Find conversation by date", "Buscar conversación por fecha")} title={t("按日期查找对话", "Find conversation by date", "Buscar conversación por fecha")} data-testid="recall-calendar"><CalendarBlank size={21} /></button> };
}
