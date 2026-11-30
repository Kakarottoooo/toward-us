import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, GlobeHemisphereWest, LockKey, PencilSimple, Plus, Trash, UsersThree } from "@phosphor-icons/react";
import { KeyboardInput, KeyboardTextarea, useKeyboard } from "../../mobile";
import { BottomSheet } from "../navigation/Sheet";
import { PhotoViewer } from "./PhotoViewer";
import { counted, languageTag, localized, type Language } from "../../i18n";
import { jsonBody, onFresh, peekApi, relationshipApi } from "../relationship/api";
import { anniversariesOf, firstsOf, holidaysOf, placesOf, tripsOf, yearsOf, type Milestone, type Moment, type Place, type Story } from "./browse";
import { IdeasSection } from "./IdeasSection";
import { matchIdeaMemories } from "./ideaMemories";
import { WatchedShelf, type WatchedItem } from "./WatchedShelf";
import { PhotoAlbumCard } from "./PhotoAlbumCard";
import { photoPlugin } from "./photoAlbum";
import { StoryViewer, type Slide } from "./StoryViewer";
import "./moments.css";
import { relationshipEvents } from "../relationship/events";

// The map library is only loaded when someone opens the map.
const MemoriesMap = lazy(() => import("./MemoriesMap").then((module) => ({ default: module.MemoriesMap })));

type Item = { id: string; version: number; momentGroup?: string; title: string; text: string; date: string | null; done?: boolean; photoId?: string | null; idea?: number; photoEvent?: string; createdAt: string; ownerUserId: string };
type Album = { id: string; relationshipId?: string | null; system?: string; visibility: string; items: Item[] };
type Checkin = { id: string; text: string; mood?: string | null; createdAt: string; ownerUserId: string; visibility: string };
type Scale = "years" | "months" | "all";
type Focus = { title: string; detail?: string; moments: Moment[] };

/** Moments: the couple's memory album and each member's own, photos first (founder 11-05, like Google Photos): stories Ourever
 * found as bubbles that play full screen, the map and search as icons, a photo wall by month, and years / months / every
 * photo at the bottom. Things are added by telling Ourever. */
