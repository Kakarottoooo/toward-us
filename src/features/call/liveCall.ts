// A live voice call with Ourever over WebRTC. Speech and actions stay separate: captions never authorize anything; requests
// Ourever delegates run on the server like typed ones, and their results are spoken back. Ported from 人脉's voice-call.js.
export type CallState = "idle" | "connecting" | "connected" | "ending" | "ended";
export type CaptionRow = { id: string; role: "user" | "agent"; text: string; start: number; end: number; conversationId?: string; messageId?: string };
type ProviderEvent = { type: string; item_id?: string; transcript?: string; event_id?: string; delta?: string; start_ms?: number; end_ms?: number; delegation?: { id?: string; target?: string }; error?: { code?: string | null; type?: string; event_id?: string | null } };
const FATAL_REALTIME_ERRORS = new Set([
  "session_closed", "session_expired", "session_timeout", "session_not_found", "session_invalidated",
  "authentication_error", "invalid_api_key", "invalid_auth", "invalid_authentication", "unauthorized",
  "insufficient_quota", "quota_exceeded", "credit_balance_exhausted", "billing_hard_limit_reached",
]);

export function fatalRealtimeError(event: ProviderEvent) {
  const { code, type } = event.error || {};
  const fatal = [code, type].find((value) => value && FATAL_REALTIME_ERRORS.has(value));
  // Only log the protocol code. Messages may include user content or provider account details.
  console.warn("Realtime voice event", event.type, /^[a-z_]{1,64}$/.test(code || "") ? code : "unknown");
  return fatal || null;
}
type Options = {
  reviewed?: boolean; language?: string;
  start: (body: { sdp: string; requestId: string }) => Promise<{ id: string; sdp: string; secondsLeft: number }>;
  post: (path: string, body: unknown) => Promise<{ reply?: string; spoken?: string; conversationId?: string; messageId?: string }>;
  onState: (state: CallState, detail: string) => void;
  onCaptions: (rows: CaptionRow[]) => void;
  onTask: (pending: number) => void;
  onEnd: (rows: CaptionRow[]) => void;
  face?: {
    speaker: () => string;
    speaking: (speakerId: string, started: boolean) => void;
    playback: (playing: boolean) => void;
    label: (speakerId: string) => string;
    caption: (id: string, speakerId: string | null, text: string) => void;
  };
};

/** Caption pieces from the provider, merged into rows per speaker when the gap is short. */
export class Transcript {
  private parts: Array<{ role: "user" | "agent"; text: string; start: number; end: number; sequence: number }> = [];
  private seen = new Set<string>(); private sequence = 0; lastInputAt = 0;
  add(event: ProviderEvent) {
    const role = event.type === "session.input_transcript.delta" ? "user" : event.type === "session.output_transcript.delta" ? "agent" : null;
    if (!role || typeof event.delta !== "string" || !Number.isFinite(event.start_ms) || !Number.isFinite(event.end_ms) || event.start_ms! < 0 || event.end_ms! < event.start_ms! || this.parts.length >= 20000) return false;
    if (event.event_id) { if (this.seen.has(event.event_id)) return false; this.seen.add(event.event_id); }
    this.parts.push({ role, text: event.delta, start: event.start_ms!, end: event.end_ms!, sequence: this.sequence++ });
    if (role === "user") this.lastInputAt = Date.now();
    return true;
  }
  rows(): CaptionRow[] {
    const groups: CaptionRow[] = [], last: Partial<Record<"user" | "agent", CaptionRow>> = {};
    for (const part of [...this.parts].sort((a, b) => a.start - b.start || a.sequence - b.sequence)) {
      let row = last[part.role];
      if (!row || part.start - row.end > 1500) { row = { id: `speech-${part.sequence}`, role: part.role, text: "", start: part.start, end: part.end }; last[part.role] = row; groups.push(row); }
      row.text += part.text; row.end = Math.max(row.end, part.end);
    }
    return groups;
  }
  /** The latest thing people said after `after`, which is what a delegation is about. */
  request(after: number) {
    const latest = this.rows().filter((row) => row.role === "user" && row.end > after).pop();
    return latest ? { text: latest.text.trim().slice(-4000), end: latest.end } : null;
  }
}

export class LiveCall {
  transcript = new Transcript(); state: CallState = "idle"; id = ""; muted = false; speakerMuted = false;
  private closed = false; private pc: RTCPeerConnection | null = null; private channel: RTCDataChannel | null = null; private stream: MediaStream | null = null;
  private reviewedRows: CaptionRow[] = [];
  private audio = new Audio(); private delegations = new Set<string>(); private queue: Promise<void> = Promise.resolve(); private lastUserEnd = -1; private pending = 0;
  private timers: number[] = []; private resolveClosed: (() => void) | null = null;
  private speakers = new Map<string, string>();
  private responding = false;
  private needsResponse = false;
  private responseRequest = "";
  constructor(private options: Options) { this.audio.autoplay = true; this.audio.setAttribute("playsinline", ""); }
  private update(state: CallState, detail = "") { this.state = state; this.options.onState(state, detail); }
  private send(event: object) {
    if (this.channel?.readyState !== "open") return false;
    try { this.channel.send(JSON.stringify(event)); return true; } catch { return false; }
  }
  private later(ms: number, run: () => void) { this.timers.push(window.setTimeout(run, ms)); }

