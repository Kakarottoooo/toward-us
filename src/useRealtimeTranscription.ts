import { useEffect, useRef, useState } from "react";
import { apiErrorText, currentLanguage, inInterfaceLanguage } from "./i18n";
import { fatalRealtimeError } from "./features/call/liveCall";

type PartialTurn = { itemId: string; speakerId: string; text: string };

export function useRealtimeTranscription<T>({
  endpoint,
  speakerId,
  onCommitted,
  onError: reportError,
  onTranscript,
  onSpeechStarted,
  onSpeechStopped,
  getMicrophone,
}: {
  endpoint: string;
  speakerId: string;
  onCommitted: (payload: T) => void;
  onError: (message: string, source: "microphone" | "connection") => void;
  onTranscript?: (text: string, itemId: string, speakerId: string) => Promise<T>;
  onSpeechStarted?: (itemId: string, speakerId: string) => void;
  onSpeechStopped?: (itemId: string, speakerId: string) => void;
  getMicrophone?: () => Promise<MediaStream>;
}) {
  // The messages below (and the server's) are Chinese; English and Spanish screens get their own words.
  const onError = (message: string, source: "microphone" | "connection" = "connection") => reportError(inInterfaceLanguage(message, currentLanguage()), source);
  const [listening, setListening] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [partial, setPartial] = useState<PartialTurn | null>(null);
  const speakerRef = useRef(speakerId);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const connectionTimerRef = useRef<number | null>(null);
  const finishRef = useRef<{ resolve: () => void; earliest: number; deadline: number; check?: number } | null>(null);
  const completedRef = useRef(new Set<string>());
  const itemSpeakersRef = useRef(new Map<string, string>());
  const itemTextRef = useRef(new Map<string, string>());
  const callbacksRef = useRef({ onCommitted, onError, onTranscript, onSpeechStarted, onSpeechStopped });
  const endpointRef = useRef(endpoint);
  const generationRef = useRef(0);
  useEffect(() => { callbacksRef.current = { onCommitted, onError, onTranscript, onSpeechStarted, onSpeechStopped }; }, [onCommitted, reportError, onTranscript, onSpeechStarted, onSpeechStopped]);

  useEffect(() => { speakerRef.current = speakerId; }, [speakerId]);

  const stop = () => {
    generationRef.current += 1;
    const finish = finishRef.current;
    finishRef.current = null;
    if (finish) { window.clearTimeout(finish.check); finish.resolve(); }
    if (connectionTimerRef.current !== null) window.clearTimeout(connectionTimerRef.current);
    connectionTimerRef.current = null;
    channelRef.current?.close();
    peerRef.current?.close();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    channelRef.current = null;
    peerRef.current = null;
    streamRef.current = null;
    itemSpeakersRef.current.clear();
    itemTextRef.current.clear();
    completedRef.current.clear();
    setListening(false);
    setConnecting(false);
    setPartial(null);
  };

  useEffect(() => stop, []);

  function checkFinished() {
    const finish = finishRef.current;
    if (!finish) return;
    window.clearTimeout(finish.check);
    const now = Date.now();
    if (now >= finish.deadline) {
      // If the service didn't deliver its final event, keep the text already received.
      for (const [itemId, text] of itemTextRef.current) void commit(itemId, text);
      stop();
    } else if (now >= finish.earliest && itemTextRef.current.size === 0) {
      stop();
    } else {
      finish.check = window.setTimeout(checkFinished, (itemTextRef.current.size ? finish.deadline : finish.earliest) - now);
    }
  }

  const finish = () => {
    if (channelRef.current?.readyState !== "open" || !streamRef.current) {
      stop();
      return Promise.resolve();
    }
    // A disabled track gives the server the silence it needs to finish an active phrase without
    // recording more speech. Keep the data channel open for the final transcription.
    for (const track of streamRef.current.getAudioTracks()) track.enabled = false;
    return new Promise<void>((resolve) => {
      const now = Date.now();
      finishRef.current = { resolve, earliest: now + 1100, deadline: now + 6500 };
      checkFinished();
    });
  };

  const commit = async (itemId: string, transcript: string) => {
    if (completedRef.current.has(itemId)) return;
    completedRef.current.add(itemId);
    const text = transcript.trim();
    const turnSpeaker = itemSpeakersRef.current.get(itemId) || speakerRef.current;
    itemSpeakersRef.current.delete(itemId);
    itemTextRef.current.delete(itemId);
    setPartial((current) => current?.itemId === itemId ? null : current);
    if (!text) return;
    try {
      if (callbacksRef.current.onTranscript) {
        const payload = await callbacksRef.current.onTranscript(text, itemId, turnSpeaker);
        callbacksRef.current.onCommitted(payload);
        return;
      }
      const response = await fetch(endpointRef.current.replace(/\/realtime$/, "/transcripts"), {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ itemId, speakerId: turnSpeaker, text }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(apiErrorText(payload, response.status, currentLanguage()));
      callbacksRef.current.onCommitted(payload as T);
    } catch (error) {
      callbacksRef.current.onError((error as Error).message);
    }
  };

  const handleEvent = (event: MessageEvent<string>) => {
    try {
      const data = JSON.parse(event.data);
      const itemId = String(data.item_id || "");
      if (completedRef.current.has(itemId)) return;
      if (data.type === "input_audio_buffer.speech_started" && itemId) {
        callbacksRef.current.onSpeechStarted?.(itemId, speakerRef.current);
        itemSpeakersRef.current.set(itemId, speakerRef.current);
        itemTextRef.current.set(itemId, "");
        setPartial({ itemId, speakerId: speakerRef.current, text: "" });
      }
      if (data.type === "input_audio_buffer.speech_stopped" && itemId) {
        const speaker = itemSpeakersRef.current.get(itemId);
        if (speaker) callbacksRef.current.onSpeechStopped?.(itemId, speaker);
      }
      if (data.type === "conversation.item.input_audio_transcription.delta" && itemId) {
        const text = `${itemTextRef.current.get(itemId) || ""}${data.delta || ""}`;
        itemTextRef.current.set(itemId, text);
        const turnSpeaker = itemSpeakersRef.current.get(itemId) || speakerRef.current;
        itemSpeakersRef.current.set(itemId, turnSpeaker);
        setPartial({ itemId, speakerId: turnSpeaker, text });
      }
      if (data.type === "conversation.item.input_audio_transcription.completed" && itemId) {
        void commit(itemId, String(data.transcript || itemTextRef.current.get(itemId) || ""));
        checkFinished();
      }
      if (data.type === "conversation.item.input_audio_transcription.failed" && itemId && finishRef.current) {
        void commit(itemId, itemTextRef.current.get(itemId) || "");
        checkFinished();
      }
      if (getMicrophone && (data.type === "error" || data.type === "session.closed")) {
        if (data.type === "session.closed" || fatalRealtimeError(data)) { stop(); onError(data.error?.code || "voice_session_ended"); }
      } else if (data.type === "error") onError(data.error?.message || "实时语音连接发生错误。");
    } catch {
      onError("实时语音返回了无法识别的数据。");
    }
  };

  const start = async (endpointOverride = endpoint) => {
    if (connecting || listening) return;
    if (!endpointOverride) return;
    endpointRef.current = endpointOverride;
    const generation = ++generationRef.current;
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
      onError("当前浏览器不支持实时语音，请继续使用文字。");
      return;
    }
    setConnecting(true);
    let microphoneReady = false;
    try {
      let permissionTimedOut = false;
      const microphone = (getMicrophone ? getMicrophone() : navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })).then((stream) => {
        if (permissionTimedOut || generation !== generationRef.current) { stream.getTracks().forEach((track) => track.stop()); throw new Error("麦克风授权已超时，请重新点击并允许访问。"); }
        return stream;
      });
      const stream = await Promise.race<MediaStream>([
        microphone,
        new Promise((_, reject) => window.setTimeout(() => { permissionTimedOut = true; reject(new Error("麦克风授权已超时，请重新点击并允许访问。")); }, 12_000)),
      ]);
      microphoneReady = true;
      streamRef.current = stream;
      const peer = new RTCPeerConnection();
      const channel = peer.createDataChannel("oai-events");
      stream.getAudioTracks().forEach((track) => peer.addTrack(track, stream));
      channel.onmessage = (event) => { if (generation === generationRef.current) handleEvent(event); };
      channel.onopen = () => { if (generation !== generationRef.current) return; if (connectionTimerRef.current !== null) window.clearTimeout(connectionTimerRef.current); connectionTimerRef.current = null; setConnecting(false); setListening(true); };
      const lost = () => { if (generation === generationRef.current) { stop(); if (getMicrophone) onError("voice_connection_uncertain"); } };
      channel.onclose = lost;
      peer.onconnectionstatechange = () => {
        if (["failed", "closed", "disconnected"].includes(peer.connectionState)) lost();
      };
      peerRef.current = peer;
      channelRef.current = channel;
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (generation !== generationRef.current) return;
      const response = await fetch(endpointOverride, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/sdp" }, body: offer.sdp || "" });
      const answer = await response.text();
      if (generation !== generationRef.current) return;
      if (!response.ok) {
        let message = "实时语音暂时不可用。";
        try { message = JSON.parse(answer).error || message; } catch { /* keep generic copy */ }
        throw new Error(message);
      }
      await peer.setRemoteDescription({ type: "answer", sdp: answer });
      if (generation !== generationRef.current || channel.readyState === "open") return;
      connectionTimerRef.current = window.setTimeout(() => {
        if (channel.readyState !== "open") { stop(); onError("实时语音连接超时，请重试；文字输入仍可继续使用。"); }
      }, 12_000);
    } catch (error) {
      if (generation !== generationRef.current) return;
      stop();
      onError((error as Error).message || "没有获得麦克风权限，仍可使用文字。", microphoneReady ? "connection" : "microphone");
    }
  };

  const setMuted = (muted: boolean) => streamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
  return { listening, connecting, partial, start, finish, stop, setMuted };
}
