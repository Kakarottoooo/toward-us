import { useEffect, useRef, useState } from "react";

// The phone's own speech recognition (Web Speech API), used when the realtime voice service is unavailable.
type Recognition = { lang: string; continuous: boolean; interimResults: boolean; start: () => void; stop: () => void; abort: () => void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null; onend: (() => void) | null };
const constructor = () => (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition
  || (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;

export const browserSpeechAvailable = () => typeof window !== "undefined" && Boolean(constructor());

export function useBrowserSpeech({ lang, onTranscript, onError, discardOnStop = false }: { lang: string; onTranscript: (text: string, itemId: string) => unknown; onError: (message: string) => void; discardOnStop?: boolean }) {
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState("");
  const recognition = useRef<Recognition | null>(null);
  const wanted = useRef(false);
  const finishing = useRef<{ resolve: () => void; timeout: number } | null>(null);
  const settleFinish = () => {
    const finish = finishing.current;
    if (!finish) return;
    finishing.current = null;
    window.clearTimeout(finish.timeout);
    finish.resolve();
  };
  const callbacks = useRef({ onTranscript, onError }); callbacks.current = { onTranscript, onError };

  const stop = () => {
    wanted.current = false;
    const instance = recognition.current;
    recognition.current = null;
    try { if (discardOnStop) instance?.abort(); else instance?.stop(); } catch { /* Already stopped. */ }
    settleFinish();
    setListening(false);
    setPartial("");
  };
  const finish = () => {
    const instance = recognition.current;
    if (!instance) return Promise.resolve();
    wanted.current = false;
    return new Promise<void>((resolve) => {
      finishing.current = { resolve, timeout: window.setTimeout(stop, 2500) };
      try { instance.stop(); } catch { stop(); }
    });
  };
  const start = () => {
    const Speech = constructor(); if (!Speech) { callbacks.current.onError("Speech recognition is not available on this device."); return; }
    stop(); wanted.current = true;
    const instance = new Speech(); instance.lang = lang; instance.continuous = true; instance.interimResults = true;
    instance.onresult = (event) => {
      if (recognition.current !== instance && (discardOnStop || wanted.current || recognition.current)) return;
      let interim = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]; const text = result[0].transcript.trim();
        if (result.isFinal) { if (text) void callbacks.current.onTranscript(text, crypto.randomUUID()); } else interim += text;
      }
      if (recognition.current === instance) setPartial(interim);
    };
    instance.onerror = (event) => { if (recognition.current !== instance || ["no-speech", "aborted"].includes(event.error)) return; stop(); callbacks.current.onError(event.error === "not-allowed" ? "Allow microphone and speech recognition for Ourever in Settings." : "Voice is unavailable right now. You can still type."); };
    // Phones end a session after a pause; keep listening until the person stops.
    instance.onend = () => {
      if (recognition.current !== instance) return;
      if (wanted.current) { try { instance.start(); } catch { stop(); } return; }
      recognition.current = null;
      setListening(false); setPartial(""); settleFinish();
    };
    recognition.current = instance;
    try { instance.start(); setListening(true); } catch { stop(); callbacks.current.onError("Voice is unavailable right now. You can still type."); }
  };
  useEffect(() => () => {
    wanted.current = false;
    const instance = recognition.current;
    recognition.current = null;
    try { instance?.abort(); } catch { /* Gone. */ }
    settleFinish();
  }, []);
  return { listening, partial, start, finish, stop };
}
