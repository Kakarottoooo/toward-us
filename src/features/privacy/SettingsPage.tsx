import { useEffect, useState, type ReactNode } from "react";
import { Bell, Brain, CaretRight, Crown, Check, ClockCounterClockwise, DownloadSimple, Eye, FileText, Flag, Heart, Key, Lifebuoy, LinkBreak, ListChecks, ShieldCheck, SignOut, Sticker, Translate, Trash, UserMinus, UsersThree } from "@phosphor-icons/react";
import { counted, initialOf, isolate, languageNames, languageTag, languages, localized, type Language } from "../../i18n";
import { KeyboardInput, KeyboardTextarea, useKeyboard } from "../../mobile";
import { BottomSheet } from "../navigation/Sheet";
import { PageHeader, readUsHidden, usHiddenKey } from "../conversation/ConversationHome";
import { MemoryWorkspace } from "../memories/MemoryWorkspace";
import { ProfilePage } from "../profile/ProfilePage";
import { CrisisHelp, crisisHelpTitle } from "./CrisisHelp";
import { NotificationSettings } from "./NotificationSettings";
import { jsonBody, relationshipApi } from "../relationship/api";
import { CharacterMaker } from "../character/CharacterMaker";
import { characterError, setCharacterVisible, useCoupleCharacter } from "../character/character";
import { inIosApp, MembershipPage, type Membership } from "../membership/MembershipPage";
import { inviteTitle, ReferralPage } from "../membership/ReferralPage";
import { FounderBeta } from "../membership/FounderBeta";
import { AiAccess } from "./AiAccess";
import { AI_NOTICE_VERSION, aiDisclosure } from "./AiConsent";
import "./settings.css";

type Summary = { id: string; relationshipId?: string; issueId: string; text: string; version: number; status: string; aiAccessScope: string; withdrawnAt: string | null };
type PrivacyData = { privateRetentionDays: number | null; recoveryEnabled: boolean; privateCount: number; aiConsentAt?: string | null; relationships: Array<{ id: string; status: string }>; sharedSummaries: Summary[]; consentHistory: Array<{ eventType: string; createdAt: string; sourceVersion?: number }> };
type PendingAction = { kind: "retention" | "recovery" | "export" | "delete-private" | "leave" | "account" | "ai"; days?: number | null } | { kind: "withdraw"; summary: Summary };
type Page = "account" | "main" | "access" | "referrals" | "membership" | "founder" | "profile" | "notifications" | "processors" | "memory" | "retention" | "summaries" | "history" | "recovery" | "character" | "report";
type SettingsProps = { onName: (name: string, addedPassword?: boolean) => void; onFeedback?: () => void; initialPage?: "character" | "profile" | "membership" | "referrals" | "processors"; onAsk?: (text: string) => void; onEarlierPeople?: () => void; onPartnerInvite: () => void; user: { id: string; name: string; email: string; passwordless?: boolean }; relationshipId: string | null; partnerName: string | null; language: Language; onLanguage: (language: Language) => void; onBack: () => void; onLogout: () => void; onLeft: () => void | Promise<void>; onAiConsent?: (at: string | null) => void; onDeleted: () => void | Promise<void> };

type AccountBridge = { info(): Promise<{ app_version: string; build: string }>; shareExport?(options: { contents: string }): Promise<{ completed: boolean }> };
const accountBridge = () => (window as Window & { Capacitor?: { Plugins?: { OureverFeedback?: AccountBridge } } }).Capacitor?.Plugins?.OureverFeedback;

