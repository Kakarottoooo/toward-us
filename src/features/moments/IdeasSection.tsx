import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Buildings, CalendarPlus, Camera, CaretRight, Check, ForkKnife, Gift, Heart, House, Mountains, PaintBrush, RocketLaunch, Shuffle } from "@phosphor-icons/react";
import { languageTag, localized, type Language } from "../../i18n";
import { jsonBody, relationshipApi } from "../relationship/api";
import { BottomSheet } from "../navigation/Sheet";
import { IDEA_CATEGORIES, IDEAS, ideaText, type Idea, type IdeaCategory } from "./ideas";
import type { Moment } from "./browse";
import type { IdeaMemories } from "./ideaMemories";

// Each kind of idea has its colour and its picture on the poster.
const LOOK: Record<IdeaCategory, { icon: (size: number) => ReactNode; tone: string }> = {
  outdoors: { icon: (size) => <Mountains size={size} weight="fill" />, tone: "outdoors" },
  home: { icon: (size) => <House size={size} weight="fill" />, tone: "home" },
  food: { icon: (size) => <ForkKnife size={size} weight="fill" />, tone: "food" },
  town: { icon: (size) => <Buildings size={size} weight="fill" />, tone: "town" },
  adventure: { icon: (size) => <RocketLaunch size={size} weight="fill" />, tone: "adventure" },
  create: { icon: (size) => <PaintBrush size={size} weight="fill" />, tone: "create" },
  romance: { icon: (size) => <Heart size={size} weight="fill" />, tone: "romance" },
  care: { icon: (size) => <Gift size={size} weight="fill" />, tone: "care" },
};

/** "100 small things to do together" (founder 11-06, design A, then readable cards): all hundred by kind, each card with its words
 * and turning into the couple's own photo once they have done it. "今天做什么" picks one they haven't done. A card opens the
 * idea: tell Ourever you did it (it keeps the memory and ticks the card) or that you want to (it helps plan it). */
