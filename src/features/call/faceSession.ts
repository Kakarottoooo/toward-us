import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localized, type Language } from "../../i18n";
import { jsonBody, relationshipApi } from "../relationship/api";
import { relationshipEvents } from "../relationship/events";

export const FACE_PATH = "/api/face-to-face";
export type FaceRow = { id: string; speakerId: string | null; text: string };
export type FaceCall = {
  id: string; version: number; mode: "same" | "two"; status: "ringing" | "active" | "declined" | "missed" | "canceled" | "ended";
  inviterId: string; hostId: string; startedAt: number | null; endedAt: number | null; endedBy: string | null;
  pausedUntil: number | null; ringUntil: number | null; deadline: number | null; peerEpoch: number; language: Language;
  names: Record<string, string>; members: string[]; speakingIds: string[]; rows: FaceRow[];
  working: boolean; aiError: "unavailable" | "quota" | null; pauseSuggested: boolean;
  summary: { needs: Record<string, string>; common: string; nextStep: string } | null;
  agreementId: string | null; deleted: boolean; undoUntil: number | null; summarizing: boolean; summaryFailed: boolean;
};
type Response = { call: FaceCall | null };
export const faceActive = (call: FaceCall | null) => call?.status === "ringing" || call?.status === "active";
export const faceRead = (id?: string) => relationshipApi<Response>(`${FACE_PATH}${id ? `/${encodeURIComponent(id)}` : ""}`);
export const facePost = (id: string, action: string, fields: { value?: string | number; speakerId?: string; turnId?: string } = {}) => relationshipApi<Response>(`${FACE_PATH}/${encodeURIComponent(id)}/action`, {
  ...jsonBody({ action, ...fields }), ...(action === "end" ? { signal: AbortSignal.timeout(4000) } : {}),
});

export const faceTitle = (language: Language) => localized(language, "当面说开", "Talk it through", "Hablemos cara a cara");

export function faceProblem(language: Language, error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  if (code === "pairing_required") return t("先邀请伴侣加入，再一起通话。", "Pair with your partner before starting a call.", "Vincúlate con tu pareja antes de llamar.");
  if (code === "one_pending_agreement") return t("你们还有一份约定等着确认。处理后再定这一步。", "An agreement is already waiting for approval. Resolve it before drafting this step.", "Ya hay un acuerdo pendiente. Resuélvanlo antes de preparar este paso.");
  if (code === "voice_daily_limit") return t("今天的通话额度用完了。", "Today's call limit has been reached.", "Se alcanzó el límite de llamadas de hoy.");
  if (code === "face_processing") return t("Ourever 正在处理上一句，请稍后重试。", "Ourever is processing the previous turn. Try again in a moment.", "Ourever está procesando el turno anterior. Reinténtalo en un momento.");
  if (code === "face_paused") return t("通话暂停中，继续后再发言。", "Resume the call before speaking.", "Reanuda la llamada antes de hablar.");
  return t("这一步暂时没成功，请重试。", "That didn't go through. Try again.", "No se pudo completar. Inténtalo de nuevo.");
}

export const faceEvent = (event: Event) => {
  try { return JSON.parse((event as MessageEvent).data) as { eventType: string; objectId: string }; }
  catch { return null; }
};

export function useFaceSession(language: Language) {
  const current = useRef<FaceCall | null>(null);
  const [call, setCall] = useState<FaceCall | null>(null);
  const [offlineAt, setOfflineAt] = useState<number | null>(null);
  const update = useCallback((next: FaceCall | null) => {
    if (!next || current.current?.id === next.id && current.current.version > next.version) return;
    current.current = next; setCall(next);
  }, []);
  const refresh = useCallback(async () => {
    const previous = current.current;
    const result = await faceRead(faceActive(previous) ? previous!.id : undefined);
    if (current.current === previous || result.call?.id === current.current?.id) update(result.call);
    setOfflineAt(null);
  }, [update]);

  useEffect(() => {
    const events = relationshipEvents();
    const failed = () => { if (faceActive(current.current)) setOfflineAt((time) => time ?? Date.now()); };
    const check = () => { void refresh().catch(failed); };
    events.addEventListener("ready", check);
    events.addEventListener("error", failed);
    events.addEventListener("relationship", (event) => {
      const detail = faceEvent(event);
      if (detail?.eventType === "face.updated" && (!faceActive(current.current) || detail.objectId === current.current?.id)) check();
    });
    window.addEventListener("online", check);
    window.addEventListener("offline", failed);
    check();
    return () => { events.close(); window.removeEventListener("online", check); window.removeEventListener("offline", failed); };
  }, [refresh]);

  useEffect(() => {
    const deadline = call?.status === "ringing" ? call.ringUntil : call?.status === "active" ? call.deadline : null;
    if (!deadline) return;
    const timer = window.setTimeout(() => { void refresh().catch(() => setOfflineAt((time) => time ?? Date.now())); }, Math.max(100, deadline - Date.now() + 100));
    return () => window.clearTimeout(timer);
  }, [call?.id, call?.status, call?.ringUntil, call?.deadline, refresh]);

  const start = useCallback(async (mode: FaceCall["mode"], requestId: string) => {
    const { call: started } = await relationshipApi<Response>(FACE_PATH, jsonBody({ mode, language, requestId }));
    update(started);
    return started;
  }, [language, update]);
  const act = useCallback(async (id: string, action: string, fields?: Parameters<typeof facePost>[2]) => {
    const result = await facePost(id, action, fields);
    update(result.call);
    setOfflineAt(null);
    return result.call;
  }, [update]);
  return useMemo(() => ({ call, offlineAt, start, act, refresh }), [call, offlineAt, start, act, refresh]);
}

export type FaceSession = ReturnType<typeof useFaceSession>;