  async start() {
    this.update("connecting");
    this.later(45000, () => { if (!this.closed && this.state === "connecting") void this.end("connection_lost"); });
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
      if (this.closed) { this.release(); return; }
      if (this.muted) this.stream.getAudioTracks().forEach((track) => { track.enabled = false; });
      const pc = this.pc = new RTCPeerConnection();
      this.stream.getTracks().forEach((track) => pc.addTrack(track, this.stream!));
      pc.ontrack = (event) => { if (this.closed || this.options.reviewed) return; this.audio.srcObject = event.streams[0] || new MediaStream([event.track]); this.audio.play().catch(() => { this.speakerMuted = true; this.audio.muted = true; if (!this.closed) this.options.onState(this.state, "playback_blocked"); }); };
      pc.onconnectionstatechange = () => {
        if (this.closed) return;
        if (pc.connectionState === "failed" || pc.connectionState === "closed") void this.end("connection_lost");
        if (pc.connectionState === "disconnected") this.later(5000, () => { if (!this.closed && pc.connectionState === "disconnected") void this.end("connection_lost"); });
      };
      const channel = this.channel = pc.createDataChannel("oai-events");
      channel.onopen = () => { if ((this.options.reviewed || this.options.face) && !this.closed) this.update("connected"); };
      channel.onmessage = (event) => { try { this.event(JSON.parse(event.data)); } catch { /* Ignore malformed provider events. */ } };
      channel.onclose = () => { if (!this.closed) void this.end("connection_lost"); };
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === "complete") return resolve();
        const timeout = window.setTimeout(resolve, 3000);
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === "complete") { clearTimeout(timeout); resolve(); } };
      });
      if (this.closed) return;
      const session = await this.options.start({ sdp: pc.localDescription!.sdp, requestId: crypto.randomUUID().replace(/-/g, "") });
      this.id = session.id;
      if (this.closed) { if (!this.options.face) await this.options.post("/api/voice/close", { id: this.id }).catch(() => {}); return; }
      this.later(session.secondsLeft * 1000, () => void this.end("time_limit"));
      await pc.setRemoteDescription({ type: "answer", sdp: session.sdp });
      this.later(20000, () => { if (this.state === "connecting") void this.end("connection_lost"); });
    } catch (error) {
      if (!this.closed) await this.end((error as Error).name === "NotAllowedError" ? "microphone_denied" : (error as Error).message || "connection_lost");
    }
  }

  private event(event: ProviderEvent) {
    if (event.type === "session.closed") { this.resolveClosed?.(); if (!this.closed) void this.end("ended"); return; }
    if (this.closed) return;
    if (event.type === "error" || event.type === "conversation.item.input_audio_transcription.failed") {
      const fatal = fatalRealtimeError(event);
      if (fatal) void this.end(fatal);
      else if (event.error?.event_id === this.responseRequest && event.error?.code !== "conversation_already_has_active_response") {
        this.responding = false; this.responseRequest = ""; this.options.onTask(0);
        this.faceRespond();
      }
      if (event.item_id) this.speakers.delete(event.item_id);
      return;
    }
    if (this.options.face) {
      const id = event.item_id;
      if (event.type === "input_audio_buffer.speech_started" && id) {
        const speaker = this.options.face.speaker();
        this.speakers.set(id, speaker);
        this.options.face.speaking(speaker, true);
      }
      if (event.type === "conversation.item.input_audio_transcription.completed" && id) {
        const speaker = this.speakers.get(id);
        this.speakers.delete(id);
        if (speaker && event.transcript?.trim()) {
          this.options.face.caption(id, speaker, event.transcript);
          this.faceText(speaker, event.transcript, id);
        }
      }
      if (event.type === "input_audio_buffer.speech_stopped" && id) {
        const speaker = this.speakers.get(id);
        if (speaker) this.options.face.speaking(speaker, false);
      }
      if (event.type === "output_audio_buffer.started") this.options.face.playback(true);
      if (event.type === "output_audio_buffer.stopped" || event.type === "output_audio_buffer.cleared") this.options.face.playback(false);
      if (event.type === "response.output_audio_transcript.done" && id && event.transcript?.trim()) this.options.face.caption(id, null, event.transcript);
      if (event.type === "response.done") { this.responding = false; this.responseRequest = ""; this.options.onTask(0); this.faceRespond(); }
      return;
    }
    if (this.options.reviewed) {
      if (event.type === "conversation.item.input_audio_transcription.completed" && event.item_id && event.transcript?.trim()) this.reviewTurn(event.item_id, event.transcript.trim());
      return;
    }
    if (event.type === "session.started") this.update("connected");
    if (this.transcript.add(event)) this.options.onCaptions(this.transcript.rows());
    const id = event.delegation?.id;
    if (event.type !== "session.delegation.created" || event.delegation?.target !== "client" || !id || this.delegations.has(id)) return;
    this.delegations.add(id); this.pending += 1; this.options.onTask(this.pending);
    this.queue = this.queue.then(async () => {
      // A delegation can arrive before the last words; wait for speech to settle, at most 15 seconds.
      const deadline = Date.now() + 15000;
      do { await new Promise((resolve) => setTimeout(resolve, 200)); } while (!this.closed && Date.now() - this.transcript.lastInputAt < 800 && Date.now() < deadline);
      if (this.closed) return;
      const request = this.transcript.request(this.lastUserEnd);
      const reply = (content: string) => this.send({ type: "session.commentary.append", event_id: crypto.randomUUID(), delegation_id: id, content });
      if (!request) { reply("The backend did not receive a complete request. Ask them to say it again; nothing was done."); return; }
      this.lastUserEnd = request.end;
      try { const result = await this.options.post("/api/voice/turn", { id: this.id, turnId: id, text: request.text }); if (!this.closed) reply(String(result.spoken || result.reply || "Done.").slice(0, 450)); }
      catch { if (!this.closed) reply("The backend did not return a confirmed result. Say it is not confirmed; do not claim success or repeat the action. They can check in the app."); }
    }).catch(() => {}).finally(() => { this.pending -= 1; this.options.onTask(this.pending); });
  }

  faceText(speaker: string, text: string, audioItem?: string) {
    if (!this.options.face || this.channel?.readyState !== "open") return false;
    if (audioItem) this.send({ type: "conversation.item.delete", item_id: audioItem });
    if (!this.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: `[${this.options.face.label(speaker)}] ${text}` }] } })) return false;
    this.needsResponse = true;
    this.faceRespond();
    return true;
  }
  private faceRespond() {
    if (!this.needsResponse || this.responding) return;
    const eventId = crypto.randomUUID();
    if (!this.send({ type: "response.create", event_id: eventId })) return;
    this.needsResponse = false; this.responding = true; this.responseRequest = eventId;
    this.options.onTask(1);
  }

  // The native app receives only microphone transcripts over WebRTC. Only an accepted server reply is displayed or spoken.
  private reviewTurn(id: string, text: string) {
    if (this.delegations.has(id)) return;
    this.delegations.add(id);
    this.options.onTask(++this.pending);
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      const { reply, spoken, conversationId, messageId } = await this.options.post("/api/voice/turn", { id: this.id, turnId: id, text });
      if (this.closed) return;
      const at = Date.now();
      this.reviewedRows.push({ id, role: "user", text, start: at, end: at });
      if (reply) this.reviewedRows.push({ id: id + "-reply", role: "agent", text: reply, start: at, end: at, conversationId, messageId });
      this.options.onCaptions([...this.reviewedRows]);
      if (spoken && !this.speakerMuted && window.speechSynthesis) {
        const speech = new SpeechSynthesisUtterance(spoken);
        speech.lang = this.options.language === "zh" ? "zh-CN" : this.options.language || "en";
        window.speechSynthesis.speak(speech);
      }
    }).catch((error) => { if (!this.closed) void this.end((error as Error).message || "connection_lost"); })
      .finally(() => this.options.onTask(--this.pending));
  }

  mute() {
    this.muted = !this.muted;
    this.stream?.getAudioTracks().forEach((track) => { track.enabled = !this.muted; });
    if (!this.options.reviewed && !this.options.face) this.send({ type: this.muted ? "session.input_audio.mute" : "session.input_audio.unmute", event_id: crypto.randomUUID() });
    return this.muted;
  }
  speaker() {
    this.speakerMuted = !this.speakerMuted; this.audio.muted = this.speakerMuted;
    if (this.options.reviewed) { if (this.speakerMuted) window.speechSynthesis?.cancel(); return this.speakerMuted; }
    if (!this.speakerMuted) this.audio.play().catch(() => { this.speakerMuted = true; this.audio.muted = true; this.options.onState(this.state, "playback_blocked"); });
    return this.speakerMuted;
  }
  private release() {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.stream?.getTracks().forEach((track) => track.stop());
    this.audio.pause(); this.audio.srcObject = null; this.pc?.close();
  }
  async end(reason = "ended") {
    if (this.closed) return;
    if (this.options.face) { this.closed = true; this.release(); this.update("ended", reason); return; }
    this.closed = true; this.update("ending", reason);
    this.stream?.getTracks().forEach((track) => track.stop()); this.audio.pause();
    const closed = new Promise<void>((resolve) => { this.resolveClosed = resolve; });
    if (this.options.reviewed) { window.speechSynthesis?.cancel(); this.pc?.close(); }
    else this.send({ type: "session.close", event_id: crypto.randomUUID() });
    if (this.id) await this.options.post("/api/voice/close", { id: this.id }).catch(() => { reason = "close_uncertain"; });
    if (!this.options.reviewed && (this.id || this.channel?.readyState === "open")) await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 1200))]);
    this.release(); this.update("ended", reason);
    this.options.onEnd(this.options.reviewed ? this.reviewedRows : this.transcript.rows());
  }
}