export function IdeasSection({ language, matches, onOpenMemory, onDid, onPlan, onChanged }: { language: Language; matches: ReadonlyMap<number, IdeaMemories<Moment>>; onOpenMemory: (memory: Moment) => void; onDid: (text: string) => void; onPlan?: (text: string) => void; onChanged?: () => Promise<void> | void }) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  // "We did it" ticks the card directly (QA round 3: it used to work only through Ourever, so not with AI declined or down);
  // telling Ourever, with photos, stays a choice when AI is on. Undo takes the memory back.
  const [aiOn, setAiOn] = useState(false);
  useEffect(() => { void relationshipApi<{ user: { aiConsentAt?: string | null } | null }>("/api/auth/me").then((state) => setAiOn(Boolean(state.user?.aiConsentAt))).catch(() => {}); }, []);
  const [marking, setMarking] = useState(false), [markError, setMarkError] = useState("");
  const [justDid, setJustDid] = useState<{ idea: number; id: string } | null>(null);
  const today = () => new Date().toLocaleDateString("en-CA");
  const markDone = async (idea: Idea) => {
    setMarking(true); setMarkError("");
    try {
      const { record } = await relationshipApi<{ record: { id: string } }>(`/api/spaces/moments/ideas/${idea.number}`, jsonBody({ title: ideaText(idea, language), date: today(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || undefined, language }));
      setJustDid({ idea: idea.number, id: record.id });
      await onChanged?.();
    } catch (error) { setMarkError((error as Error).message || t("没有保存，请重试。", "That wasn't saved. Try again.", "No se guardó. Inténtalo de nuevo.")); }
    finally { setMarking(false); }
  };
  const undoMark = async () => {
    if (!justDid) return;
    setMarking(true); setMarkError("");
    // Either partner can take back the shared memory, and one already taken back is fine.
    try { await relationshipApi(`/api/spaces/moments/ideas/${justDid.idea}/undo`, jsonBody({ id: justDid.id, language })); setJustDid(null); await onChanged?.(); }
    catch { setMarkError(t("没有撤销，请重试。", "That wasn't undone. Try again.", "No se deshizo. Inténtalo de nuevo.")); }
    finally { setMarking(false); }
  };
  const [category, setCategory] = useState<IdeaCategory | "all">("all");
  const [open, setOpen] = useState<Idea | null>(null), [picked, setPicked] = useState(false);
  const done = useMemo(() => new Map([...matches].filter(([, match]) => match.completed.length).map(([number, match]) => [
    number, match.completed.find((memory) => memory.photos.length)?.photos[0] || null,
  ])), [matches]);
  const left = useMemo(() => IDEAS.filter((idea) => !done.has(idea.number) && (category === "all" || idea.category === category)), [done, category]);
  const label = (id: IdeaCategory) => ideaText(IDEA_CATEGORIES.find((item) => item.id === id)!, language);
  const did = (idea: Idea) => { const text = ideaText(idea, language); onDid(t(`Ourever，我们一起「${text}」了！帮我们存进回忆，写几句温馨的话。（100 件小事 #${idea.number}）`, `Ourever, we did "${text}" together! Keep it in our memories with a few warm words. (100 little things #${idea.number})`, `Ourever, ¡hicimos «${text}» juntos! Guárdalo en nuestros recuerdos con unas palabras bonitas. (100 cosas #${idea.number})`)); };
  const plan = (idea: Idea) => { const text = ideaText(idea, language); (onPlan || onDid)(t(`Ourever，我们想找个时间一起「${text}」，帮我们想想什么时候、怎么安排。（100 件小事 #${idea.number}）`, `Ourever, we'd like to "${text}" together sometime. Help us work out when and how. (100 little things #${idea.number})`, `Ourever, nos gustaría «${text}» juntos. Ayúdanos a ver cuándo y cómo. (100 cosas #${idea.number})`)); };
  const surprise = () => { if (!left.length) return; setPicked(true); setOpen(left[Math.floor(Math.random() * left.length)]); };
  const evidence = open ? matches.get(open.number) : undefined;
  const completed = evidence?.completed ?? [];
  const related = evidence?.related ?? [];
  const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(languageTag(language), { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

  const memories = (entries: Moment[], title: string) => entries.length > 0 && <section className="ideas-memories" aria-label={title}>
    <h4>{title}</h4>
    <ul>{entries.map((memory) => <li key={memory.key}>
      <button type="button" className="ideas-memory" onClick={() => { setOpen(null); onOpenMemory(memory); }}>
        <span className="ideas-memory-heading">
          <strong>{memory.title || day(memory.date)}</strong>
          {memory.title && <time dateTime={memory.date}>{day(memory.date)}</time>}
          <CaretRight size={18} aria-hidden="true" />
        </span>
        {memory.text && <span className="ideas-memory-text">{memory.text}</span>}
        {memory.photos.length > 0 && <span className="ideas-memory-photos">
          {memory.photos.slice(0, 3).map((id) => <img key={id} decoding="async" loading="lazy" src={`/api/photos/${encodeURIComponent(id)}?w=480`} alt="" draggable={false} />)}
          {memory.photos.length > 3 && <span aria-label={t(`另有 ${memory.photos.length - 3} 张照片`, `${memory.photos.length - 3} more photos`, `${memory.photos.length - 3} fotos más`)}>+{memory.photos.length - 3}</span>}
        </span>}
      </button>
    </li>)}</ul>
  </section>;

  return <section className="ideas-poster" data-testid="ideas">
    <header className="ideas-poster-head">
      <h2>{t("我们的 100 件小事", "Our 100 little things", "Nuestras 100 cosas")}</h2>
      <p>{done.size ? t(`已经一起做了 ${done.size} 件，还有 ${100 - done.size} 件等你们`, `${done.size} done together, ${100 - done.size} to go`, `${done.size} hechas juntos, faltan ${100 - done.size}`) : t("一起做完一件，这一张就会换成你们那天的照片。", "Do one together and its card becomes your photo from that day.", "Hagan una juntos y su tarjeta se vuelve su foto de ese día.")}</p>
      <div className="ideas-poster-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done.size} aria-label={t("完成进度", "Progress", "Progreso")}><span style={{ width: `${done.size}%` }} /></div>
    </header>

    <div className="ideas-poster-cats" role="group" aria-label={t("分类", "Categories", "Categorías")}>
      <button type="button" className={category === "all" ? "is-on" : ""} aria-pressed={category === "all"} onClick={() => setCategory("all")}>{t("全部", "All", "Todas")}</button>
      {IDEA_CATEGORIES.map((item) => <button key={item.id} type="button" className={`idea-tone-${LOOK[item.id].tone} ${category === item.id ? "is-on" : ""}`} aria-pressed={category === item.id} onClick={() => setCategory(item.id)}>{LOOK[item.id].icon(13)}{label(item.id)}</button>)}
    </div>

    <button type="button" className="ideas-surprise" onClick={surprise} disabled={!left.length} data-testid="ideas-surprise"><Shuffle size={18} weight="bold" />{t("今天做什么？抽一件", "Pick one for today", "Elige una para hoy")}</button>

    {/* Every idea readable at a glance (founder 11-06: the squares were too small to tell what they were): a card with its words,
        three to a row, by kind; once done it shows that day's photo under the words. */}
    {IDEA_CATEGORIES.filter((item) => category === "all" || item.id === category).map((item) => {
      const ideas = IDEAS.filter((idea) => idea.category === item.id), count = ideas.filter((idea) => done.has(idea.number)).length;
      return <section key={item.id} className={`ideas-group idea-tone-${LOOK[item.id].tone}`} aria-label={label(item.id)}>
        <h3>{LOOK[item.id].icon(16)}{label(item.id)}<small>{count}/{ideas.length}</small></h3>
        <ol className="ideas-cards">{ideas.map((idea) => {
          const finished = done.has(idea.number), cover = done.get(idea.number);
          return <li key={idea.number}>
            <button type="button" className={`ideas-card ${finished ? "is-done" : ""} ${cover ? "has-photo" : ""}`} onClick={() => { setMarkError(""); setPicked(false); setOpen(idea); }} data-testid={`idea-${idea.number}`}>
              {cover && <img decoding="async" loading="lazy" src={`/api/photos/${encodeURIComponent(cover)}?w=240`} alt="" draggable={false} />}
              <span className="ideas-card-top">{finished ? <Check size={14} weight="bold" /> : LOOK[idea.category].icon(14)}<b>{idea.number}</b></span>
              <span className="ideas-card-text">{ideaText(idea, language)}</span>
            </button>
          </li>;
        })}</ol>
      </section>;
    })}

    <BottomSheet open={Boolean(open)} onOpenChange={(next) => { if (!next) setOpen(null); }} title={open ? `#${open.number} · ${label(open.category)}` : ""}>
      {open && <div className={`ideas-sheet idea-tone-${LOOK[open.category].tone}`} data-testid="idea-sheet">
        <span className="ideas-sheet-icon">{LOOK[open.category].icon(30)}</span>
        <h3>{ideaText(open, language)}</h3>
        {memories(completed, t("一起做过的回忆", "Memories of doing this together", "Recuerdos de cuando lo hicieron juntos"))}
        {memories(related, t("相关地点的回忆", "Memories from related places", "Recuerdos de lugares relacionados"))}
        {completed.length ? <>
          {!completed.some((memory) => memory.photos.length) && aiOn && <div className="ideas-sheet-actions"><button type="button" className="ideas-quiet" onClick={() => { setOpen(null); did(open); }} data-testid="idea-tell"><Camera size={18} />{t("告诉 Ourever，加几张照片", "Tell Ourever and add photos", "Contárselo a Ourever y añadir fotos")}</button></div>}
          {justDid?.idea === open.number && <button type="button" className="ideas-undo" disabled={marking} onClick={() => void undoMark()} data-testid="idea-undo">{t("撤销", "Undo", "Deshacer")}</button>}
        </> : <>
          {related.length > 0 && <p>{t("这些回忆记录了地点。做过这项活动的话，可以手动标记。", "These memories show the place. If you did this activity, mark it below.", "Estos recuerdos muestran el lugar. Si hicieron la actividad, márquenla abajo.")}</p>}
          <div className="ideas-sheet-actions">
            {aiOn && <button type="button" className="ideas-primary" onClick={() => { setOpen(null); plan(open); }} data-testid="idea-plan"><CalendarPlus size={18} weight="bold" />{t("就做这件，帮我们安排", "Let's do it: help us plan", "Hagámoslo: ayúdanos a planearlo")}</button>}
            <button type="button" className={aiOn ? "ideas-quiet" : "ideas-primary"} disabled={marking} onClick={() => void markDone(open)} data-testid="idea-did"><Check size={18} weight="bold" />{marking ? t("正在保存…", "Saving…", "Guardando…") : t("我们做过了", "We did it", "Ya lo hicimos")}</button>
            {picked && <button type="button" className="ideas-quiet" onClick={surprise} data-testid="idea-again"><Shuffle size={18} />{t("换一件", "Another one", "Otra")}</button>}
          </div>
        </>}
        {markError && <p className="space-error" role="alert">{markError}</p>}
      </div>}
    </BottomSheet>
  </section>;
}
