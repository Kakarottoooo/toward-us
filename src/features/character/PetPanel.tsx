import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { DotsThree, HandHeart, PawPrint, Sparkle, X } from "@phosphor-icons/react";
import { initialOf, localized, type Language } from "../../i18n";
import { MobileScroll, useKeyboard } from "../../mobile";
import { jsonBody, relationshipApi } from "../relationship/api";
import { defaultMascot, type Character } from "./character";
import { OutfitLayer, type OutfitId } from "./Outfit";
import { Wardrobe } from "./Wardrobe";

export type PetView = { outfit?: OutfitId | null; points: number; level: number; floor: number; next: number; mood: "happy" | "calm" | "sleepy"; pettedByMe: boolean; pettedByPartner: boolean; gains: Array<{ type: string; points: number; day: string }> };
type Spot = { side: "left" | "right"; y: number };
const clampFraction = (value: number) => Math.min(1, Math.max(0, value));

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const petImage = (character: Character | null) => character?.image && character.visible ? (!reducedMotion() && character.image.motion) || character.image.still : null;
export const petHiddenKey = (userId: string) => `pinky-pet-hidden:${userId}`;

/** 一起养的小家伙 (founder 11-06, after Douyin's 合养精灵): the couple's character floats small at the side of the chat instead of
 * across the top, where it blocked the view. It can be dragged up or down and to either edge (remembered), sways when happy,
 * dozes when it misses them, wears a dot until you have petted it today, and steps aside while the keyboard is up.
 * A tap opens its room. */
export function FloatingPet({ userId, language, pet, character, onOpen }: { userId: string; language: Language; pet: PetView; character: Character | null; onOpen: () => void }) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  const keyboard = useKeyboard();
  const spotKey = `pinky-pet-spot:${userId}`;
  const [spot, setSpot] = useState<Spot>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(spotKey) || "null");
      if ((saved?.side === "left" || saved?.side === "right") && Number.isFinite(saved.y)) return { side: saved.side, y: clampFraction(saved.y) };
    } catch { /* first time */ }
    return { side: "right", y: 1 };
  });
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const press = useRef<{ id: number; x: number; y: number; grabX: number; grabY: number } | null>(null);
  const moved = useRef(false);
  const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    const button = event.currentTarget.getBoundingClientRect();
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, grabX: event.clientX - button.left, grabY: event.clientY - button.top };
    moved.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const position = (event: ReactPointerEvent<HTMLButtonElement>): (Spot & { x: number }) | null => {
    const start = press.current;
    const area = event.currentTarget.offsetParent?.getBoundingClientRect();
    if (!start || !area?.height || !area.width) return null;
    return {
      x: clampFraction((event.clientX - area.left - start.grabX) / area.width),
      y: clampFraction((event.clientY - area.top - start.grabY) / area.height),
      side: event.clientX < area.left + area.width / 2 ? "left" : "right",
    };
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const start = press.current;
    if (start?.id !== event.pointerId || !moved.current && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 8) return;
    moved.current = true;
    setDrag(position(event));
  };
  const finish = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (press.current?.id !== event.pointerId) return;
    const point = event.type === "pointerup" && moved.current && position(event);
    if (point) {
      const next: Spot = { side: point.side, y: point.y };
      setSpot(next);
      try { localStorage.setItem(spotKey, JSON.stringify(next)); } catch { /* private mode */ }
    }
    press.current = null; setDrag(null);
  };
  const image = broken && character?.visible ? character.image?.still || null : petImage(character);
  const style = {
    top: `clamp(6px, ${(drag?.y ?? spot.y) * 100}%, calc(100% - var(--pet-figure-height) - 24px))`,
    ...(drag && { left: `clamp(var(--pet-edge), ${drag.x * 100}%, calc(100% - var(--pet-width) - var(--pet-edge)))`, right: "auto" }),
  };
  return <button type="button" className={`floating-pet is-${spot.side} is-${pet.mood}${drag ? " is-dragging" : ""}${keyboard.visible ? " is-away" : ""}`} style={style}
    onPointerDown={down} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onClick={(event) => { if (!moved.current || event.detail === 0) onOpen(); moved.current = false; }}
    aria-label={t(`我们的小家伙 Lv.${pet.level}，打开它的小窝`, `Our little one, Lv.${pet.level}. Open its room`, `Nuestro pequeño, Nv.${pet.level}. Abrir su cuarto`)} data-testid="floating-pet">
    <span className="floating-pet-figure" data-testid={image ? "couple-mascot" : undefined}>{image ? <span className="pet-dress"><img src={image} alt="" draggable={false} onError={() => setBroken(true)} /><OutfitLayer id={pet.outfit} /></span> : character?.image ? <PawPrint size={30} weight="fill" /> : <img src={defaultMascot} alt="" draggable={false} />}</span>
    <small>Lv.{pet.level}</small>
  </button>;
}

