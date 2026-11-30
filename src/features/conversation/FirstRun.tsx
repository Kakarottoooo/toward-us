import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import { localized, type Language } from "../../i18n";
import { KeyboardInput, MobileScroll, useKeyboard } from "../../mobile";
import type { Pairing } from "../../Prototype";
import { AiConsentScreen } from "../privacy/AiConsent";
import { relationshipApi } from "../relationship/api";
import { PartnerInvite } from "./PartnerInvite";
import "./first-run.css";
import { draftKey, readDraft, type Draft } from "./firstRunDraft";
import type { Operation } from "../../operationDiagnostics";

export { firstRunInProgress } from "./firstRunDraft";

type Preferences = { preferredName: string; completed: boolean };
const endpoint = "/api/privacy/first-run";

export function FirstRun({ user, feedback, language, pairing, onPairingChange, onRefreshPairing, onAgreed, onDecline, onDeclineAi = onDecline }: {
  user: { id: string; name: string; nameSet?: boolean }; feedback: ReactNode; language: Language; pairing: Pairing | null;
  onPairingChange: (next: Pairing | null) => void; onRefreshPairing: () => Promise<void>;
  onAgreed: (at: string) => void; onDecline: () => void; onDeclineAi?: () => void;
}) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  const key = draftKey(user.id);
  const keyboard = useKeyboard();
  const [draft, setDraft] = useState<Draft | null>(() => readDraft(key));
  const [returning, setReturning] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const setupOperation = useRef<Promise<Operation | null> | null>(null);
  // The name given at sign-up is not asked again (QA round 4): those members start on the invite step, one step fewer. A name
  // the server made up ("我" for an empty one, an email's local part) is not theirs, so it is still asked (QA round 5).
  const named = user.nameSet !== false && Boolean(user.name.trim());
  // Once the partner has joined, this step names them and leads to Us (the AI choice still comes first) instead of "my private space".
  const partner = pairing?.status === "active" ? pairing.members.find(member => member.id !== user.id)?.name?.trim() || t("伴侣", "Your partner", "Tu pareja") : "";
  useEffect(() => {
    if (readDraft(key)) return;
    let active = true;
    setError(false);
    relationshipApi<Preferences>(endpoint, { signal: AbortSignal.timeout(12000) }).then(prefs => {
      if (!active) return;
      setReturning(prefs.completed);
      setDraft({ step: prefs.completed ? 3 : named ? 2 : 1, name: prefs.preferredName || (named || user.name !== "我" ? user.name : "") });
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [key, user.name, attempt]);

  const change = (next: Draft) => {
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* still usable in memory */ }
    setDraft(next); setError(false);
  };
  const clear = () => { try { localStorage.removeItem(key); } catch { /* optional storage */ } };
  const go = (step: Draft["step"]) => { keyboard.hide(); if (draft) change({ ...draft, step }); };
  const next = async () => {
    if (!draft || saving) return;
    keyboard.hide(); setError(false); setSaving(true);
    const operation = import("../../operationDiagnostics").then(m => m.startOperation("first_use")).catch(() => null);
    setupOperation.current = operation;
    try {
      await relationshipApi(endpoint, { method: "PUT", body: JSON.stringify({ preferredName: draft.name }), signal: AbortSignal.timeout(12000) });
      change({ ...draft, step: 3 });
      void operation.then(span => span?.report("waiting_for_user"));
    } catch (error) { void operation.then(span => span?.failure(error)); setError(true); }
    finally { setSaving(false); }
  };
  const progress = draft && <nav className="first-run-progress" aria-label={t("设置进度", "Setup progress", "Progreso de configuración")}>
    <button type="button" aria-label={t("返回", "Back", "Volver")} disabled={saving} onClick={() => draft.step === 1 || (named && draft.step === 2) ? onDecline() : go(draft.step === 3 ? 2 : 1)}><ArrowLeft size={21} /></button>
    <span role="status">{(() => { const at = named ? draft.step - 1 : draft.step, of = named ? 2 : 3; return t(`第 ${at} 步，共 ${of} 步`, `Step ${at} of ${of}`, `Paso ${at} de ${of}`); })()}</span>
  </nav>;
  const header = <div className="first-run-top">{!returning && progress}{feedback}</div>;
  const problem = t("暂时连不上 Ourever。检查网络后重试。", "Ourever couldn’t connect. Check your connection and try again.", "No se pudo conectar con Ourever. Comprueba tu conexión y vuelve a intentarlo.");
  if (draft?.step === 3) return <AiConsentScreen language={language} header={header}
    onAgreed={at => {
      clear(); onAgreed(at);
      void setupOperation.current?.then(span => { span?.report("accepted"); span?.afterRender("[data-testid=conversation-input]"); });
    }} onDecline={() => {
      clear(); onDeclineAi();
      void setupOperation.current?.then(span => span?.report("cancelled"));
    }} />;
  return <MobileScroll key={draft?.step} className="paper-screen first-run-screen"><main className="first-run">
    {header}
    {!draft ? <><p role="status">{error ? problem : t("正在打开…", "Opening…", "Abriendo…")}</p>
      {error && <button className="primary-action" onClick={() => setAttempt(n => n + 1)}>{t("重试", "Retry", "Reintentar")}</button>}</>
      : draft.step === 1 ? <>
        <h1>{t("欢迎来到 Ourever", "Welcome to Ourever", "Te damos la bienvenida a Ourever")}</h1>
        <p>{t("你可以先私下聊聊感情里的小事，也可以邀请伴侣一起聊。", "Talk through a moment in your relationship privately, or invite your partner to talk together.", "Habla en privado sobre un momento de tu relación o invita a tu pareja para conversar juntos.")}</p>
        <label className="first-run-name">{t("在私人空间里怎么称呼你？", "What should we call you in your private space?", "¿Cómo te llamamos en tu espacio privado?")}
          <KeyboardInput value={draft.name} maxLength={24} autoComplete="given-name" onChange={e => change({ ...draft, name: e.target.value })} />
        </label>
        <button type="button" className="primary-action" disabled={!draft.name.trim()} onClick={() => go(2)}>{t("继续", "Continue", "Continuar")}</button>
      </> : <>
        {named ? <><h1>{t("欢迎来到 Ourever", "Welcome to Ourever", "Te damos la bienvenida a Ourever")}</h1>
          <p>{t("你可以先私下聊聊感情里的小事，也可以邀请伴侣一起聊。", "Talk through a moment in your relationship privately, or invite your partner to talk together.", "Habla en privado sobre un momento de tu relación o invita a tu pareja para conversar juntos.")}</p></>
          : <h1>{t("你们的共同空间", "A space for the two of you", "Un espacio para los dos")}</h1>}
        {partner ? <p role="status" className="first-run-joined">{t(`${partner}已加入，你们可以在「我们俩」里一起聊了。`, `${partner} has joined. You can talk together in Us.`, `${partner} ya se unió. Pueden hablar juntos en Nosotros.`)}</p> :
          <PartnerInvite userId={user.id} language={language} pairing={pairing} onPairingChange={onPairingChange} onRefreshPairing={onRefreshPairing} />}
        {error && <p role="alert">{problem}</p>}
        <button className={partner ? "primary-action" : "secondary-action"} type="button" disabled={saving} onClick={() => void next()}>
          {saving ? t("正在保存…", "Saving…", "Guardando…") : error ? t("重试", "Retry", "Reintentar")
            : partner ? t(`去和${partner}聊`, `Go to Us with ${partner}`, `Ir a Nosotros con ${partner}`) : t("进入我的私人空间", "Continue to my private space", "Ir a mi espacio privado")}
        </button>
      </>}
  </main></MobileScroll>;
}