function downloadFile(contents: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement("a"); link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One settings row in the grouped-list style of mature phone apps: icon, label, current value, and where it leads. */
function Row({ icon, tone = "blue", label, value, onClick, danger = false, testId, children }: { icon: ReactNode; tone?: "blue" | "green" | "gray" | "red" | "pink"; label: ReactNode; value?: string; onClick?: () => void; danger?: boolean; testId?: string; children?: ReactNode }) {
  const body = <><span className={`settings-icon tone-${tone}`}>{icon}</span><span className={`settings-label ${danger ? "danger" : ""}`}>{label}</span>{children}{value && <span className="settings-value">{value}</span>}{onClick && !children && <CaretRight size={16} weight="bold" className="settings-chevron" />}</>;
  return onClick ? <button type="button" className="settings-row" onClick={onClick} data-testid={testId}>{body}</button> : <div className="settings-row" data-testid={testId}>{body}</div>;
}
const Group = ({ title, note, children }: { title?: string; note?: string; children: ReactNode }) => <section className="settings-group">{title && <h2>{title}</h2>}<div className="settings-card">{children}</div>{note && <p className="settings-note">{note}</p>}</section>;

/** Settings: account, language, privacy and data, each one row deep; every irreversible step is confirmed in a sheet with the password. */
export function SettingsPage({ onName, onFeedback, initialPage, onAsk, onEarlierPeople, onPartnerInvite, user, relationshipId, partnerName, language, onLanguage, onBack, onLogout, onLeft, onAiConsent, onDeleted }: SettingsProps) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  const keyboard = useKeyboard();
  const [version, setVersion] = useState("");
  useEffect(() => {
    if (inIosApp()) {
      void accountBridge()?.info().then(info => setVersion([info.app_version, info.build && `(${info.build})`].filter(Boolean).join(" "))).catch(() => {});
    } else {
      setVersion([import.meta.env.VITE_WEB_VERSION, import.meta.env.VITE_WEB_COMMIT?.slice(0, 8)].filter(Boolean).join(" · "));
    }
  }, []);
  // A reload (or Back from a page opened here) shows the Settings page this history entry names (QA round 3).
  const [page, setPage] = useState<Page>(() => { const state = history.state as { ourever?: string; settings?: Page } | null; return (state?.ourever === "privacy" && state.settings) || initialPage || "main"; });
  // The couple's character: made by either of them, shown to both; showing it on this screen is each member's own choice.
  const { character, setCharacter } = useCoupleCharacter(Boolean(relationshipId));
  const [characterNotice, setCharacterNotice] = useState("");
  const [usShown, setUsShown] = useState(() => !readUsHidden(user.id));
  const toggleUs = () => { const next = !usShown; setUsShown(next); try { if (next) localStorage.removeItem(usHiddenKey(user.id)); else localStorage.setItem(usHiddenKey(user.id), "1"); } catch { /* the switch still applies for this visit */ } };
  const toggleCharacter = async () => {
    if (!character) return; setCharacterNotice("");
    try { setCharacter(await setCharacterVisible(!character.visible)); } catch (error) { setCharacterNotice(characterError((error as Error).message, language)); }
  };
  const characterValue = !relationshipId || !character ? "" : character.making && character.making.state !== "failed" ? t("制作中", "Making", "Creando") : !character.image ? "" : character.visible ? t("显示中", "Shown", "Visible") : t("已隐藏", "Hidden", "Oculto");
  const [data, setData] = useState<PrivacyData | null>(null);
  const [plan, setPlan] = useState<Membership["plan"] | null>(null);
  const [founder, setFounder] = useState(false);
  useEffect(() => { if (inIosApp()) return; void fetch("/api/founder/beta", { credentials: "same-origin" }).then(async (response) => setFounder(response.ok && (await response.json().catch(() => null))?.founder !== false)).catch(() => {}); }, []);
  useEffect(() => { void relationshipApi<Membership>("/api/membership").then((value) => setPlan(value.plan)).catch(() => {}); }, [page]);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [password, setPassword] = useState(""); const [confirmed, setConfirmed] = useState(false);
  const [crisisHelp, setCrisisHelp] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState(""); const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState(false); const [notice, setNotice] = useState("");
  // 举报或求助 (App Review 1.2): what it is about and what happened; it reaches the team's queue marked urgent.
  const [reportAbout, setReportAbout] = useState<"partner" | "pinky" | "other">(relationshipId ? "partner" : "pinky");
  const [reportText, setReportText] = useState(""); const [reportSent, setReportSent] = useState(false);
  const sendReport = async () => {
    keyboard.hide(); setBusy(true); setNotice("");
    try { await relationshipApi("/api/feedback", jsonBody({ text: reportText.trim(), report: reportAbout, context: { view: "settings-report" }, language })); setReportText(""); setReportSent(true); }
    catch (error) { setNotice((error as Error).message); } finally { setBusy(false); }
  };
  const allowAi = async () => {
    setBusy(true); setNotice("");
    try {
      const { aiConsentAt } = await relationshipApi<{ aiConsentAt: string }>("/api/privacy/ai-consent", jsonBody({ agree: true, noticeVersion: AI_NOTICE_VERSION, language }));
      setData((current) => current ? { ...current, aiConsentAt } : current); onAiConsent?.(aiConsentAt);
      setNotice(t("AI 功能已打开。", "AI is on.", "La IA está activada."));
    } catch (error) { setNotice((error as Error).message); } finally { setBusy(false); }
  };
  const load = async () => { try { setData(await relationshipApi<PrivacyData>(`/api/privacy?language=${language}`)); } catch (error) { setNotice((error as Error).message); } };
  useEffect(() => { void load(); }, [language]);
  const show = (next: Page) => { keyboard.hide(); setCurrent(""); setNextPassword(""); setRepeat(""); setName(user.name); setNotice(""); setPage(next); };
  // Each page below the list gets a history entry, so the phone's or browser's Back returns to the list.
  const open = (next: Page) => {
    if (next !== "main" && next !== page) history.pushState({ ...history.state, depth: (Number(history.state?.depth) || 0) + 1, settings: next }, "", location.href);
    show(next);
  };
  const backToList = () => { if (history.state?.settings) history.back(); else show("main"); };
  useEffect(() => {
    const pop = (event: PopStateEvent) => { if (event.state?.ourever === "privacy") show(event.state.settings || initialPage || "main"); };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [initialPage, user.name]);
  const [signingOut, setSigningOut] = useState(false);
  const prepare = (action: PendingAction) => { keyboard.hide(); setPending(action); setPassword(""); setConfirmed(false); setNotice(""); };
  const close = () => { keyboard.hide(); setPending(null); setPassword(""); setConfirmed(false); };
  const period = (value: number | null) => value === null ? t("由我手动删除", "Until I delete them", "Hasta que lo borre") : t(`${value} 天没更新就删除`, `After ${counted(value, "day", "days")} without changes`, `Tras ${counted(value, "día", "días")} sin cambios`);
  const actionTitle = (action: PendingAction) => ({ retention: t("更改保留期限", "Change how long private content stays", "Cambiar cuánto se conserva"), recovery: t("生成新恢复码", "Generate a new recovery code", "Generar un nuevo código"), export: t("下载我的数据", "Download my data", "Descargar mis datos"), "delete-private": t("删除我的私人内容", "Delete my private content", "Borrar mi contenido privado"), leave: t("退出当前关系", "Leave this relationship", "Salir de esta relación"), account: t("删除账号", "Delete account", "Borrar la cuenta"), ai: t("撤回第三方 AI 同意", "Withdraw third-party AI consent", "Retirar el consentimiento de IA"), withdraw: t("停止共同 AI 使用这段摘要", "Stop joint AI use of this summary", "Detener el uso de este resumen por la IA compartida") })[action.kind];
  const actionDescription = (action: PendingAction) => {
    if (action.kind === "retention") return t(`新规则：${period(action.days ?? null)}。只影响你的私人对话、私人记忆和日常记录，清理后无法恢复。共享内容、约定、提醒和同意记录不受影响。`, `New rule: ${period(action.days ?? null)}. It applies only to your private conversations, private memories and check-ins, and deleted items cannot be restored. Shared content, agreements, reminders and consent records are not affected.`, `Nueva regla: ${period(action.days ?? null)}. Solo afecta tus conversaciones privadas, recuerdos privados y registros diarios, y lo borrado no se recupera. Lo compartido, los acuerdos, recordatorios y registros de consentimiento no cambian.`);
    if (action.kind === "recovery") return t("新码会立刻让旧码失效。完整的码只显示这一次，请存到安全的地方。", "The new code replaces the old one immediately. The full code is shown only once; keep it somewhere safe.", "El nuevo código reemplaza al anterior de inmediato. Solo se muestra una vez; guárdalo en un lugar seguro.");
    if (action.kind === "export") return t("下载一份 JSON 文件，包含你自己的私人内容和你能看到的共同记录，不含伴侣的私人原文。文件里可能有敏感内容。", "Downloads a JSON file with your own private content and the shared records you can see, without your partner's private words. It may contain sensitive text.", "Descarga un archivo JSON con tu contenido privado y los registros compartidos que puedes ver, sin las palabras privadas de tu pareja. Puede contener texto sensible.");
    if (action.kind === "delete-private") return t("永久删除你的私人对话、记忆、日常记录、私人提醒、私人照片和导入的聊天记录。账号、共同内容和同意记录保留。无法撤销，也收不回对方已经看过的内容。", "Permanently deletes your private conversations, memories, check-ins, private reminders, private photos and imported chats. Your account, shared content and consent records stay. This can't be undone, and it can't take back anything your partner has already read.", "Borra para siempre tus conversaciones privadas, recuerdos, registros, recordatorios privados, fotos privadas y chats importados. Tu cuenta, lo compartido y los registros de consentimiento se conservan. No se puede deshacer ni borra lo que tu pareja ya leyó.");
    if (action.kind === "leave") return t("不需要对方同意。你们的连接会结束，“我们俩”会关闭；以前的共同记录可以在数据下载里找到。你的私人内容留在你自己的空间。", "Your partner's approval is not needed. Your connection ends and Us closes; earlier shared records stay available in your data download. Your private content stays in your own space.", "No necesitas la aprobación de tu pareja. La conexión termina y Nosotros se cierra; el historial compartido sigue en la descarga de datos. Tu contenido privado queda en tu espacio.");
    if (action.kind === "account") return t("会结束你们的连接、退出所有设备、删除你的私人内容，并匿名化你的账号。你在“我们俩”里说过的话和已经确认的约定会保留给对方。删除后无法找回，建议先下载数据。", "This ends your connection, signs out every device, deletes your private content and anonymizes your account. What you wrote in Us and confirmed agreements stay for your partner. It cannot be recovered; consider downloading your data first.", "Termina la conexión, cierra todas las sesiones, borra tu contenido privado y anonimiza tu cuenta. Lo que escribiste en Nosotros y los acuerdos confirmados se conservan para tu pareja. No se puede recuperar; considera descargar tus datos antes.");
    if (action.kind === "ai") return t("撤回后，Ourever 不再把你的内容发给第三方 AI 处理方，AI 功能会停下，直到你重新同意。已经处理过的内容不受影响。", "Ourever will stop sending your content to third-party AI processors, and AI features pause until you agree again. Content already processed is not affected.", "Ourever dejará de enviar tu contenido a proveedores de IA, y las funciones de IA se pausan hasta que vuelvas a aceptar. Lo ya procesado no cambia.");
    return t("以后共同 AI 不再使用这段摘要，已经确认的约定仍然有效。已经分享的内容无法收回。", "Joint AI will no longer use this summary; confirmed agreements stay valid. What was already shared cannot be taken back.", "La IA compartida dejará de usar este resumen; los acuerdos confirmados siguen vigentes. Lo ya compartido no se puede retirar.");
  };
  // A wrong current password says so plainly in every sheet (QA round 7), whatever the server's wording.
  const failure = (error: unknown) => (error as { code?: string }).code === "wrong_password" ? t("这个密码不对。", "That password isn't right.", "Esa contraseña no es correcta.") : (error as Error).message;
  const recentSignInHint = t("为保护账号，请在用 Google 或 Apple 重新登录后的 5 分钟内确认。", "For your security, confirm within five minutes of signing in again with Google or Apple.", "Por seguridad, confirma en los cinco minutos posteriores a volver a entrar con Google o Apple.");
  const verifyAction = !!pending && pending.kind !== "withdraw" && pending.kind !== "ai";
  const destructive = pending && ["delete-private", "leave", "account"].includes(pending.kind);
  const execute = async () => {
    if (!pending || !confirmed) return; const action = pending; setBusy(true); setNotice(""); keyboard.hide();
    try {
      const body = { password, confirm: true, language };
      if (action.kind === "retention") await relationshipApi("/api/privacy", { method: "PATCH", body: JSON.stringify({ ...body, privateRetentionDays: action.days ?? null }) });
      if (action.kind === "recovery") { const result = await relationshipApi<{ recoveryCode: string }>("/api/privacy/recovery-code", jsonBody(body)); setRecoveryCode(result.recoveryCode); setShowCode(true); }
      let exportCompleted = true;
      if (action.kind === "export") { const result = await relationshipApi<unknown>("/api/privacy/export", jsonBody(body)); const contents = JSON.stringify(result, null, 2);
        if (inIosApp()) {
          try {
            const bridge = accountBridge();
            if (bridge?.shareExport) exportCompleted = (await bridge.shareExport({ contents })).completed;
            else {
              const files = [new File([contents], "ourever-export.json", { type: "application/json" })];
              if (!navigator.canShare?.({ files })) throw new Error();
              await navigator.share({ files });
            }
          } catch (err) {
            if ((err as Error).name === "AbortError") exportCompleted = false;
            else throw new Error(t("无法共享导出文件，请重试。", "Could not share the export. Try again.", "No se pudo compartir el archivo. Inténtalo de nuevo."));
          }
        } else downloadFile(contents, "ourever-export.json", "application/json;charset=utf-8"); }
      if (action.kind === "delete-private") await relationshipApi("/api/privacy/delete-private", jsonBody(body));
      if (action.kind === "leave") { await relationshipApi("/api/privacy/leave", jsonBody(body)); await onLeft(); }
      if (action.kind === "account") { await relationshipApi("/api/privacy/account", { method: "DELETE", body: JSON.stringify(body) }); setPending(null); await onDeleted(); return; }
      if (action.kind === "ai") { const result = await relationshipApi<{ activeCallMayNeedHangup?: boolean }>("/api/privacy/ai-consent", jsonBody({ agree: false, language })); setPending(null); setData((current) => current ? { ...current, aiConsentAt: null } : current); onAiConsent?.(null); if (result.activeCallMayNeedHangup) setNotice(t("授权已撤回。请挂断其他设备上仍在进行的通话。", "Permission withdrawn. End any call still open on another device.", "Permiso retirado. Finaliza cualquier llamada que siga abierta en otro dispositivo.")); return; }
      if (action.kind === "withdraw") await relationshipApi(`/api/privacy/summaries/${action.summary.id}/withdraw`, jsonBody({ confirm: true, language, version: action.summary.version }));
      setPending(null); await load();
      setNotice(action.kind === "export" && inIosApp() ? (exportCompleted ? t("文件已共享。", "File shared.", "Archivo compartido.") : t("已取消共享。", "Sharing canceled.", "Se canceló el envío.")) : action.kind === "export" ? t("数据文件已开始下载。", "Your data file is downloading.", "Tu archivo de datos se está descargando.") : t("已完成。", "Done.", "Listo."));
    } catch (error) { setNotice(failure(error)); }
    // A wrong password keeps the sheet's tick, so trying again is just the password (QA round 7); opening a sheet resets it.
    finally { setBusy(false); setPassword(""); }
  };

  const paired = Boolean(data?.relationships.some((relationship) => ["active", "pending"].includes(relationship.status)));
  const confirmedSummaries = (data?.sharedSummaries || []).filter((summary) => summary.status === "confirmed");
  const summaryIsCurrent = (summary: Summary) => Boolean(summary.relationshipId && data?.relationships.some((relationship) => relationship.id === summary.relationshipId && relationship.status === "active"));
  const titles: Record<Page, string> = { account: t("名字与密码", "Name and password", "Nombre y contraseña"), main: t("设置", "Settings", "Ajustes"), referrals: inviteTitle(language), membership: t("Ourever 会员", "Ourever membership", "Membresía Ourever"), founder: t("内测看板", "Beta board", "Panel de beta"), profile: t("我们俩的资料", "About us two", "Sobre los dos"), processors: t("AI 与数据处理方", "AI and data processors", "IA y encargados de datos"), report: t("举报或求助", "Report or get help", "Denunciar o pedir ayuda"), access: t("Ourever 能看到什么", "What Ourever can see", "Qué puede ver Ourever"), memory: t("Ourever 记得的事", "What Ourever remembers", "Lo que Ourever recuerda"), notifications: t("通知", "Notifications", "Notificaciones"), retention: t("私人内容保留", "Private content", "Contenido privado"), summaries: t("我授权的共同摘要", "Summaries I shared", "Resúmenes que compartí"), history: t("同意与操作记录", "Consent history", "Historial de consentimiento"), recovery: t("恢复码", "Recovery code", "Código de recuperación"), character: t("我们的角色", "Our character", "Nuestro personaje") };

  const [name, setName] = useState(user.name);
  const [current, setCurrent] = useState("");
  const [nextPassword, setNextPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const saveAccount = async () => {
    setBusy(true); setNotice(""); keyboard.hide();
    try {
      await relationshipApi("/api/privacy/account", { method: "PATCH", body: JSON.stringify({
        ...(nextPassword ? { password: current } : {}), language, ...(name.trim() !== user.name ? { name: name.trim() } : {}), ...(nextPassword ? { newPassword: nextPassword } : {})
      }) });
      onName(name.trim(), !!nextPassword); setName(name.trim()); setNextPassword(""); setRepeat(""); setCurrent("");
      setNotice(t("账号已更新。", "Account updated.", "Cuenta actualizada."));
    } catch (error) { setNotice(failure(error)); } finally { setBusy(false); }
  };

  const main = <>
    <section className="settings-profile">
      <span className="settings-avatar" aria-hidden="true">{initialOf(user.name)}</span>
      <div><strong>{user.name}</strong><span>{user.email}</span><em className={partnerName ? "connected" : ""}><Heart size={13} weight="fill" />{partnerName ? t(`已和${isolate(partnerName)}连接`, `Connected with ${isolate(partnerName)}`, `Conectado con ${isolate(partnerName)}`) : t("还没连接另一半", "Not connected with your partner yet", "Aún sin conectar con tu pareja")}</em></div>
    </section>
    <Group>
      <Row icon={<Key size={18} />} label={titles.account} onClick={() => open("account")} />
      <Row icon={<Crown size={18} weight="fill" />} tone="pink" label={titles.membership} value={plan === "member" ? t("已开通", "Active", "Activa") : plan === "free" ? t("免费版", "Free", "Gratis") : ""} onClick={() => open("membership")} testId="settings-membership" />
      <Row icon={<UsersThree size={18} weight="bold" />} tone="green" label={titles.referrals} onClick={() => open("referrals")} testId="settings-referrals" />
      {!relationshipId && <Row icon={<UsersThree size={18} />} tone="pink" label={t("伴侣邀请", "Partner invitation", "Invitación de pareja")} onClick={onPartnerInvite} />}
      {founder && <Row icon={<ListChecks size={18} weight="bold" />} tone="green" label={titles.founder} onClick={() => open("founder")} testId="settings-founder" />}
      <Row icon={<Heart size={18} weight="fill" />} tone="pink" label={titles.profile} value={partnerName ? t(`你、${isolate(partnerName)}和你们俩`, `You, ${isolate(partnerName)}, and the two of you`, `Tú, ${isolate(partnerName)} y los dos juntos`) : ""} onClick={() => open("profile")} testId="settings-profile" />
    </Group>
    <Group title={t("通用", "General", "General")}>
      <Row icon={<Translate size={18} weight="bold" />} testId="settings-language" label={language === "en"
        ? <>Language · <span lang="zh-CN">语言</span></>
        : <>{t("语言", "Language", "Idioma")} · <span lang="en">Language</span></>}>
        <span className="settings-segmented" role="group" aria-label={t("选择界面语言", "Choose display language", "Elegir idioma de la interfaz")}>
          {languages.map((item) => <button key={item} type="button" lang={languageTag(item)} className={language === item ? "active" : ""} aria-pressed={language === item} onClick={() => onLanguage(item)}>{languageNames[item]}</button>)}
        </span>
      </Row>
      <Row icon={<Bell size={18} weight="bold" />} tone="red" label={titles.notifications} onClick={() => open("notifications")} testId="settings-notifications" />
      <Row icon={<Sticker size={18} weight="bold" />} tone="pink" label={titles.character} value={characterValue} onClick={() => open("character")} testId="settings-character" />
    </Group>
    <Group note={usShown ? t("“我们俩”是你、TA 和 Ourever 一起的对话。不喜欢可以关掉，只影响你自己的屏幕。", "Us is the chat for you, your partner and Ourever. If it isn't for you, turn it off; it only changes your own screen.", "Nosotros es el chat entre tú, tu pareja y Ourever. Si no te gusta, apágalo; solo cambia tu pantalla.") : t("已隐藏：顶部只剩“只有我”，TA 在“我们俩”里说的话你在这里看不到。你们的关系、日历和共享内容都不变，随时可以再打开。", "Hidden: the top shows only Just me, and you won't see what your partner says in Us here. Your relationship, calendar and shared things stay the same; turn it back on anytime.", "Oculto: arriba solo queda Solo yo y aquí no verás lo que tu pareja diga en Nosotros. Su relación, calendario y lo compartido siguen igual; vuelve a activarlo cuando quieras.")}>
      <label className="settings-row settings-switch-row"><span className="settings-icon tone-pink"><UsersThree size={18} weight="bold" /></span><span className="settings-switch-text"><span>{t("显示“我们俩”", "Show Us", "Mostrar Nosotros")}</span></span><input type="checkbox" role="switch" className="settings-switch" checked={usShown} onChange={toggleUs} data-testid="show-us" /></label>
    </Group>
    <Group title={t("隐私与安全", "Privacy & safety", "Privacidad y seguridad")} note={t("退出关系或管理自己的数据，都不需要对方批准。", "Leaving a relationship or managing your own data never needs your partner's approval.", "Salir de una relación o gestionar tus datos nunca requiere la aprobación de tu pareja.")}>
      <Row icon={<Lifebuoy size={18} />} tone="blue" label={crisisHelpTitle(language)} onClick={() => setCrisisHelp(true)} testId="settings-crisis-help" />
      <Row icon={<Eye size={18} weight="bold" />} tone="blue" label={titles.access} onClick={() => open("access")} testId="settings-access" />
      <Row icon={<Brain size={18} weight="bold" />} tone="pink" label={titles.memory} onClick={() => open("memory")} testId="settings-memory" />
      <Row icon={<ShieldCheck size={18} weight="bold" />} tone="green" label={titles.processors} onClick={() => open("processors")} testId="settings-processors" />
      <Row icon={<ClockCounterClockwise size={18} weight="bold" />} tone="blue" label={t("私人内容保留", "Keep private content", "Conservar lo privado")} value={data ? period(data.privateRetentionDays) : ""} onClick={() => open("retention")} />
      <Row icon={<Eye size={18} weight="bold" />} tone="pink" label={titles.summaries} value={data ? String(confirmedSummaries.length) : ""} onClick={() => open("summaries")} />
      <Row icon={<ListChecks size={18} weight="bold" />} tone="gray" label={titles.history} onClick={() => open("history")} />
      {relationshipId && onEarlierPeople && <Row icon={<Eye size={18} weight="bold" />} tone="gray" label={t("以前的档案", "Earlier people", "Personas anteriores")} onClick={onEarlierPeople} testId="settings-earlier-people" />}
    </Group>
    <Group title={t("账号与数据", "Account and data", "Cuenta y datos")}>
      <Row icon={<DownloadSimple size={18} weight="bold" />} tone="blue" label={t("下载我的数据", "Download my data", "Descargar mis datos")} onClick={() => prepare({ kind: "export" })} />
    </Group>
    <Group title={t("帮助与条款", "Help and terms", "Ayuda y condiciones")}>
      {onFeedback && <Row icon={<Flag size={18} />} tone="gray" label={t("应用反馈", "App feedback", "Comentarios sobre la app")} onClick={onFeedback} testId="settings-feedback" />}
      <Row icon={<Flag size={18} weight="bold" />} tone="red" label={titles.report} onClick={() => { setReportSent(false); open("report"); }} testId="settings-report" />
      <Row icon={<Lifebuoy size={18} weight="bold" />} tone="blue" label={t("帮助与支持", "Help and support", "Ayuda y soporte")} onClick={() => location.assign(`/support?lang=${language}`)} testId="settings-support" />
      <Row icon={<ShieldCheck size={18} weight="bold" />} tone="green" label={t("隐私政策", "Privacy Policy", "Política de privacidad")} onClick={() => location.assign(`/privacy?lang=${language}`)} testId="settings-privacy-policy" />
      <Row icon={<FileText size={18} weight="bold" />} tone="gray" label={t("使用条款", "Terms of Use", "Condiciones de uso")} onClick={() => location.assign(`/terms?lang=${language}`)} testId="settings-terms" />
    </Group>
    <Group title={t("账号保护与删除", "Account security and deletion", "Seguridad y eliminación de la cuenta")} note={user.passwordless ? recentSignInHint : data ? t(`你有 ${data.privateCount} 项已保存的私人条目（例如一段对话或一张照片）。每一项都会先说明影响，再请你输入密码确认。`, `You have ${counted(data.privateCount, "saved private item", "saved private items")} (for example, a conversation or a photo). Each step explains what it does and asks for your password first.`, `Contenido privado guardado: ${data.privateCount} (por ejemplo, una conversación o una foto). Cada paso explica lo que hace y pide tu contraseña.`) : undefined}>
      {paired && <Row icon={<LinkBreak size={18} weight="bold" />} tone="red" danger label={t("退出当前关系", "Leave this relationship", "Salir de esta relación")} onClick={() => prepare({ kind: "leave" })} />}
      <Row icon={<Trash size={18} weight="bold" />} tone="red" danger label={t("删除我的私人内容", "Delete my private content", "Borrar mi contenido privado")} onClick={() => prepare({ kind: "delete-private" })} />
      <Row icon={<UserMinus size={18} weight="bold" />} tone="red" danger label={t("删除账号", "Delete account", "Borrar la cuenta")} onClick={() => prepare({ kind: "account" })} />
      <Row icon={<Key size={18} weight="bold" />} tone="gray" label={titles.recovery} value={data ? data.recoveryEnabled ? t("已设置", "On", "Activado") : t("未设置", "Not set up", "Sin configurar") : ""} onClick={() => open("recovery")} />
    </Group>
    <CrisisHelp language={language} open={crisisHelp} onOpenChange={setCrisisHelp} />
    <Group>
      <Row icon={<SignOut size={18} weight="bold" />} tone="gray" label={t("退出登录", "Sign out", "Cerrar sesión")} onClick={() => { keyboard.hide(); setSigningOut(true); }} testId="settings-logout" />
    </Group>
    <p className="settings-footer">Ourever{version && ` · ${t("版本", "Version", "Versión")} ${version}`}</p>
  </>;

  const processors: Array<[string, string]> = [
    [t("账号登录", "Account sign-in", "Acceso a la cuenta"), t("选择 Google 或 Apple 登录时，相应提供方验证你的身份，并与 Ourever 共享账号标识及获准提供的邮箱和姓名。", "When you choose Google or Apple, that provider verifies your identity and shares an account identifier and the email and name you authorize with Ourever.", "Cuando eliges Google o Apple, ese proveedor verifica tu identidad y comparte con Ourever un identificador y el correo y el nombre que autorices.")],
    [t("密码重设邮件", "Password reset email", "Correo para restablecer la contraseña"), t("Resend 使用你的邮箱地址投递你申请的重设链接。", "Resend uses your email address to deliver the reset link you request.", "Resend utiliza tu dirección de correo para enviarte el enlace que solicites.")],
    [t("私聊与语音", "Private chats and voice", "Chats privados y voz"), t("由 AI 服务处理，我们要求它不保存这些内容。", "Our AI provider processes them; we ask it not to keep them.", "Los procesa nuestro proveedor de IA, y le pedimos que no los guarde.")],
    ["iMessage", t("如果你用 iMessage 和 Ourever 聊天，消息会经过 Apple 和 Sendblue。", "If you talk to Ourever over iMessage, messages pass through Apple and Sendblue.", "Si hablas con Ourever por iMessage, los mensajes pasan por Apple y Sendblue.")],
    [t("推送通知", "Push notifications", "Notificaciones"), t("经过手机或浏览器的推送服务；每日一问等问题会写在通知里。锁屏是否显示内容取决于系统的通知预览设置。", "Pass through your phone or browser's push service; questions such as the daily question appear in the notification. Lock-screen content depends on your system's notification preview settings.", "Pasan por el servicio de notificaciones del teléfono o navegador; incluyen preguntas como la diaria. Lo que aparece en la pantalla bloqueada depende de los ajustes de vista previa del sistema.")],
    [t("“我们俩”", "Us", "Nosotros"), t("你们两人都能看到这里的全部内容。", "You both see everything in it.", "Los dos ven todo lo que hay ahí.")],
    [t("导入的聊天记录", "Imported chats", "Chats importados"), t("只有导入的人能看到；对方同意后才会有一份共享的分析。", "Only the person who imported them can see them; a shared analysis exists only after the other agrees.", "Solo los ve quien los importó; un análisis compartido existe solo si el otro acepta.")],
    [t("删除账号后", "After deleting your account", "Después de borrar la cuenta"), t("你在“我们俩”里说过的话会留给对方。", "What you wrote in Us stays for your partner.", "Lo que escribiste en Nosotros queda para tu pareja.")],
  ];
  const sub: Record<Exclude<Page, "main">, ReactNode> = {
    referrals: <ReferralPage language={language} />,
    founder: <FounderBeta language={language} />,
    access: <AiAccess language={language} onOpen={open} />,
    account: <form className="settings-sheet" onSubmit={event => { event.preventDefault(); void saveAccount(); }}>
      <label>{t("显示名字", "Display name", "Nombre visible")}<KeyboardInput required maxLength={24} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>{t("新密码（可选，10–128 个字符）", "New password (optional, 10–128 characters)", "Nueva contraseña (opcional, de 10 a 128 caracteres)")}<KeyboardInput autoComplete="new-password" type="password" minLength={10} maxLength={128} value={nextPassword} onChange={e => setNextPassword(e.target.value)} /></label>
      {nextPassword && <label>{t("再次输入新密码", "Repeat new password", "Repite la nueva contraseña")}<KeyboardInput autoComplete="new-password" type="password" required maxLength={128} value={repeat} onChange={e => setRepeat(e.target.value)} /></label>}
      {nextPassword && repeat && repeat !== nextPassword && <p role="alert">{t("两次密码不同。", "The passwords do not match.", "Las contraseñas no coinciden.")}</p>}
      {/* Only a password change asks for the current password; a new display name doesn't. */}
      {nextPassword && (user.passwordless ? <p>{recentSignInHint}</p> : <label>{t("当前密码", "Current password", "Contraseña actual")}<KeyboardInput autoComplete="current-password" type="password" required maxLength={128} value={current} onChange={e => setCurrent(e.target.value)} /></label>)}
      <button type="submit" onMouseDown={(event) => event.preventDefault()} disabled={busy || (!!nextPassword && !user.passwordless && !current) || !name.trim() || (name.trim() === user.name && !nextPassword) || (!!nextPassword && (nextPassword.length < 10 || nextPassword !== repeat))}>{t("保存更改", "Save changes", "Guardar cambios")}</button>
    </form>,
    membership: <MembershipPage language={language} userId={user.id} partnerName={partnerName} onInvite={() => open("referrals")} />,
    profile: <ProfilePage language={language} relationshipId={relationshipId} />,
    notifications: <NotificationSettings language={language} />,
    character: <>
      <CharacterMaker language={language} paired={Boolean(relationshipId)} character={character} onChange={setCharacter} />
      {character?.image && <Group note={character.uploadedByMe ? t("由你上传。只影响你自己的屏幕，TA 那边照常显示。", "You uploaded it. This only changes your own screen; your partner still sees it.", "Lo subiste tú. Solo cambia tu pantalla; tu pareja lo sigue viendo.") : t(`由${partnerName || "TA"}上传。只影响你自己的屏幕，TA 那边照常显示。`, `${partnerName || "Your partner"} uploaded it. This only changes your own screen; they still see it.`, `Lo subió ${partnerName || "tu pareja"}. Solo cambia tu pantalla; tu pareja lo sigue viendo.`)}>
        <label className="settings-row settings-switch-row"><span className="settings-icon tone-pink"><Sticker size={18} weight="bold" /></span><span className="settings-switch-text"><span>{t("在对话顶部显示", "Show at the top of the chat", "Mostrar arriba del chat")}</span></span><input type="checkbox" role="switch" className="settings-switch" checked={character.visible} onChange={() => void toggleCharacter()} data-testid="character-visible" /></label>
      </Group>}
      {characterNotice && <p className="settings-error" role="alert">{characterNotice}</p>}
    </>,
    memory: <><p className="settings-intro">{t("这些是 Ourever 为了更懂你们而记下的偏好和经验，比如“吵架时先安静十分钟”。你说“记住……”时它会记下；这里可以查看、修改、删除，以及决定 AI 能不能用。", "These are preferences and lessons Ourever keeps to understand you better, like “take ten quiet minutes before talking”. It keeps one when you say “remember…”; here you can review, edit or delete them and decide whether AI may use them.", "Son preferencias y aprendizajes que Ourever guarda para entenderte mejor, como «diez minutos de calma antes de hablar». Guarda uno cuando dices «recuerda…»; aquí puedes revisarlos, editarlos o borrarlos y decidir si la IA puede usarlos.")}</p><MemoryWorkspace language={language} userId={user.id} relationshipId={relationshipId} compose={false} /></>,
    processors: <>
      <Group title={t("第三方 AI", "Third-party AI", "IA de terceros")} note={data?.aiConsentAt ? t(`你在 ${new Date(data.aiConsentAt).toLocaleDateString(languageTag(language))} 同意了。`, `You agreed on ${new Date(data.aiConsentAt).toLocaleDateString(languageTag(language))}.`, `Aceptaste el ${new Date(data.aiConsentAt).toLocaleDateString(languageTag(language))}.`) : undefined}>
        <div className="settings-row settings-text-row"><strong>OpenAI · Anthropic · Replicate</strong><p>{aiDisclosure(language)}</p></div>
        {data && !data.aiConsentAt && <button type="button" className="settings-row settings-action" disabled={busy} onClick={() => void allowAi()} data-testid="allow-ai-consent">{t("同意第三方 AI 处理，打开 AI 功能", "Allow third-party AI and turn AI on", "Permitir la IA de terceros y activarla")}</button>}
        {data?.aiConsentAt && <button type="button" className="settings-row settings-action" onClick={() => prepare({ kind: "ai" })} data-testid="withdraw-ai-consent">{t("撤回第三方 AI 同意", "Withdraw third-party AI consent", "Retirar el consentimiento de IA")}</button>}
      </Group>
      <Group>{processors.map(([title, text]) => <div key={title} className="settings-row settings-text-row"><strong>{title}</strong><p>{text}</p></div>)}</Group>
    </>,
    report: reportSent ? <Group note={relationshipId ? t("如果想马上停止和对方的联系，可以在“设置 → 退出当前关系”结束连接，对方将无法再看到你或给你发消息，不需要对方同意。", "To stop contact right away, use Settings → Leave this relationship: the other person can no longer see you or message you, and no approval is needed.", "Para cortar el contacto al instante, usa Ajustes → Salir de esta relación: la otra persona ya no puede verte ni escribirte, sin necesidad de su aprobación.") : undefined}>
      <div className="settings-row settings-text-row" role="status" data-testid="report-sent"><strong>{t("收到了，谢谢你告诉我们。", "Thanks, we got it.", "Gracias, lo recibimos.")}</strong><p>{t("我们会在 24 小时内处理，必要时删除内容或停用账号。", "We act within 24 hours and remove content or suspend accounts when needed.", "Lo atendemos en 24 horas y retiramos contenido o suspendemos cuentas si hace falta.")}</p></div>
    </Group> : <form className="report-form" onSubmit={(event) => { event.preventDefault(); if (reportText.trim()) void sendReport(); }} data-testid="report-form">
      <fieldset><legend>{t("要举报或求助的是", "This is about", "Se trata de")}</legend>
        {(relationshipId ? ["partner", "pinky", "other"] as const : ["pinky", "other"] as const).map((about) => <label key={about}><input type="radio" name="report-about" value={about} checked={reportAbout === about} onChange={() => setReportAbout(about)} />{about === "partner" ? t(`${partnerName || "TA"}发的内容`, `What ${partnerName || "my partner"} sent`, `Lo que envió ${partnerName || "mi pareja"}`) : about === "pinky" ? t("Ourever 的回复", "A reply from Ourever", "Una respuesta de Ourever") : t("其他问题", "Something else", "Otra cosa")}</label>)}
      </fieldset>
      <KeyboardTextarea value={reportText} maxLength={4000} placeholder={t("发生了什么？可以贴上原话。", "What happened? You can paste the words.", "¿Qué pasó? Puedes pegar el texto.")} onChange={(event) => setReportText(event.target.value)} onBlur={() => keyboard.hide()} data-testid="report-text" />
      <p>{t("只有 Ourever 团队会看到，对方不会知道是你举报的。我们会在 24 小时内处理。", "Only the Ourever team sees this; the other person is not told it was you. We act within 24 hours.", "Solo lo ve el equipo de Ourever; la otra persona no sabrá que fuiste tú. Lo atendemos en 24 horas.")}</p>
      <button type="submit" disabled={busy || !reportText.trim()} data-testid="report-submit">{busy ? t("正在发送…", "Sending…", "Enviando…") : t("发送", "Send", "Enviar")}</button>
    </form>,
    retention: <Group note={t("按最后一次更新的时间计算，只包括私人对话、私人记忆和日常记录。", "Counted from the last change; covers only private conversations, private memories and check-ins.", "Se cuenta desde el último cambio; solo incluye conversaciones privadas, recuerdos privados y registros diarios.")}>
      {[null, 7, 30, 90, 365].map((value) => <button key={String(value)} type="button" className="settings-row" onClick={() => value !== data?.privateRetentionDays && prepare({ kind: "retention", days: value })}><span className="settings-label">{period(value)}</span>{value === (data?.privateRetentionDays ?? null) && <Check size={18} weight="bold" className="settings-check" />}</button>)}
    </Group>,
    summaries: confirmedSummaries.length ? <Group note={t("关系记忆有单独的双人授权，在“回忆”里管理。", "Relationship memories have their own two-person consent, managed in Moments.", "Los recuerdos tienen su propio consentimiento de ambos, en Momentos.")}>{confirmedSummaries.map((summary) => <div key={summary.id} className="settings-row settings-text-row"><p>{summary.text}</p><small>v{summary.version} · {!summaryIsCurrent(summary) ? t("关系已结束，不再使用", "Relationship ended; no longer used", "Relación terminada; ya no se usa") : summary.withdrawnAt || summary.aiAccessScope === "none" ? t("已停止 AI 使用", "AI use stopped", "Uso de IA detenido") : t("共同 AI 可以使用", "Joint AI may use it", "La IA compartida puede usarlo")}</small>{summaryIsCurrent(summary) && !summary.withdrawnAt && summary.aiAccessScope !== "none" && <button type="button" className="settings-link" disabled={busy} onClick={() => prepare({ kind: "withdraw", summary })}>{t("停止 AI 使用", "Stop AI use", "Detener uso de IA")}</button>}</div>)}</Group> : <p className="settings-empty">{t("你还没有确认分享过摘要。", "You haven't shared any summaries yet.", "Aún no compartiste resúmenes.")}</p>,
    history: data?.consentHistory.length ? <Group note={t("最近 50 条，不含私人原文。", "The latest 50, without private words.", "Los últimos 50, sin textos privados.")}>{data.consentHistory.map((event, index) => <div key={`${event.createdAt}:${index}`} className="settings-row settings-text-row"><strong>{consentLabel(event.eventType, language)}{event.sourceVersion ? ` · v${event.sourceVersion}` : ""}</strong><small>{new Date(event.createdAt).toLocaleString(languageTag(language), { dateStyle: "medium", timeStyle: "short" })}</small></div>)}</Group> : <p className="settings-empty">{t("还没有记录。", "Nothing yet.", "Aún no hay nada.")}</p>,
    recovery: <>
      <Group note={t("忘记密码时，可在登录页通过注册邮箱或一次性恢复码重设。", "Use your account email or a one-time recovery code to reset your password from sign-in.", "Desde el inicio de sesión puedes restablecer la contraseña con tu correo o un código de recuperación de un solo uso.")}>
        <Row icon={<Key size={18} weight="bold" />} tone="gray" label={t("状态", "Status", "Estado")} value={data?.recoveryEnabled ? t("已设置", "On", "Activado") : t("未设置", "Not set up", "Sin configurar")} />
        <button type="button" className="settings-row settings-action" onClick={() => prepare({ kind: "recovery" })}>{data?.recoveryEnabled ? t("更换恢复码", "Replace recovery code", "Reemplazar código") : t("生成恢复码", "Generate recovery code", "Generar código")}</button>
      </Group>
      {recoveryCode && <section className="settings-code" role="status"><strong>{t("这是你的新恢复码，只显示这一次", "Your new recovery code, shown only once", "Tu nuevo código, solo se muestra una vez")}</strong>{showCode ? <code>{recoveryCode}</code> : <p>••••••••••••</p>}
        <div><button type="button" onClick={() => downloadFile(`${t("Ourever 一次性恢复码，请安全保存。", "Ourever one-time recovery code. Keep it safe.", "Código de un solo uso de Ourever. Guárdalo bien.")}\n\n${recoveryCode}\n`, "ourever-recovery-code.txt", "text/plain;charset=utf-8")}><DownloadSimple size={16} />{t("保存到文件", "Save to a file", "Guardar en un archivo")}</button><button type="button" className="quiet" onClick={() => setShowCode(!showCode)}>{showCode ? t("隐藏", "Hide", "Ocultar") : t("显示", "Show", "Mostrar")}</button><button type="button" className="quiet" onClick={() => { setRecoveryCode(""); setShowCode(false); }}>{t("我已保存", "I saved it", "Ya lo guardé")}</button></div></section>}
    </>,
  };

  return <div className="paper-screen relationship-shell settings-screen" data-feedback-view={page === "main" ? "settings" : "settings-" + page}>
    {/* A page opened straight from the conversation (the character, from the tour) goes back there; others go back to Settings. */}
    <PageHeader language={language} title={titles[page]} {...(page === "main" || page === initialPage ? { onBack } : { onBack: backToList, backLabel: titles.main })} />
    <main className="relationship-main settings-main"><div className="settings-body" data-testid="settings-screen">
      {page === "main" ? main : sub[page]}
      {notice && !pending && <p className="settings-notice" role="status">{notice}</p>}
    </div></main>
    <BottomSheet open={Boolean(pending)} onOpenChange={(next) => { if (!next) close(); }} title={pending ? actionTitle(pending) : ""} snap={0.8}>
      {pending && <form className="settings-sheet" onSubmit={(event) => { event.preventDefault(); void execute(); }}>
        <p>{actionDescription(pending)}</p>
        {pending.kind === "withdraw" && <blockquote>{pending.summary.text}</blockquote>}
        {/* The checkbox comes first so the sheet opens without focusing the password field and raising the keyboard. */}
        <label className="settings-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span>{t("我明白上面的影响", "I understand what this does", "Entiendo lo que hace")}</span></label>
        {verifyAction && (user.passwordless ? <p>{recentSignInHint}</p> : <label><span>{t("输入当前密码", "Enter your password", "Escribe tu contraseña")}</span><KeyboardInput type="password" autoComplete="current-password" required maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} onBlur={() => keyboard.hide()} /></label>)}
        {notice && <p className="settings-error" role="alert">{notice}</p>}
        <button type="submit" className={destructive ? "danger" : ""} disabled={busy || !confirmed || (verifyAction && !user.passwordless && !password)}>{busy ? t("正在处理…", "Working…", "Procesando…") : actionTitle(pending)}</button>
        <button type="button" className="quiet" disabled={busy} onClick={close}>{t("取消", "Cancel", "Cancelar")}</button>
      </form>}
    </BottomSheet>
    <BottomSheet open={signingOut} onOpenChange={setSigningOut} title={t("退出登录？", "Sign out?", "¿Cerrar sesión?")}>
      <div className="settings-sheet">
        <p>{t("退出后，这台设备不再收到通知，要重新登录才能看到你的对话。", "This device stops getting notifications, and you'll need to sign in again to see your conversations.", "Este dispositivo dejará de recibir avisos y tendrás que volver a iniciar sesión para ver tus conversaciones.")}</p>
        <button type="button" className="danger" disabled={busy} onClick={() => { setBusy(true); void Promise.resolve(onLogout()).finally(() => setBusy(false)); }} data-testid="settings-logout-confirm">{t("退出登录", "Sign out", "Cerrar sesión")}</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => setSigningOut(false)}>{t("取消", "Cancel", "Cancelar")}</button>
      </div>
    </BottomSheet>
  </div>;
}

