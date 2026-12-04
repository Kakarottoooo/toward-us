import { useEffect, useRef, useState } from "react";
import { Microphone, MicrophoneSlash, PhoneDisconnect, SpeakerHigh, SpeakerSlash } from "@phosphor-icons/react";
import { languageTag, localized, type Language } from "../../i18n";
import { KeyboardTextarea, MobileScroll, useKeyboard, useKeyboardInsets } from "../../mobile";
import { BottomSheet } from "../navigation/Sheet";
import { relationshipEvents } from "../relationship/events";
import { jsonBody, relationshipApi } from "../relationship/api";
import { LiveCall } from "./liveCall";
import { useRealtimeTranscription } from "../../useRealtimeTranscription";
import { useFaceMicrophone, useFacePeer } from "./faceAudio";
import { FACE_PATH, faceEvent, facePost, faceProblem, faceRead, faceTitle, type FaceCall, type FaceRow } from "./faceSession";
import "./face-to-face.css";

const clock = (milliseconds: number) => {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};
const words = (language: Language) => (zh: string, en: string, es: string) => localized(language, zh, en, es);
const lockWarning = (language: Language) => localized(language, "锁屏或切到后台可能断开通话。", "Locking your screen or switching apps may disconnect the call.", "Bloquear la pantalla o cambiar de aplicación puede desconectar la llamada.");
const secondsFrom = (at: number | null, now: number) => Math.max(0, now - (at || now));

function useClock(active = true) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

export function FaceModePicker({ language, open, busy, onOpenChange, onChoose, onVoiceCall }: {
  language: Language; open: boolean; busy: boolean; onOpenChange: (open: boolean) => void; onChoose: (mode: FaceCall["mode"]) => void; onVoiceCall: () => void;
}) {
  const t = words(language), [modes, setModes] = useState(false);
  useEffect(() => { if (!open) setModes(false); }, [open]);
  return <BottomSheet open={open} onOpenChange={onOpenChange} title={modes ? faceTitle(language) : t("通话", "Call", "Llamada")} description={modes ? t("这通电话的字幕会保存在「我们俩」，双方都能看。", "Both of you can read this call's captions in Us.", "Los dos podrán leer los subtítulos en Nosotros.") : undefined}>
    <div className="face-mode" data-testid="face-mode">{modes ? <>
      <button type="button" autoFocus disabled={busy} className="card-primary" onClick={() => onChoose("same")} data-testid="face-same">{t("同一台手机", "Same phone", "Un solo teléfono")}</button>
      <button type="button" disabled={busy} className="card-secondary" onClick={() => onChoose("two")} data-testid="face-two">{t("各用自己的手机", "Separate phones", "Dos teléfonos")}</button>
    </> : <>
      <button type="button" disabled={busy} className="card-primary" onClick={() => setModes(true)} data-testid="face-choose-mode">{faceTitle(language)}</button>
      <button type="button" disabled={busy} className="card-secondary" onClick={onVoiceCall} data-testid="face-ourever-only">{t("只和 Ourever 聊", "Talk to Ourever only", "Hablar solo con Ourever")}</button>
    </>}</div>
    {modes && <p className="face-note">{lockWarning(language)}</p>}
  </BottomSheet>;
}

export function FaceInvitation({ call, language, userId, busy, problem, onAction }: {
  call: FaceCall; language: Language; userId: string; busy: boolean; problem?: string; onAction: (action: string) => void;
}) {
  const t = words(language), now = useClock(), mine = call.inviterId === userId, name = call.names[call.inviterId];
  return <div className="face-invite" data-testid="face-invite">
    <article className="conversation-card face-summary">
      <header>{mine ? faceTitle(language) : name}</header>
      <p role="status">{mine ? t("正在等对方接听", "Waiting for your partner", "Esperando a tu pareja") : t("想和你当面说开", "Wants to talk it through with you", "Quiere hablarlo contigo cara a cara")}</p>
      <time aria-hidden="true">{clock((call.ringUntil || now) - now)}</time>
      {!mine && <small>{t("字幕会保存在「我们俩」。", "Captions are saved in Us.", "Los subtítulos se guardan en Nosotros.")} {lockWarning(language)}</small>}
      {problem && <p role="alert">{problem}</p>}
      <div className="card-actions"><button type="button" disabled={busy} className={mine ? "card-secondary" : "card-primary"} onClick={() => onAction(mine ? "end" : "join")} data-testid={mine ? "face-cancel" : "face-join"}>{mine ? t("取消", "Cancel", "Cancelar") : t("加入", "Join", "Unirme")}</button>{!mine && <button type="button" disabled={busy} className="card-secondary" onClick={() => onAction("decline")} data-testid="face-decline">{t("晚点", "Later", "Más tarde")}</button>}</div>
    </article>
  </div>;
}

