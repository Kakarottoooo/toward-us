import { useEffect, useState } from "react";
import { Sticker } from "@phosphor-icons/react";
import { jsonBody, relationshipApi } from "../relationship/api";
import { localized, type Language } from "../../i18n";

// People who finished the former tour while alone can still claim their character introduction.
const owedKey = (id: string) => `toward-us:character-owed:${id}`;
export const characterOwed = (id: string) => { try { return localStorage.getItem(owedKey(id)) === "1"; } catch { return false; } };

export function CharacterOffer({ userId, language, onDone, onCharacter }: {
  userId: string; language: Language; onDone: () => void; onCharacter: () => void;
}) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  const done = () => { try { localStorage.removeItem(owedKey(userId)); } catch { /* optional storage */ } onDone(); };
  const title = t("做你们的角色", "Make your own character", "Creen su propio personaje");
  return <div className="onboarding-layer" role="dialog" aria-modal="true" aria-label={title} data-testid="onboarding">
    <div className="onboarding-card plum-step"><Sticker size={30} aria-hidden="true" /><h2>{title}</h2>
      <p>{t("拍一张你们宠物的照片，或上传截图、喜欢的形象，Ourever 会把它做成会动的小角色，浮在对话顶部陪着你们俩。以后也可以在设置里做或隐藏。", "Take a photo of your pet, or upload a screenshot or a figure you love: Ourever turns it into a little moving character that floats at the top of your conversation for both of you. You can also make or hide it later in Settings.", "Hazle una foto a su mascota, o sube una captura o una figura que les guste: Ourever la convierte en un personaje que se mueve y flota arriba de su conversación para los dos. También pueden crearlo u ocultarlo luego en Ajustes.")}</p>
      <div className="onboarding-actions">
        <button className="onboarding-next" onClick={() => { done(); onCharacter(); }} data-testid="onboarding-action">{t("现在就做", "Make it now", "Crearlo ahora")}</button>
        <button className="onboarding-secondary" onClick={done}>{t("以后再说", "Not now", "Ahora no")}</button>
      </div>
    </div>
  </div>;
}

export function UsPrivacyIntro({ language, relationshipId }: { language: Language; relationshipId: string }) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  const [show, setShow] = useState(false), [saving, setSaving] = useState(false), [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => { void relationshipApi<{ show: boolean }>("/api/privacy/us-intro", { signal: controller.signal }).then(({ show }) => {
      if (!controller.signal.aborted) setShow(show);
    }).catch(() => {}); };
    load();
    window.addEventListener("online", load);
    return () => { controller.abort(); window.removeEventListener("online", load); };
  }, [relationshipId]);
  const dismiss = async () => {
    setSaving(true); setFailed(false);
    try {
      await relationshipApi("/api/privacy/us-intro", { ...jsonBody({ relationshipId }), method: "PUT" });
      setShow(false);
    } catch { setFailed(true); }
    finally { setSaving(false); }
  };
  return show && <section className="conversation-card us-privacy-intro" data-testid="us-privacy-intro">
    <p>{t("「只有我」只供你和 Ourever 使用。「我们俩」里的话双方都能看到。私人内容只有你确认后才会分享。", "Just me is for you and Ourever. You both see what’s in Us. Private content is shared only after you confirm.", "Solo yo es para ti y Ourever. Los dos ven lo que hay en Nosotros. El contenido privado solo se comparte cuando tú lo confirmas.")}</p>
    {failed && <p role="alert">{t("暂时没能保存，请重试。", "Couldn’t save this. Try again.", "No se pudo guardar. Inténtalo de nuevo.")}</p>}
    <div className="card-actions"><button type="button" className="card-primary" disabled={saving} onClick={() => void dismiss()}>{t("知道了", "Got it", "Entendido")}</button></div>
  </section>;
}
