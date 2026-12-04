import { localized, type Language } from "../../i18n";
import { BottomSheet } from "../navigation/Sheet";

export const crisisHelpTitle = (language: Language) => localized(language, "危机援助", "Crisis support", "Apoyo en crisis");

export function CrisisHelp({ language, open, onOpenChange }: { language: Language; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  return <BottomSheet title={crisisHelpTitle(language)} open={open} onOpenChange={onOpenChange} snap={0.5}>
    <div className="crisis-help">
      <p>{t("如果你或他人正有危险，请立即拨打当地紧急电话。", "If you or someone else is in immediate danger, call your local emergency number now.", "Si tú u otra persona están en peligro inmediato, llama ya al número local de emergencias.")}</p>
      <p>{t("在中国大陆，紧急情况请拨打 110 或 120。在美国，可以拨打或发短信至 988。在西班牙，可以拨打 024。其他地方请拨打当地紧急电话。", "In the U.S., call or text 988. In Spain, call 024. In mainland China, call 110 or 120. Elsewhere, call your local emergency number.", "En España, llama al 024. En Estados Unidos, llama o envía un mensaje al 988. En otros lugares, llama al número local de emergencias.")}</p>
      <a className="crisis-call" href="tel:988">{t("拨打 988（美国）", "Call 988 (U.S.)", "Llamar al 988 (EE. UU.)")}</a>
    </div>
  </BottomSheet>;
}
