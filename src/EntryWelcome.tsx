import { AppleLogo, Check, EnvelopeSimple, Globe, X } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { languageNames, languages, languageTag, localized, type Language } from "./i18n";
import { useKeyboard } from "./mobile";
import { LegalLinks } from "./features/privacy/AiConsent";
import type { SignInProvider } from "./features/privacy/providerSignIn";

export function HomeScreen({ language, onLanguage, languageOffer, onDismissLanguageOffer, onProvider, onEmail, onSignIn, initialProvidersReady, checkProviders, googleMark }: {
  language: Language; onLanguage: (language: Language) => void; languageOffer: Language | null; onDismissLanguageOffer: () => void;
  onProvider: (provider: SignInProvider) => void; onEmail: () => void; onSignIn: () => void;
  initialProvidersReady: boolean; checkProviders: () => Promise<boolean>; googleMark: ReactNode;
}) {
  // Like Mengmoon: the welcome screen is the sign-in screen. Apple and Google show once the server confirms they work;
  // that answer is normally already in before this screen opens.
  const [providersReady, setProvidersReady] = useState(initialProvidersReady);
  useEffect(() => {
    let open = true;
    if (!initialProvidersReady) void checkProviders().then((ready) => { if (open) setProvidersReady(ready); });
    return () => { open = false; };
  }, [checkProviders, initialProvidersReady]);
  return <div className="home-screen" data-testid="home-screen">
    <div className="mobile-home-composition plum-welcome">
      {/* Wordmark, support line, the "how it works" strip and the soft glows show only on a computer screen (ourever-plum.css). */}
      <p className="welcome-wordmark" aria-hidden="true"><img src="/assets/brand/ourever-mascot.webp" width={36} height={36} alt="" draggable={false} />Ourever</p>
      <div className="welcome-language">
        <LanguageSwitch language={language} onLanguage={onLanguage} />
        {languageOffer && <div className="welcome-language-offer" lang={languageTag(languageOffer)}>
          <button type="button" className="language-offer-action" onClick={() => onLanguage(languageOffer)}>{localized(languageOffer, "切换到中文？", "Switch to English?", "¿Cambiar a español?")}</button>
          <button type="button" className="language-offer-dismiss" aria-label={localized(languageOffer, "关闭语言建议", "Dismiss language suggestion", "Cerrar sugerencia de idioma")} onClick={onDismissLanguageOffer}><X size={15} aria-hidden="true" /></button>
        </div>}
      </div>
      <img className="welcome-squirrel" src="/assets/brand/ourever-mascot.webp" width={384} height={384} alt="" draggable={false} />
      <h1>{language === "en" ? <>Not sure how to<br />reply to them?<br />Ask Ourever first.</>
        : language === "es" ? <>¿No sabes qué responderle?<br className="wide-break" /> Pregúntale a Ourever.</>
        : <>不知道怎么回 TA，<br className="wide-break" />先问问 Ourever。</>}</h1>
      <p className="welcome-support">{localized(language, "把 TA 的话或聊天截图发给 Ourever，它帮你看懂 TA 的意思，写一句你可以直接发的回复。一个人就能用；想两个人一起用时，再邀请 TA。", "Send Ourever what they said, or a screenshot of the chat. It helps you read what they mean and writes a reply you can send as is. It works on your own; invite your partner when you want to use it together.", "Envía a Ourever lo que te dijo, o una captura del chat. Te ayuda a entender lo que quiere decir y escribe una respuesta que puedes enviar tal cual. Funciona a solas; invita a tu pareja cuando quieran usarlo juntos.")}</p>
      <div className="welcome-entry-actions">
        {providersReady && <>
          <button type="button" className="entry-method entry-apple" data-testid="welcome-apple" onClick={() => onProvider("apple")}><AppleLogo weight="fill" />{localized(language, "使用 Apple 继续", "Continue with Apple", "Continuar con Apple")}</button>
          <button type="button" className="entry-method entry-google" data-testid="welcome-google" onClick={() => onProvider("google")}>{googleMark}{localized(language, "使用 Google 继续", "Continue with Google", "Continuar con Google")}</button>
        </>}
        <button type="button" className="entry-method entry-email" data-testid="start-button" onClick={onEmail}><EnvelopeSimple weight="bold" />{localized(language, "使用邮箱继续", "Continue with email", "Continuar con correo")}</button>
        <p className="entry-consent">{localized(language, "继续即表示你已满 18 岁，并同意", "By continuing, you confirm you are 18 or older and agree to the", "Al continuar, confirmas que tienes 18 años o más y aceptas la")} <LegalLinks language={language} />{localized(language, "。", ".", ".")}</p>
        <button type="button" className="welcome-sign-in" onClick={onSignIn}>{localized(language, "已有邮箱账号？登录", "Have an email account? Sign in", "¿Ya tienes cuenta con correo? Inicia sesión")}</button>
      </div>
      <p className="welcome-points" aria-hidden="true"><span>{localized(language, "看懂 TA 的话", "Read what they mean", "Entender lo que quiere decir")}</span><i /><span>{localized(language, "写一句能发的回复", "Get a reply you can send", "Una respuesta lista para enviar")}</span><i /><span>{localized(language, "两个人说好就算数", "It counts once you both agree", "Cuenta cuando los dos aceptan")}</span></p>
    </div>
  </div>;
}

export function LanguageSwitch({ language, onLanguage }: { language: Language; onLanguage: (language: Language) => void }) {
  const keyboard = useKeyboard();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const label = localized(language, "语言 · Language", "Language", "Idioma · Language");

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const openMenu = () => { keyboard.hide(); setOpen(true); };
  const closeMenu = () => { setOpen(false); trigger.current?.focus(); };
  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(); return; }
    const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
    const active = options.indexOf(document.activeElement as HTMLButtonElement);
    const directions: Record<string, number> = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: options.length - 1 };
    if (!Object.hasOwn(directions, event.key)) return;
    event.preventDefault();
    options[(directions[event.key] + options.length) % options.length]?.focus();
  };

  return <div ref={root} className="entry-language" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button type="button" ref={trigger} className="entry-language-button" aria-label={`${label}: ${languageNames[language]}`}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); openMenu(); }
      }}
      onClick={() => open ? closeMenu() : openMenu()}>
      <Globe size={19} aria-hidden="true" />{languageNames[language]}
    </button>
    {open && <div id={menuId} className="entry-language-menu" role="menu" aria-label={label} onKeyDown={moveFocus}>
      {languages.map((item) => <button type="button" key={item} role="menuitemradio" tabIndex={-1} lang={languageTag(item)}
        aria-checked={item === language} onClick={() => { onLanguage(item); closeMenu(); }}>
        {languageNames[item]}{item === language && <Check size={17} weight="bold" aria-hidden="true" />}
      </button>)}
    </div>}
  </div>;
}