export function MomentsPage({ language, userId, paired, relationshipId, milestones = [], onAsk, aiOff = false }: { language: Language; userId: string; paired: boolean; relationshipId?: string; milestones?: Milestone[]; aiOff?: boolean; onAsk: (text: string, channel: "me" | "us") => void }) {
  const t = (zh: string, en: string, es: string) => localized(language, zh, en, es);
  const [kept] = useState(() => { const spaces = peekApi<{ spaces: Album[] }>("/api/spaces"), checkins = peekApi<{ checkins: Checkin[] }>("/api/checkins"); return spaces && checkins ? shapeMoments(spaces.spaces, checkins.checkins, userId) : null; });
  const [moments, setMoments] = useState<Moment[] | null>(() => kept?.moments ?? null);
  // Photos first, like Google Photos (founder 11-05): a wall by month; the switch at the bottom zooms out to years or in to every photo.
  const [scale, setScale] = useState<Scale>("months");
  const [mapOpen, setMapOpen] = useState(false);
  // 100 件小事 opens straight from the Us menu or Ourever's suggestion (/?view=moments&ideas=1).
  const [ideasOpen, setIdeasOpen] = useState(() => new URLSearchParams(location.search).get("ideas") === "1");
  // 一起看过的 opens straight from Ourever's card (/?view=moments&watched=1).
  const [watchedOpen, setWatchedOpen] = useState(() => new URLSearchParams(location.search).get("watched") === "1");
  const [watched, setWatched] = useState<WatchedItem[]>(() => kept?.watched ?? []);
  const [playing, setPlaying] = useState<{ title: string; slides: Slide[] } | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [openYear, setOpenYear] = useState("");
  const keyboard = useKeyboard();
  const [editing, setEditing] = useState<{ moment: Moment; title: string; date: string; text: string } | null>(null);
  const [viewer, setViewer] = useState<{ title: string; photos: string[]; start: number } | null>(null);
  const undoKey = `ourever:moment-undo:${userId}`;
  const [undo, setUndo] = useState<{ id: string; version: number; expires: number } | null>(() => {
    try {
      const last = JSON.parse(localStorage.getItem(undoKey) || "null");
      return typeof last?.id === "string" && Number.isInteger(last.version) && last.expires > Date.now() ? last : null;
    } catch { return null; }
  });
  useEffect(() => {
    try { if (undo) localStorage.setItem(undoKey, JSON.stringify(undo)); else localStorage.removeItem(undoKey); } catch { /* Undo remains available in this session. */ }
  }, [undoKey, undo]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(() => !kept);
  const requestId = useRef(0);
  useEffect(() => {
    if (!undo || busy) return;
    const timer = window.setTimeout(() => setUndo(null), Math.max(0, undo.expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [undo, busy]);
  const load = useCallback(async () => {
    const sequence = ++requestId.current;
    // A reload keeps what is on screen; only a page with nothing yet shows "正在加载回忆…" (its first state).
    try {
      const [{ spaces }, { checkins }] = await Promise.all([relationshipApi<{ spaces: Album[] }>("/api/spaces"), relationshipApi<{ checkins: Checkin[] }>("/api/checkins")]);
      if (sequence !== requestId.current) return;
      const shaped = shapeMoments(spaces, checkins, userId);
      setWatched(shaped.watched); setMoments(shaped.moments); setError(false);
    } catch { if (sequence === requestId.current) setError(true); }
    finally { if (sequence === requestId.current) setLoading(false); }
  }, [userId]);
  useEffect(() => { void load(); return () => { requestId.current += 1; }; }, [load]);
  useEffect(() => onFresh((path) => path === "/api/spaces" || path === "/api/checkins", () => void load()), [load]);
  useEffect(() => {
    const events = relationshipEvents();
    events.addEventListener("relationship", (event) => { try { if (/^space/.test(JSON.parse((event as MessageEvent).data).eventType)) void load(); } catch { /* Ignore malformed events. */ } });
    return () => events.close();
  }, [load]);
  const change = async (action: "edit" | "archive" | "restore", id: string, version: number | undefined) => {
    if (busy) return;
    setBusy(true); setActionError("");
    try {
      const fields = action === "edit" && editing ? { title: editing.title, date: editing.date, text: editing.text } : {};
      const { record } = await relationshipApi<{ record: Item }>(`/api/space-items/${encodeURIComponent(id)}/moment/${action}`, jsonBody({ ...fields, version }));
      if (action === "archive") setUndo({ id, version: record.version, expires: Date.now() + 15000 });
      if (action === "restore") setUndo(null);
      keyboard.hide(); setEditing(null); setFocus(null);
      await load();
    } catch (caught) {
      setActionError((caught as { status?: number }).status === 409
        ? t("这段回忆已更改，请重新打开。", "This memory changed. Reopen it to continue.", "Este recuerdo cambió. Vuelve a abrirlo.")
        : t("更改未保存，请重试。", "Your change could not be saved. Try again.", "No se pudo guardar el cambio. Inténtalo de nuevo."));
      await load();
    } finally { setBusy(false); }
  };

  const all = moments || [];
  const real = useMemo(() => all.filter((moment) => moment.title || moment.photos.length), [all]);
  const stories = useMemo(() => ({ trips: tripsOf(real, language), holidays: holidaysOf(real, language), days: anniversariesOf(real, milestones, language), firsts: firstsOf(real, language) }), [real, milestones, language]);
  const years = useMemo(() => yearsOf(real), [real]);
  const places = useMemo(() => placesOf(real), [real]);
  const today = new Date().toLocaleDateString("en-CA");
  const onThisDay = all.filter((moment) => moment.date.slice(5) === today.slice(5) && moment.date < today);
  const day = (date: string, withYear = false) => new Date(`${date}T12:00:00Z`).toLocaleDateString(languageTag(language), { month: "long", day: "numeric", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
  const mood = (value?: string | null) => value === "low" ? t("有点低落", "Feeling low", "Con poco ánimo") : value === "mixed" ? t("说不清", "Mixed", "Mezclado") : value === "okay" ? t("还好", "Okay", "Bien") : value === "good" ? t("很好", "Good", "Muy bien") : "";
  const photo = (id: string | null, alt: string, className = "", width = 240) => id ? <img className={className} decoding="async" src={`/api/photos/${encodeURIComponent(id)}?w=${width}`} alt={alt} loading="lazy" draggable={false} /> : <span className={`${className} moments-nophoto`} aria-hidden="true" />;
  const memoryTitle = (moment: Moment) => moment.title || day(moment.date, true);
  const photoLabel = (moment: Moment, index: number) => t(`${memoryTitle(moment)}，第 ${index + 1} 张照片`, `${memoryTitle(moment)}, photo ${index + 1}`, `${memoryTitle(moment)}, foto ${index + 1}`);
  const showPhoto = (moment: Moment, index: number) => { keyboard.hide(); setViewer({ title: memoryTitle(moment), photos: moment.photos, start: index }); };
  const photos = (moment: Moment) => <div className={`moment-photos count-${Math.min(moment.photos.length, 3)}`}>{moment.photos.slice(0, 6).map((id, at) => <button key={id} type="button" onClick={() => showPhoto(moment, at)}><img decoding="async" src={`/api/photos/${encodeURIComponent(id)}?w=480`} alt={photoLabel(moment, at)} loading="lazy" draggable={false} /></button>)}</div>;
  const ideaMemories = useMemo(() => ideasOpen && relationshipId
    ? matchIdeaMemories((moments ?? []).filter((moment) => moment.shared && moment.relationshipId === relationshipId), today)
    : new Map(), [ideasOpen, relationshipId, moments, today]);
  const ask = () => onAsk(t("帮我存一个回忆：", "Keep a memory for us: ", "Guarda un recuerdo: "), paired ? "us" : "me");
  const go = (next: Focus) => { setFocus(next); window.scrollTo?.({ top: 0 }); };

  const timeline = (list: Moment[]) => {
    const groups = [...new Set(list.map((moment) => moment.date.slice(0, 4)))];
    return groups.map((year) => <section key={year} className="moments-year"><h2>{year}</h2><ol>{list.filter((moment) => moment.date.startsWith(year)).map((moment) => <li key={moment.key} className="moment">
      <span className="moment-dot" aria-hidden="true" />
      <div className="moment-body">
        <small>{day(moment.date)}{moment.shared ? <span className="moment-scope"><UsersThree size={13} />{t("我们俩的", "Ours", "Nuestro")}</span> : <span className="moment-scope"><LockKey size={13} />{t("只有我", "Just me", "Solo yo")}</span>}</small>
        {moment.title && <strong>{moment.title}</strong>}
        {moment.text && <p>{moment.text}</p>}
        {moment.mood && <em>{t("心情：", "Feeling: ", "Ánimo: ")}{mood(moment.mood)}</em>}
        {!!moment.photos.length && photos(moment)}
      </div>
      {moment.ids.length > 0 && moment.mine && <div className="moment-actions">
        <button type="button" disabled={busy} onClick={() => { keyboard.hide(); setActionError(""); setEditing({ moment, title: moment.title, date: moment.date, text: moment.text }); }} aria-label={t("编辑回忆", "Edit memory", "Editar recuerdo")}><PencilSimple size={18} /></button>
        <button type="button" disabled={busy} onClick={() => void change("archive", moment.ids[0], moment.version)} aria-label={t("删除回忆", "Delete memory", "Eliminar recuerdo")}><Trash size={18} /></button>
      </div>}
    </li>)}</ol></section>);
  };

  const mapLabels = { globe: t("地球", "Globe", "Globo"), flat: t("平面", "Flat", "Plano"), loading: t("正在打开地图…", "Opening the map…", "Abriendo el mapa…"), failed: t("地图没加载出来，稍后再试。", "The map didn't load. Try again later.", "El mapa no cargó. Inténtalo más tarde.") };
  const count = (n: number) => t(`${n} 段`, `${counted(n, "memory", "memories")}`, `${counted(n, "recuerdo", "recuerdos")}`);
  const openPlace = (place: Place) => go({ title: place.title, detail: count(place.moments.length), moments: place.moments });
  const openMoment = (moment: Moment) => go({ title: moment.title || day(moment.date, true), detail: day(moment.date, true), moments: [moment] });
  const monthTitle = (key: string) => new Date(`${key}-15T12:00:00Z`).toLocaleDateString(languageTag(language), { year: "numeric", month: "long", timeZone: "UTC" });
  const back = <button type="button" className="moments-back" onClick={() => { if (focus) setFocus(null); else setIdeasOpen(false); }}><ArrowLeft size={18} />{focus && ideasOpen ? t("100 件小事", "100 little things", "100 cosas") : mapOpen ? t("地图", "Map", "Mapa") : t("回忆", "Memories", "Recuerdos")}</button>;

  const overlays = <>
    {actionError && !editing && <p className="space-error" role="alert">{actionError}</p>}
    {undo && <div className="moment-undo" role="status">{t("回忆已删除", "Memory deleted", "Recuerdo eliminado")}<button type="button" disabled={busy} onClick={() => void change("restore", undo.id, undo.version)}>{t("撤销", "Undo", "Deshacer")}</button></div>}
    {viewer && <PhotoViewer {...viewer} language={language} onClose={() => setViewer(null)} />}
    {editing && <BottomSheet open onOpenChange={(next) => { if (!next && !busy) { keyboard.hide(); setEditing(null); setActionError(""); } }} title={t("编辑回忆", "Edit memory", "Editar recuerdo")} snap={0.8}>
      <form className="memory-editor" onSubmit={(event) => { event.preventDefault(); void change("edit", editing.moment.ids[0], editing.moment.version); }}>
        <label>{t("标题", "Title", "Título")}<KeyboardInput required maxLength={160} value={editing.title} onChange={(event) => setEditing({ ...editing, title: event.target.value })} onBlur={() => keyboard.hide()} /></label>
        <label>{t("日期", "Date", "Fecha")}<KeyboardInput type="date" required value={editing.date} onChange={(event) => setEditing({ ...editing, date: event.target.value })} onBlur={() => keyboard.hide()} /></label>
        <label>{t("回忆内容", "Memory", "Recuerdo")}<KeyboardTextarea maxLength={2000} value={editing.text} onChange={(event) => setEditing({ ...editing, text: event.target.value })} onBlur={() => keyboard.hide()} /></label>
        {actionError && <p className="space-error" role="alert">{actionError}</p>}
        <button type="submit" onMouseDown={(event) => event.preventDefault()} disabled={busy || !editing.title.trim() || !editing.date}>{t("保存", "Save", "Guardar")}</button>
      </form>
    </BottomSheet>}
  </>;
  const loadStatus = error ? <div role="alert" className="moments-note"><p>{t("回忆未能加载。", "Your memories could not load.", "No se pudieron cargar tus recuerdos.")}</p><button type="button" disabled={loading} onClick={() => void load()}>{t("重试", "Retry", "Reintentar")}</button></div>
    : !moments && loading ? <p role="status">{t("正在加载回忆…", "Loading memories…", "Cargando recuerdos…")}</p> : null;
  if (focus) return <div className="moments-page" data-testid="moments-focus">
    {back}
    <header className="moments-focus-head"><h2>{focus.title}</h2>{focus.detail && <small>{focus.detail}</small>}</header>
    {loadStatus}
    {timeline(all.filter((entry) => focus.moments.some((selected) => selected.key === entry.key || (selected.ids.length > 0 && entry.ids.includes(selected.ids[0])))))}
    {overlays}
  </div>;

  if (watchedOpen) return <div className="moments-page" data-testid="moments-watched">
    <button type="button" className="moments-back" onClick={() => setWatchedOpen(false)}><ArrowLeft size={18} />{t("回忆", "Memories", "Recuerdos")}</button>
    {loadStatus}
    {moments && !error && <WatchedShelf language={language} items={watched} onAsk={(text) => onAsk(text, "us")} />}
  </div>;

  if (ideasOpen) return <div className="moments-page" data-testid="moments-ideas">
    {back}
    {loadStatus}
    {moments && <IdeasSection language={language} matches={ideaMemories} onOpenMemory={openMoment} onDid={(text) => onAsk(text, "us")} onPlan={(text) => onAsk(text, "us")} onChanged={load} />}
  </div>;

  // The map is its own page, opened from the globe at the top right (founder 11-05).
  // The map fills the page under the app header, with the way back and the title floating on it (founder 11-06: the two
  // header rows above a small map wasted the screen).
  if (mapOpen) return <div className="moments-map-page" data-testid="moments-map">
    {loadStatus || (places.length ? <Suspense fallback={<p className="moments-note">{mapLabels.loading}</p>}>
      <MemoriesMap places={places} language={language} label={t("你们一起去过的地方", "Places you've been together", "Lugares donde han estado juntos")} labels={mapLabels} onOpen={openPlace} />
    </Suspense> : <div className="moments-empty"><strong>{t("地图上还没有地方", "No places yet", "Aún no hay lugares")}</strong><p>{t("连接 iPhone 相册后，带地点的照片会出现在这里。", "Connect your iPhone album and photos with a place appear here.", "Conecta tu álbum del iPhone y las fotos con lugar aparecerán aquí.")}</p></div>)}
    <div className="moments-map-top">
      <button type="button" className="moments-map-back" onClick={() => setMapOpen(false)} aria-label={t("返回回忆", "Back to memories", "Volver a recuerdos")}><ArrowLeft size={20} weight="bold" /></button>
      <div className="moments-map-title"><strong>{t("我们的足迹", "Where we've been", "Donde hemos estado")}</strong>{moments && !error && <small>{t(`一起去过 ${places.length} 个地方`, `${counted(places.length, "place", "places")} together`, `${counted(places.length, "lugar", "lugares")} juntos`)}</small>}</div>
    </div>
  </div>;

  // Stories Ourever found, as round bubbles at the top; each plays full screen.
  const bubbles: Story[] = [
    ...(onThisDay.length ? [{ id: "onthisday", kind: "first" as const, title: t("往年的今天", "On this day", "Un día como hoy"), detail: "", moments: onThisDay, cover: onThisDay.find((moment) => moment.photos.length)?.photos[0] || null }] : []),
    ...stories.trips.slice(0, 6), ...stories.days, ...stories.holidays,
    ...years.slice(0, 3).map((year) => ({ id: `year:${year.year}`, kind: "year" as const, title: t(`我们的 ${year.year}`, `Our ${year.year}`, `Nuestro ${year.year}`), detail: count(year.moments.length), moments: year.moments, cover: year.cover })),
    ...stories.firsts.slice(0, 6),
  ];
  const play = (story: Story) => setPlaying({ title: story.title, slides: [...story.moments].sort((a, b) => a.date.localeCompare(b.date)).flatMap((moment) => (moment.photos.length ? moment.photos.slice(0, 4) : [null]).map((photo, at) => ({ photo, title: at ? "" : moment.title, date: day(moment.date, true), text: at ? "" : moment.text }))).slice(0, 40) });
  const year = years.find((item) => item.year === openYear);
  const wallOf = (list: Moment[]) => {
    const months = new Map<string, Moment[]>();
    for (const moment of list) { const key = moment.date.slice(0, 7); if (!months.has(key)) months.set(key, []); months.get(key)!.push(moment); }
    return [...months].sort((a, b) => b[0].localeCompare(a[0])).map(([key, items]) => {
      const where = [...new Set(items.filter((moment) => typeof moment.lat === "number").map((moment) => moment.title))].slice(0, 2);
      return <section key={key} className="photo-wall-month">
        <h3>{monthTitle(key)}{where.length ? <small> · {where.join(t("、", ", ", ", "))}</small> : null}</h3>
        <div className="photo-wall">{items.map((moment) => <button key={moment.key} type="button" className={moment.photos.length ? "photo-tile" : "photo-tile is-text"} onClick={() => openMoment(moment)}>
          {moment.photos.length ? <img decoding="async" src={`/api/photos/${encodeURIComponent(moment.photos[0])}?w=480`} alt={photoLabel(moment, 0)} loading="lazy" draggable={false} /> : <span className="photo-tile-text">{moment.title || moment.text}</span>}
          {moment.photos.length > 1 && <em>{moment.photos.length}</em>}
          {!moment.shared && <LockKey className="photo-tile-lock" size={14} weight="fill" />}
        </button>)}</div>
      </section>;
    });
  };
  const everyPhoto = (list: Moment[]) => {
    const months = new Map<string, Array<{ id: string; moment: Moment }>>();
    for (const moment of list) for (const id of moment.photos) { const key = moment.date.slice(0, 7); if (!months.has(key)) months.set(key, []); months.get(key)!.push({ id, moment }); }
    return [...months].sort((a, b) => b[0].localeCompare(a[0])).map(([key, items]) => <section key={key} className="photo-wall-month">
      <h3>{monthTitle(key)}</h3>
      <div className="photo-wall is-dense">{items.map(({ id, moment }) => <button key={id} type="button" className="photo-tile" onClick={() => showPhoto(moment, moment.photos.indexOf(id))}><img decoding="async" src={`/api/photos/${encodeURIComponent(id)}?w=240`} alt={photoLabel(moment, moment.photos.indexOf(id))} loading="lazy" draggable={false} /></button>)}</div>
    </section>);
  };
  const scales: Array<[Scale, string]> = [["years", t("年", "Years", "Años")], ["months", t("月", "Months", "Meses")], ["all", t("全部", "All", "Todo")]];

  return <div className="moments-page is-photos" data-testid="moments-page">
    <div className="moments-toolbar">
    <div className="moments-icons">
        <button type="button" className="moments-find" onClick={ask} aria-label={t("跟 Ourever 说一个回忆", "Tell Ourever a memory", "Cuéntale un recuerdo a Ourever")}><Plus size={18} weight="bold" /><span>{t("记一个回忆", "Add", "Añadir")}</span></button>
        <button type="button" className="moments-find" onClick={(event) => { (event.currentTarget.closest(".relationship-main") as HTMLElement | null)?.scrollTo({ top: 0 }); setMapOpen(true); }} aria-label={t("我们的足迹（地图）", "Where we've been (map)", "Donde hemos estado (mapa)")} data-testid="open-map"><GlobeHemisphereWest size={18} /><span>{t("地图", "Map", "Mapa")}</span></button>
      </div>
    </div>
    {!!bubbles.length && <div className="moments-top">
      {/* Native sideways scrolling (founder 11-07, "还是有点卡"): the phone moves this row itself instead of following each touch in
          code, the one exception to using Carousel; vertical swipes on it still scroll the page. */}
      <div role="group" aria-label={t("Ourever 找到的故事", "Stories Ourever found", "Historias que encontró Ourever")} className="story-bubbles story-bubbles-native"><div className="story-bubbles-track">
        {bubbles.map((story) => <button key={story.id} type="button" className="story-bubble" onClick={() => play(story)} data-testid={`story-${story.kind}`}>
          <span className="story-bubble-ring">{photo(story.cover, story.title, "story-bubble-photo")}</span><span className="story-bubble-label">{story.title}</span>
        </button>)}
        {/* 100 件小事 and 一起看过的 live in 关于我们 now (founder 11-07): this row is for photo stories only. */}
      </div></div>
    </div>}
    {loadStatus}
    {overlays}

    {scale === "years" && !year && <div className="year-grid">{years.map((item) => <button key={item.year} type="button" onClick={() => setOpenYear(item.year)} data-testid={`year-${item.year}`}>
      {photo(item.cover, t(`${item.year} 年回忆封面`, `Memories from ${item.year}`, `Recuerdos de ${item.year}`), "year-cover", 480)}
      <span><strong>{item.year}</strong><small>{count(item.moments.length)}{item.places.length ? ` · ${item.places.slice(0, 3).join(t("、", ", ", ", "))}` : ""}</small></span>
    </button>)}</div>}
    {scale === "years" && year && <>
      <button type="button" className="moments-back" onClick={() => setOpenYear("")}><ArrowLeft size={18} />{t("所有年份", "All years", "Todos los años")}</button>
      {wallOf(year.moments)}
    </>}
    {scale === "months" && wallOf(all)}
    {scale === "all" && everyPhoto(all)}
    {!error && moments && !all.length && <div className="moments-empty"><strong>{t("还没有回忆", "No moments yet", "Aún no hay recuerdos")}</strong><p>{aiOff ? t("约会、旅行、第一次、让你感动的小事……点上面的“记一个回忆”就能存进来。", "Dates, trips, firsts, small things that moved you: tap Add above to keep one here.", "Citas, viajes, primeras veces, pequeños detalles: toca Añadir arriba para guardar uno aquí.") : t("约会、旅行、第一次、让你感动的小事……在对话里跟 Ourever 说，或者发几张照片说“存进回忆”，就会出现在这里。", "Dates, trips, firsts, small things that moved you: tell Ourever in the chat, or send photos and say “keep this”, and they appear here.", "Citas, viajes, primeras veces, pequeños detalles: díselo a Ourever en el chat, o envía fotos y di «guárdalo», y aparecerán aquí.")}</p></div>}

    {paired && photoPlugin() && <PhotoAlbumCard language={language} />}
    {!!all.length && <div className="moments-scale" role="tablist" aria-label={t("按时间看", "By time", "Por fecha")}>{scales.map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={scale === value} className={scale === value ? "active" : ""} onClick={() => { setScale(value); setOpenYear(""); }}>{label}</button>)}</div>}
    {playing && <StoryViewer title={playing.title} slides={playing.slides} language={language} onClose={() => setPlaying(null)} />}
  </div>;
}

/** Albums and check-ins as the page shows them; also used for the first frame from the kept data (founder 11-26). */
function shapeMoments(spaces: Album[], checkins: Checkin[], userId: string): { watched: WatchedItem[]; moments: Moment[] } {
  const watched = (spaces.filter((space) => space.system === "watched").flatMap((space) => space.items.map((item) => ({ id: item.id, title: item.title, text: item.text, date: item.date, done: Boolean(item.done), createdAt: item.createdAt }))));
  // Photos of one memory arrive as separate items with the same title and date; they read as one moment.
  const grouped = new Map<string, Moment>();
  for (const album of spaces.filter((space) => space.system === "moments")) for (const item of album.items) {
    const date = item.date || item.createdAt.slice(0, 10), key = JSON.stringify([album.id, item.ownerUserId, item.momentGroup || [date, item.title || item.id]]);
    const moment = grouped.get(key) || { key, date, version: item.version, title: item.title, text: "", photos: [], ids: [], shared: album.visibility === "shared", relationshipId: album.relationshipId, mine: item.ownerUserId === userId };
    if (item.text && !moment.text) moment.text = item.text;
    if (item.photoId) moment.photos.push(item.photoId);
    if (item.idea && album.visibility === "shared") moment.idea = item.idea;
    // A memory made from a phone album carries where it was taken in its key ("day|lat,lon").
    const spot = /\|(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(item.photoEvent || "");
    if (spot && moment.lat === undefined) { moment.lat = Number(spot[1]); moment.lon = Number(spot[2]); }
    moment.ids.push(item.id); moment.mine = moment.mine && item.ownerUserId === userId; grouped.set(key, moment);
  }
  // Daily check-ins told to Ourever are private moments with a feeling.
  for (const checkin of checkins.filter((item) => item.ownerUserId === userId && item.visibility === "private")) grouped.set(`checkin|${checkin.id}`, { key: `checkin|${checkin.id}`, date: checkin.createdAt.slice(0, 10), title: "", text: checkin.text, photos: [], ids: [], shared: false, mine: true, mood: checkin.mood });
  return { watched, moments: [...grouped.values()].sort((a, b) => b.date.localeCompare(a.date)) };
}
