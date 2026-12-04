import { useEffect, useState } from "react";
import { languageTag, localized, type Language } from "../../i18n";


type Notice = { remaining: number; resetAt: number };

export function AllowanceNotice({ userId, language, visible }: { userId: string; language: Language; visible: boolean }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let inFlight = false;
    const check = () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      void fetch("/api/membership/allowance/notice", { method: "POST", credentials: "same-origin" }).then(async (response) => {
        if (!response.ok) return;
        const { notice }: { notice: Notice | null } = await response.json();
        if (active && notice) setNotice(notice);
      }).catch(() => {}).finally(() => { inFlight = false; });
    };
    const initial = window.setTimeout(check, 0);
    window.addEventListener("toward-us:assistant-changed", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      window.clearTimeout(initial);
      window.removeEventListener("toward-us:assistant-changed", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [userId, visible]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), Math.max(0, notice.resetAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice]);
  if (!notice || !visible) return null;
  const { remaining } = notice;
  const reset = new Intl.DateTimeFormat(languageTag(language), { weekday: "short", hour: "numeric", minute: "2-digit" }).format(notice.resetAt);
  return <p className="allowance-notice" role="status" data-testid="allowance-notice">{localized(language,
    `今天还可使用 ${remaining} 次 AI 互动，${reset}重置。`,
    `${remaining} AI ${remaining === 1 ? "interaction" : "interactions"} left today. Resets ${reset}.`,
    `Te ${remaining === 1 ? "queda 1 interacción" : `quedan ${remaining} interacciones`} con la IA hoy. Se renueva el ${reset}.`)}</p>;
}