function FaceCaptions({ call, language, rows = call.rows }: { call: FaceCall; language: Language; rows?: FaceRow[] }) {
  const t = words(language), [position, setPosition] = useState<number | null>(null);
  const at = Math.min(position ?? Math.max(0, rows.length - 1), Math.max(0, rows.length - 1));
  return <div className="face-captions" data-testid="face-captions">
    {rows.length > 1 && <label><span>{t("字幕位置", "Caption position", "Posición de los subtítulos")}</span><input type="range" data-scroll-drag="ignore" min="0" max={rows.length - 1} value={at} onChange={(event) => setPosition(Number(event.target.value) === rows.length - 1 ? null : Number(event.target.value))} /></label>}
    <ol aria-live={position === null ? "polite" : "off"}>{rows.slice(Math.max(0, at - 4), at + 1).map((row) => <li key={row.id}><strong>{row.speakerId ? call.names[row.speakerId] : "Ourever"}</strong><span dir="auto">{row.text}</span></li>)}</ol>
  </div>;
}

export function FaceLivePanel({ call, language, userId, offlineAt, onAction, onReconnect }: {
  call: FaceCall; language: Language; userId: string; offlineAt: number | null;
  onAction: (action: string, fields?: Parameters<typeof facePost>[2]) => Promise<unknown>; onReconnect: () => Promise<void>;
}) {
  const t = words(language), now = useClock(), keyboard = useKeyboard(), { bottomInset } = useKeyboardInsets();
  const [selected, setSelected] = useState(userId), [cooldown, setCooldown] = useState(10), [draft, setDraft] = useState("");
  const [muted, setMuted] = useState(false), [soundOff, setSoundOff] = useState(false), [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [mediaError, setMediaError] = useState<"microphone" | "transcript" | null>(null), [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false), [attempt, setAttempt] = useState(0);
  const [captionRetry, setCaptionRetry] = useState<number | null>(null);
  const [queued, setQueued] = useState(0), [undelivered, setUndelivered] = useState(0);
  const player = useRef<HTMLAudioElement>(null), retryEpoch = useRef(false), hadCaptions = useRef(false);
  const mountChecked = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve()), mounted = useRef(false);
  const captionWake = useRef<(() => void) | null>(null), autoRetries = useRef(0);
  const pendingText = useRef<Array<{ speakerId: string; value: string }>>([]);
  const spoken = useRef(new Set<SpeechSynthesisUtterance>());
  const localSpeaker = call.mode === "same" ? selected : userId;
  const canSpeak = call.mode === "two" || call.hostId === userId;
  const paused = Boolean(call.pausedUntil && call.pausedUntil > now);
  const listeningAllowed = canSpeak && !paused && !offlineAt && mediaError !== "microphone";
  const microphone = useFaceMicrophone(listeningAllowed && call.mode === "two");
  const live = useRef<LiveCall | null>(null);
  const [localState, setLocalState] = useState<"connecting" | "connected" | "ended">("connecting");
  const [modelWorking, setModelWorking] = useState(false), [modelSpeaking, setModelSpeaking] = useState(false);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const speaker = useRef(localSpeaker); speaker.current = localSpeaker;
  const audioPrefs = useRef({ muted, soundOff }); audioPrefs.current = { muted, soundOff };
  const captureAllowed = useRef(listeningAllowed); captureAllowed.current = listeningAllowed;
  const isMicMuted = () => audioPrefs.current.muted || !captureAllowed.current || spoken.current.size > 0;
  const getFaceMic = async () => {
    const stream = await microphone.get();
    stream.getAudioTracks().forEach((track) => { track.enabled = !isMicMuted(); });
    return stream;
  };
  const flushText = () => {
    while (pendingText.current.length) {
      const { speakerId, value } = pendingText.current[0];
      if (!live.current?.faceText(speakerId, value)) break;
      pendingText.current.shift();
    }
    setUndelivered(pendingText.current.length);
  };
  const run = async (action: string, fields: Parameters<typeof facePost>[2] = {}) => {
    setProblem(""); setBusy(true);
    try { await onAction(action, { ...fields, speakerId: fields.speakerId || localSpeaker, turnId: fields.turnId || crypto.randomUUID() }); return true; }
    catch (error) { setProblem(faceProblem(language, error)); return false; }
    finally { setBusy(false); }
  };
  const peer = useFacePeer({ call, userId, audio: player, allowed: listeningAllowed, microphone: getFaceMic,
    onMicrophoneError: () => setMediaError("microphone"), onPlaybackError: () => setPlaybackBlocked(true),
    onSignalLost: () => { if (retryEpoch.current) { retryEpoch.current = false; void onAction("reconnect").catch(() => {}); } },
  });
  useEffect(() => { if (peer.status === "connected") retryEpoch.current = true; }, [peer.status]);
  useEffect(() => {
    if (call.mode !== "two" || mountChecked.current) return;
    mountChecked.current = true;
    const key = `ourever:face-peer:${userId}`;
    try {
      if (sessionStorage.getItem(key) === call.id) void onAction("reconnect").catch(() => {});
      sessionStorage.setItem(key, call.id);
    } catch { /* browser storage is unavailable */ }
  }, [call.id, call.mode, userId]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; captionWake.current?.(); }; }, []);
  const speechSignal = useRef(Promise.resolve());
  const speakingNow = (speakerId: string, started = true) => {
    speechSignal.current = speechSignal.current.then(async () => {
      await onAction("speaking", { speakerId, value: started ? "start" : "stop" });
    }).catch(() => {});
  };
  const active = useRef(false); active.current = !paused && canSpeak && !offlineAt;
  useEffect(() => { if (active.current || !canSpeak) captionWake.current?.(); }, [paused, canSpeak, offlineAt]);
  const saveCaption = (value: string, id: string, speakerId: string | null) => {
    setQueued((count) => count + 1);
    const turnId = (speakerId ? "voice-" : "agent-") + id;
    queue.current = queue.current.then(async () => {
      let until = Date.now() + 30_000;
      while (mounted.current) {
        if (!active.current) {
          await new Promise<void>((resolve) => { captionWake.current = resolve; });
          captionWake.current = null;
          until = Date.now() + 30_000;
          continue;
        }
        try { await onAction(speakerId ? "say" : "agent", { value: value.slice(0, 1200), turnId, speakerId: speakerId || undefined }); return; }
        catch (error) {
          if (Date.now() >= until || !["face_paused", "face_processing", "network_unavailable"].includes((error as { code?: string }).code || "")) { setProblem(faceProblem(language, error)); return; }
          await new Promise((resolve) => window.setTimeout(resolve, 500));
        }
      }
    }).finally(() => { if (mounted.current) setQueued((count) => Math.max(0, count - 1)); });
    return queue.current;
  };
  useEffect(() => {
    if (call.mode !== "same" || !listeningAllowed) return;
    const session = new LiveCall({
      language: call.language,
      start: (body) => relationshipApi("/api/voice/start", jsonBody({ ...body, channel: "us", faceCallId: call.id, language: call.language })),
      post: async () => ({}), onCaptions: () => {}, onEnd: () => {}, onTask: (pending) => setModelWorking(pending > 0),
      onState: (state, detail) => {
        if (live.current !== session) return;
        if (detail === "playback_blocked") { setPlaybackBlocked(true); setSoundOff(true); }
        if (state === "connecting" || state === "connected" || state === "ended") setLocalState(state);
        if (state === "connected") { setCaptionRetry(null); setMediaError(null); flushText(); }
        if (state === "ended") {
          setModelWorking(false); setModelSpeaking(false);
          setMediaError(detail === "microphone_denied" ? "microphone" : "transcript");
          if (detail === "connection_lost" && hadCaptions.current) setCaptionRetry((since) => since ?? Date.now());
        }
      },
      face: { speaker: () => speaker.current, label: (id) => call.names[id], speaking: speakingNow, playback: setModelSpeaking,
        caption: (id, speakerId, value) => saveCaption(value, id, speakerId) },
    });
    live.current = session;
    if (audioPrefs.current.muted) session.mute();
    if (audioPrefs.current.soundOff) void session.speaker();
    void session.start();
    return () => { live.current = null; setModelWorking(false); setModelSpeaking(false); void session.end(); };
  }, [call.id, call.mode, listeningAllowed, attempt]);
  useEffect(() => { if (localState === "connected") hadCaptions.current = true; }, [localState]);
  const transcription = useRealtimeTranscription({
    endpoint: FACE_PATH + "/" + call.id + "/realtime", speakerId: localSpeaker,
    getMicrophone: async () => {
      const stream = (await getFaceMic()).clone();
      stream.getAudioTracks().forEach((track) => { track.enabled = !isMicMuted(); });
      return stream;
    },
    onSpeechStarted: (_id, speakerId) => speakingNow(speakerId),
    onSpeechStopped: (_id, speakerId) => speakingNow(speakerId, false),
    onTranscript: (value, itemId, speakerId) => saveCaption(value, itemId, speakerId),
    onCommitted: () => {},
    onError: (_message, source) => {
      setMediaError(source === "microphone" ? "microphone" : "transcript");
      if (source === "connection" && hadCaptions.current) setCaptionRetry((started) => started ?? Date.now());
    },
  });
  useEffect(() => {
    if (call.mode !== "two" || !listeningAllowed) { transcription.stop(); return; }
    void transcription.start();
    return transcription.stop;
  }, [listeningAllowed, attempt, call.mode, call.id]);
  useEffect(() => {
    if (transcription.listening) {
      hadCaptions.current = true; setCaptionRetry(null);
      setMediaError((error) => error === "transcript" ? null : error);
    }
  }, [transcription.listening]);
  useEffect(() => {
    if (!captionRetry || !listeningAllowed || transcription.connecting || (call.mode === "same" && localState !== "ended")) return;
    if (autoRetries.current >= 3 || Date.now() - captionRetry >= 30_000) { setCaptionRetry(null); return; }
    const timer = window.setTimeout(() => {
      autoRetries.current += 1;
      setAttempt((value) => value + 1);
      if (autoRetries.current >= 3) setCaptionRetry(null);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [captionRetry, listeningAllowed, transcription.connecting, call.mode, localState, attempt]);
  const applyMicMute = () => {
    const blocked = isMicMuted();
    transcription.setMuted(blocked);
    microphone.stream.current?.getAudioTracks().forEach((track) => { track.enabled = !blocked; });
  };
  useEffect(() => {
    if (live.current && live.current.muted !== muted) live.current.mute();
    if (live.current && live.current.speakerMuted !== soundOff) live.current.speaker();
    applyMicMute();
  }, [muted, soundOff, listeningAllowed, transcription.listening, peer.status]);

  const cancelSpeech = () => {
    spoken.current.clear();
    setTtsPlaying(false);
    window.speechSynthesis?.cancel();
    applyMicMute();
  };
  const playLine = (text: string) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = languageTag(call.language);
    const done = () => { setTtsPlaying(false); if (spoken.current.delete(utterance)) applyMicMute(); };
    utterance.onstart = () => { setPlaybackBlocked(false); setTtsPlaying(true); };
    utterance.onend = done;
    utterance.onerror = ({ error }) => { done(); if (!["canceled", "interrupted"].includes(error)) setPlaybackBlocked(true); };
    spoken.current.add(utterance);
    applyMicMute();
    try { window.speechSynthesis.speak(utterance); } catch { done(); setPlaybackBlocked(true); }
  };

  const lastReply = call.rows.filter((row) => !row.speakerId).at(-1);
  const heardThrough = useRef(call.rows.length);
  useEffect(() => {
    const fresh = call.rows.slice(heardThrough.current);
    heardThrough.current = call.rows.length;
    if (call.mode !== "two" || paused || soundOff || offlineAt || !window.speechSynthesis) return;
    for (const row of fresh.filter((item) => !item.speakerId)) playLine(row.text);
  }, [call.rows.length, call.mode, paused, soundOff, offlineAt]);
  useEffect(() => {
    if (paused || soundOff || offlineAt || !canSpeak || call.mode !== "two") cancelSpeech();
  }, [paused, soundOff, offlineAt, canSpeak, call.mode]);
  useEffect(() => () => { spoken.current.clear(); window.speechSynthesis?.cancel(); }, []);

  const reconnect = () => {
    setMediaError(null); setCaptionRetry(null); setAttempt((count) => count + 1);
    if (call.mode === "two") void run("reconnect");
    else void onReconnect().catch((error) => setProblem(faceProblem(language, error)));
  };
  const leave = () => {
    keyboard.hide();
    captureAllowed.current = false;
    cancelSpeech();
    transcription.stop();
    void live.current?.end();
    microphone.stream.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
    if (player.current) player.current.muted = true;
    setMuted(true); setSoundOff(true);
    void run("end");
  };
  const submit = async () => {
    const value = draft.trim();
    if (!value || busy || call.working) return;
    keyboard.hide();
    if (await run("say", { value })) {
      if (call.mode === "same") {
        pendingText.current.push({ speakerId: localSpeaker, value });
        flushText();
      }
      setDraft((current) => current === draft ? "" : current);
    }
  };
  const reconnecting = offlineAt !== null || peer.status === "reconnecting" || Boolean(captionRetry && now - captionRetry < 30_000);
  const disconnected = offlineAt !== null && now - offlineAt >= 30_000;
  const status = disconnected ? t("连接中断", "Connection lost", "Se perdió la conexión") : reconnecting ? t("正在重新连接…", "Reconnecting…", "Reconectando…") : call.mode === "same" && localState === "connecting" && canSpeak && !paused ? t("正在连接语音…", "Connecting voice…", "Conectando la voz…") : call.mode === "same" && localState === "ended" && !paused ? t("语音暂不可用", "Voice unavailable", "Audio no disponible") : peer.status === "connecting" ? t("正在接通双机语音…", "Connecting peer audio…", "Conectando el audio…") : peer.status === "failed" ? t("文字和字幕可用", "Text and captions available", "Texto y subtítulos disponibles") : t("已连接", "Connected", "Conectados");
  const speaking = paused || disconnected ? [] : call.speakingIds;
  const listening = canSpeak && !muted && (call.mode === "two" ? transcription.listening : localState === "connected");
  const agentState = paused || reconnecting || call.aiError ? null
    : !soundOff && (modelSpeaking || ttsPlaying) ? t("Ourever 正在说话", "Ourever is speaking", "Ourever está hablando")
    : call.working || modelWorking ? t("Ourever 正在想", "Ourever is thinking", "Ourever está pensando")
    : listening ? t("Ourever 正在听", "Ourever is listening", "Ourever está escuchando") : null;
  return <section className="face-live" data-testid="face-live" aria-label={faceTitle(language)} style={{ paddingBottom: bottomInset }}>
    <header className="face-live-header">
      <div><h2>{faceTitle(language)}</h2><time data-testid="face-timer">{clock(secondsFrom(call.startedAt, now))}</time></div>
      <p role="status" data-testid="face-connection">{status}{paused && ` · ${t("已暂停", "Paused", "En pausa")}`}</p>
      <div className="face-activity" data-testid="face-activity">
        <p className="face-speaking" role="status">{speaking.length ? t(`${speaking.map((id) => call.names[id]).join("、")} 正在说`, `Speaking: ${speaking.map((id) => call.names[id]).join(", ")}`, `Hablando: ${speaking.map((id) => call.names[id]).join(", ")}`) : t("等候发言", "Waiting for someone to speak", "Esperando a que alguien hable")}</p>
        {agentState && <p role="status" data-testid="face-agent-state">{agentState}</p>}
      </div>
    </header>
    <MobileScroll className="face-scroll"><div className="face-content">
      <FaceCaptions call={call} language={language} rows={transcription.partial?.text ? [...call.rows, { id: `partial-${transcription.partial.itemId}`, speakerId: transcription.partial.speakerId, text: transcription.partial.text }] : call.rows} />
      {paused && <div className="face-pause" role="status" data-testid="face-countdown"><strong>{clock(call.pausedUntil! - now)}</strong><button type="button" onClick={() => void run("resume")} data-testid="face-resume">{t("现在继续", "Resume now", "Reanudar ahora")}</button></div>}
      {!paused && call.mode === "same" && canSpeak && <div className="face-speakers" aria-label={t("选择谁在说", "Select who's speaking", "Elige quién habla")}>{call.members.map((id) => <button key={id} type="button" aria-pressed={localSpeaker === id} onClick={() => setSelected(id)} data-testid="face-speaker">{t(`现在是 ${call.names[id]} 在说`, `${call.names[id]} is speaking`, `Habla ${call.names[id]}`)}</button>)}</div>}
      {!canSpeak && <p>{t("你们正使用同一台手机，发言和语音在那台手机上进行。", "You're sharing one phone. Use that phone to speak and hear each other.", "Están usando un solo teléfono. Úsenlo para hablar y escucharse.")}</p>}
      {queued > 0 && <p role="status" data-testid="face-caption-queued">{t("字幕等待同步…", "Captions waiting to sync…", "Subtítulos pendientes de sincronizar…")}</p>}
      {undelivered > 0 && <p role="status" data-testid="face-text-undelivered">{t("文字已存入字幕，尚未送达 Ourever。重新连接后会发送。", "Text is saved in captions and hasn’t reached Ourever yet. It will send when voice reconnects.", "El texto está en los subtítulos y aún no llegó a Ourever. Se enviará al reconectar el audio.")}</p>}
      {canSpeak && transcription.connecting && <p role="status">{t("正在连接麦克风和字幕…", "Connecting microphone and captions…", "Conectando el micrófono y los subtítulos…")}</p>}
      {call.pauseSuggested && !paused && <p role="status">{t("如果现在有些难说下去，可以先暂停一下。", "If it feels hard to keep talking, a short break might help.", "Si cuesta seguir hablando, puede ayudar hacer una pausa.")}</p>}
      {mediaError === "microphone" && <p role="status">{t("麦克风未开启。可以在设置里授权，或继续用文字。", "The microphone is off. Enable it in settings or continue with text.", "El micrófono está desactivado. Actívalo en Ajustes o sigue por texto.")}</p>}
      {mediaError === "transcript" && <p role="status">{t("实时字幕暂时不可用，已收到的字幕会保留。你们可以继续聊或打字。", "Live captions are unavailable. Existing captions are kept. You can keep talking or typing.", "Los subtítulos en directo no están disponibles. Se conservan los anteriores. Pueden seguir hablando o escribir.")}</p>}
      {call.aiError && <p role="status" data-testid="face-ai-unavailable">{call.aiError === "quota" ? t("AI 额度已用完。你们可以继续聊，字幕会保留。", "The AI limit was reached. Keep talking and your captions will be kept.", "Se agotó el cupo de IA. Pueden seguir hablando y se guardarán los subtítulos.") : t("Ourever 暂时无法协助。你们可以继续聊，字幕会保留。", "Ourever can't help right now. You can keep talking and your captions will be kept.", "Ourever no puede ayudar ahora. Pueden seguir hablando y se guardarán los subtítulos.")}</p>}
      {peer.status === "failed" && <p role="status">{t("你们的网络连不上语音。可以改用同一台手机，或用字幕和文字继续。", "Your networks couldn't connect for audio. Use one phone together or continue with captions and text.", "Sus redes no pudieron conectar el audio. Usen un solo teléfono o sigan con subtítulos y texto.")}</p>}
      {(mediaError || disconnected || peer.status === "failed") && !paused && <button type="button" onClick={reconnect} data-testid="face-reconnect">{t("重新连接", "Reconnect", "Reconectar")}</button>}
      {peer.status === "failed" && <button type="button" disabled={busy || paused} onClick={() => void run("same")} data-testid="face-fallback">{t("我们现在在一起，改用同一台", "We're together. Switch to this phone", "Estamos juntos. Usar este teléfono")}</button>}
      {playbackBlocked && !paused && <button type="button" onClick={() => { setSoundOff(false); void player.current?.play().catch(() => {}); if (live.current?.speakerMuted) live.current.speaker();
        if (call.mode === "two" && lastReply && window.speechSynthesis) playLine(lastReply.text);
        setPlaybackBlocked(false); }}>{t("启用播放", "Enable playback", "Activar sonido")}</button>}
      {problem && <p role="alert">{problem}</p>}
    </div></MobileScroll>
    <footer className="face-controls">
      {canSpeak && !paused && <form onSubmit={(event) => { event.preventDefault(); void submit(); }}><KeyboardTextarea aria-label={t("用文字发言", "Type your turn", "Escribe tu turno")} placeholder={t("也可以打字…", "Or type here…", "También puedes escribir…")} data-testid="face-text" rows={1} maxLength={1200} value={draft} onChange={(event) => setDraft(event.target.value)} /><button type="submit" disabled={!draft.trim() || busy || call.working} data-testid="face-send">{t("发送", "Send", "Enviar")}</button></form>}
      <div className="face-control-row">
        <button type="button" aria-pressed={muted} onClick={() => { audioPrefs.current.muted = !muted; applyMicMute(); setMuted(!muted); }} data-testid="face-mute">{muted ? <MicrophoneSlash size={20} /> : <Microphone size={20} />}{muted ? t("已静音", "Muted", "Silenciado") : t("静音", "Mute", "Silenciar")}</button>
        <button type="button" aria-pressed={soundOff} onClick={() => { if (!soundOff) cancelSpeech(); setSoundOff(!soundOff); }} data-testid="face-speaker-toggle">{soundOff ? <SpeakerSlash size={20} /> : <SpeakerHigh size={20} />}{soundOff ? t("声音已关", "Sound off", "Sin sonido") : t("扬声器", "Speaker", "Altavoz")}</button>
        <button type="button" className="face-end" onClick={leave} data-testid="face-end"><PhoneDisconnect size={21} />{t("结束", "End", "Colgar")}</button>
      </div>
      {!paused && <div className="face-pause-tools">
        <div role="group" aria-label={t("暂停时长", "Pause length", "Duración de la pausa")} className="face-pause-length" data-testid="face-pause-length">
          {[5, 10, 20].map((minutes) => <button key={minutes} type="button" aria-pressed={cooldown === minutes} onClick={() => setCooldown(minutes)}>{t(`${minutes} 分钟`, `${minutes} min`, `${minutes} min`)}</button>)}
        </div>
        <button type="button" onClick={() => { keyboard.hide(); void run("pause", { value: cooldown }); }} data-testid="face-pause">{t("暂停一下", "Take a break", "Hacer una pausa")}</button>
      </div>}
    </footer>
    <audio ref={player} autoPlay muted={soundOff || paused || Boolean(offlineAt)} />
  </section>;
}

export function FaceSummary({ id, title, language, readOnly }: { id: string; title: string; language: Language; readOnly: boolean }) {
  const t = words(language);
  const [call, setCall] = useState<FaceCall | null>(null), [details, setDetails] = useState(false), [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const now = useClock(Boolean(call?.undoUntil));
  const update = (next: FaceCall | null) => setCall((old) => next && (!old || old.version <= next.version) ? next : old);
  const refresh = () => { void faceRead(id).then((result) => { update(result.call); setFailed(false); }, () => setFailed(true)); };
  useEffect(() => {
    const events = relationshipEvents();
    events.addEventListener("relationship", (event) => { const detail = faceEvent(event); if (detail?.eventType === "face.updated" && detail.objectId === id) refresh(); });
    refresh();
    return () => events.close();
  }, [id]);
  const action = async (name: string) => {
    setBusy(true); setProblem("");
    try { update((await facePost(id, name)).call); if (name === "delete") setDetails(false); }
    catch (error) { setProblem(faceProblem(language, error)); }
    finally { setBusy(false); }
  };
  if (call?.deleted) return <article className="conversation-card face-summary" data-testid="face-deleted"><p>{t("通话记录已删除。", "Call record deleted.", "Registro de llamada eliminado.")}</p>{!readOnly && call.undoUntil && call.undoUntil > now && <button type="button" className="card-secondary" disabled={busy} onClick={() => void action("undo")} data-testid="face-undo">{t("撤销", "Undo", "Deshacer")}</button>}{problem && <p role="alert">{problem}</p>}</article>;
  const summary = call?.summary;
  return <article className="conversation-card face-summary" data-testid="face-summary">
    <header>{title}</header>
    {summary && <>
      {Object.entries(summary.needs).map(([speaker, value]) => <p key={speaker} dir="auto"><strong>{call?.names[speaker]}</strong> · {value}</p>)}
      {summary.common && <p dir="auto"><strong>{t("共同在意的事", "What you have in common", "Lo que comparten")}</strong> · {summary.common}</p>}
      <p dir="auto"><strong>{t("下一步", "Next step", "Próximo paso")}</strong> · {summary.nextStep || t("还没定", "No step yet", "Sin paso aún")}</p>
      {call?.agreementId && <small>{t("已放进约定，双方同意后生效。", "Added to Agreements. Both approve before it takes effect.", "Añadido a Acuerdos. Entra en vigor cuando ambos lo aprueben.")}</small>}
    </>}
    {call && <div className="card-actions">
        {summary?.nextStep && !readOnly && !call?.agreementId && <button type="button" className="card-primary" disabled={busy} onClick={() => void action("agreement")} data-testid="face-draft-agreement">{t("把这一步定下来", "Make this an agreement", "Convertirlo en acuerdo")}</button>}
        <button type="button" className="card-secondary" onClick={() => setDetails(true)} data-testid="face-view-captions">{t("看字幕", "View captions", "Ver subtítulos")}</button>
      </div>}
    {call?.summarizing && <p role="status">{t("正在整理这次通话…", "Summarizing this call…", "Resumiendo la llamada…")}</p>}
    {call?.summaryFailed && <p role="status">{t("摘要暂不可用，仍可看字幕。", "Summary unavailable. Captions are still available.", "Resumen no disponible. Los subtítulos siguen disponibles.")}</p>}
    {failed && <button type="button" onClick={refresh}>{t("重试加载通话记录", "Retry loading the call record", "Volver a cargar el registro")}</button>}
    {problem && !details && <p role="alert">{problem}</p>}
    {call && <BottomSheet open={details} onOpenChange={setDetails} title={t("通话字幕", "Call captions", "Subtítulos de la llamada")}>
      <div className="face-record-body"><FaceCaptions call={call} language={language} />
        {!readOnly && <div className="face-record-actions">
          <button type="button" className="face-plain" disabled={busy} onClick={() => void action("delete")} data-testid="face-delete">{t("为双方删除这条通话记录", "Delete this call record for both", "Borrar el registro para ambos")}</button>
        </div>}
        {problem && details && <p role="alert">{problem}</p>}
      </div>
    </BottomSheet>}
  </article>;
}