/** Its room, a whole page like Douyin's 精灵空间: the two of you and your closeness on top, the little one on its rug in the
 * middle with a bubble to pet it, its level right under it, and how it grows below. Rules and options sit in the ··· menu. */
export function PetRoom({ language, pet, character, members, userId, hidden, onHiddenChange, onPetted, onMakeCharacter, onMembership, onClose }: { language: Language; pet: PetView; character: Character | null; members: Array<{ id: string; name: string }>; userId: string; hidden: boolean; onHiddenChange: (hidden: boolean) => void; onPetted: (pet: PetView) => void; onMakeCharacter: () => void; onMembership: () => void; onClose: () => void }) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [menu, setMenu] = useState(false), [hop, setHop] = useState(0);
  const howRef = useRef<HTMLElement>(null);
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); }; window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key); }, [onClose]);
  const pat = async () => {
    setHop((count) => count + 1);
    if (busy || pet.pettedByMe) return;
    setBusy(true); setError("");
    try { onPetted((await relationshipApi<{ pet: PetView }>("/api/together/pet", jsonBody({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", language }))).pet); }
    catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  };
  const me = members.find((member) => member.id === userId), partner = members.find((member) => member.id !== userId);
  const partnerName = partner?.name || t("TA", "your partner", "tu pareja");
  const initial = (name?: string) => initialOf(name);
  // Save time, not kill time (founder 11-07): it never asks to be visited or says it misses them.
  const mood = pet.mood === "happy" ? t("它今天很开心", "It's happy today", "Hoy está feliz") : t("它在窝里待着", "It's relaxing in its room", "Está descansando en su cuarto");
  const span = Math.max(1, pet.next - pet.floor), progress = Math.min(100, Math.round(((pet.points - pet.floor) / span) * 100));
  const label: Record<string, string> = { daily: t("一起答了今日一问", "Both answered the daily question", "Respondieron la pregunta del día"), game: t("一起玩了一局", "Played a round", "Jugaron una ronda"), nudge: t("想你了", "Thinking of you", "Pienso en ti"), letter: t("拆开了一封信", "Opened a letter", "Abrieron una carta"), moment: t("存了一个回忆", "Kept a memory", "Guardaron un recuerdo"), agreement: t("说好了一件事", "Made an agreement", "Hicieron un acuerdo"), pet: t("摸摸它", "Petted it", "Lo acariciaron"), both: t("今天两个人都摸了它", "Both petted it today", "Ambos lo acariciaron hoy") };
  const image = petImage(character);
  const item = (text: string, action: () => void) => <button type="button" role="menuitem" onClick={() => { setMenu(false); action(); }}>{text}</button>;
  return <div className={`pet-room is-${pet.mood}`} role="dialog" aria-modal="true" aria-label={t("我们的小家伙", "Our little one", "Nuestro pequeño")} data-testid="pet-room">
    <header className="pet-room-top">
      <div className="pet-room-pair"><i>{initial(me?.name)}</i><i>{initial(partner?.name)}</i><span><b>{pet.points}</b><small>{t("亲密值", "Closeness", "Cercanía")}</small></span></div>
      <button type="button" className="pet-room-icon" onClick={() => setMenu((open) => !open)} aria-label={t("更多", "More", "Más")} aria-expanded={menu} data-testid="pet-room-menu"><DotsThree size={24} weight="bold" /></button>
      <button type="button" className="pet-room-icon" onClick={onClose} aria-label={t("关闭", "Close", "Cerrar")} data-testid="pet-room-close" autoFocus><X size={22} /></button>
      {menu && <div className="pet-room-menu" role="menu">
        {item(t("怎么让它长大", "How it grows", "Cómo crece"), () => howRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }))}
        {item(hidden ? t("在聊天里显示它", "Show it in the chat", "Mostrarlo en el chat") : t("在聊天里收起它", "Hide it from the chat", "Ocultarlo del chat"), () => onHiddenChange(!hidden))}
        {item(image ? t("给它换个样子", "Give it a new look", "Darle otro aspecto") : t("给它做一个样子", "Give it a look", "Dale un aspecto"), onMakeCharacter)}
      </div>}
    </header>
    <div className="pet-room-stream"><MobileScroll className="pet-room-scroll"><div className="pet-room-body">
      <section className="pet-stage">
        <button type="button" className={`pet-bubble${pet.pettedByMe ? " is-done" : ""}`} disabled={busy} onClick={() => void pat()} data-testid="pet-pat"><span className="pet-bubble-ball"><HandHeart size={26} weight="fill" /><b>{pet.pettedByMe ? "✓" : `+${pet.pettedByPartner ? 4 : 1}`}</b></span><small>{pet.pettedByMe ? t("今天摸过了", "Petted today", "Ya lo acariciaste") : t("摸摸它", "Pet it", "Acarícialo")}</small></button>
        <button type="button" key={hop} className={`pet-figure${hop ? " is-hop" : ""}`} onClick={() => void pat()} aria-label={t("摸摸它", "Pet it", "Acarícialo")}>{image ? <span className="pet-dress"><img src={image} alt="" draggable={false} /><OutfitLayer id={pet.outfit} /></span> : character?.image ? <PawPrint size={88} weight="fill" /> : <img src={defaultMascot} alt="" draggable={false} />}</button>
        <span className="pet-rug" aria-hidden="true" />
      </section>
      <strong className="pet-name">{t("我们的小家伙", "Our little one", "Nuestro pequeño")}</strong>
      <div className="pet-level-bar" role="progressbar" aria-valuemin={pet.floor} aria-valuemax={pet.next} aria-valuenow={pet.points}><span className="pet-level-badge">Lv.{pet.level}</span><span className="pet-level-fill" style={{ width: `${progress}%` }} /><small>{pet.points} / {pet.next}</small></div>
      <p className="pet-mood">{mood}</p>
      <small className="pet-partner">{pet.pettedByPartner ? t(`${partnerName}今天也摸过它了`, `${partnerName} petted it today too`, `${partnerName} también lo acarició hoy`) : t("两个人同一天都摸，会多 +3", "Both of you on the same day: +3 more", "Si los dos lo acarician el mismo día: +3 más")}</small>
      {!image && <button type="button" className="pet-make" onClick={onMakeCharacter}>{t("给它做一个样子", "Give it a look", "Dale un aspecto")}</button>}
      {error && <p className="space-error" role="alert">{error}</p>}
      {image && <Wardrobe language={language} userId={userId} onWear={(outfit) => onPetted({ ...pet, outfit })} onMembership={onMembership} />}
      <section className="pet-how" ref={howRef}><h3><Sparkle size={15} weight="fill" />{t("怎么让它长大", "How it grows", "Cómo crece")}</h3>
        <ul>{(["daily", "game", "letter", "agreement", "moment", "nudge"] as const).map((type) => <li key={type}><span>{label[type]}</span><b>+{{ daily: 10, game: 5, letter: 20, agreement: 10, moment: 3, nudge: 2 }[type]}</b></li>)}</ul></section>
      {!!pet.gains.length && <section className="pet-how"><h3>{t("最近", "Recently", "Recientemente")}</h3><ul>{pet.gains.map((gain, index) => <li key={index}><span>{label[gain.type] || gain.type}</span><b>+{gain.points}</b></li>)}</ul></section>}
    </div></MobileScroll></div>
  </div>;
}