function consentLabel(eventType: string, language: Language) {
  const labels: Record<string, [string, string, string]> = {
    "privacy.retention_changed": ["更新私人保留期限", "Private retention updated", "Conservación privada actualizada"], "privacy.ai_consent_given": ["同意第三方 AI 处理", "Agreed to third-party AI", "Aceptó la IA de terceros"], "privacy.ai_consent_withdrawn": ["撤回第三方 AI 同意", "Withdrew third-party AI consent", "Retiró el consentimiento de IA"], "privacy.private_data_deleted": ["删除私人内容", "Private content deleted", "Contenido privado borrado"], "account.recovery_code_rotated": ["生成新恢复码", "New recovery code generated", "Nuevo código generado"], "account.recovered": ["使用恢复码找回账号", "Account recovered with code", "Cuenta recuperada con código"], "relationship.left": ["退出关系", "Left relationship", "Salida de la relación"], "summary.ai_access_withdrawn": ["撤回摘要 AI 使用", "Summary AI use withdrawn", "Uso de IA del resumen retirado"],
    "memory.created": ["保存私人记忆", "Private memory saved", "Recuerdo privado guardado"], "memory.corrected": ["纠正记忆并更新授权", "Memory corrected and consent updated", "Recuerdo corregido y permiso actualizado"], "memory.shared": ["确认分享记忆候选", "Memory candidate shared", "Propuesta de recuerdo compartida"], "memory.ai_approved": ["批准当前版本的记忆 AI 使用", "Current memory version approved for AI", "Versión actual del recuerdo autorizada para IA"], "memory.ai_withdrawn": ["撤回记忆 AI 使用", "Memory AI use withdrawn", "Uso de IA del recuerdo retirado"], "memory.archived": ["归档私人记忆", "Private memory archived", "Recuerdo privado archivado"], "memory.deleted": ["删除私人记忆", "Private memory deleted", "Recuerdo privado borrado"], "checkin.created": ["保存私人日常记录", "Private check-in saved", "Registro privado guardado"], "checkin.shared": ["确认分享日常记录", "Check-in share confirmed", "Registro compartido confirmado"], "checkin.deleted": ["删除私人日常记录", "Private check-in deleted", "Registro privado borrado"],
  };
  return labels[eventType] ? localized(language, ...labels[eventType]) : localized(language, "已记录的内容或授权操作", "Recorded content or consent action", "Acción registrada de contenido o permiso");
}
