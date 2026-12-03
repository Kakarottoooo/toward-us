import { useEffect, useRef, useState, type RefObject } from "react";
import { jsonBody, relationshipApi } from "../relationship/api";
import { relationshipEvents } from "../relationship/events";
import { FACE_PATH, faceEvent, type FaceCall } from "./faceSession";

export type PeerState = "off" | "connecting" | "connected" | "reconnecting" | "failed";

function gather(peer: RTCPeerConnection) {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => { window.clearTimeout(timer); peer.removeEventListener("icegatheringstatechange", ready); resolve(); };
    const ready = () => { if (peer.iceGatheringState === "complete") finish(); };
    const timer = window.setTimeout(finish, 4_000);
    peer.addEventListener("icegatheringstatechange", ready);
    ready();
  });
}

export function useFaceMicrophone(allowed: boolean) {
  const stream = useRef<MediaStream | null>(null);
  const pending = useRef<Promise<MediaStream> | null>(null);
  const generation = useRef(0);
  const enabled = useRef(allowed); enabled.current = allowed;
  const get = () => {
    if (!enabled.current || !navigator.mediaDevices?.getUserMedia) return Promise.reject(new Error("microphone_denied"));
    if (stream.current) return Promise.resolve(stream.current);
    if (pending.current) return pending.current;
    const epoch = generation.current;
    const request = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then((media) => {
      if (epoch !== generation.current || !enabled.current) { media.getTracks().forEach((track) => track.stop()); throw new Error("microphone_stopped"); }
      stream.current = media;
      return media;
    }).finally(() => { if (pending.current === request) pending.current = null; });
    pending.current = request;
    return request;
  };
  const stop = () => {
    generation.current += 1; pending.current = null;
    stream.current?.getTracks().forEach((track) => track.stop()); stream.current = null;
  };
  useEffect(() => { if (!allowed) stop(); return stop; }, [allowed]);
  return { get, stream };
}

export function useFacePeer({ call, userId, audio, microphone, allowed, onSignalLost, onMicrophoneError, onPlaybackError }: {
  call: FaceCall; userId: string; audio: RefObject<HTMLAudioElement | null>;
  microphone: () => Promise<MediaStream>; allowed: boolean;
  onSignalLost: () => void; onMicrophoneError: () => void; onPlaybackError: () => void;
}) {
  const [status, setStatus] = useState<PeerState>("off");
  const [attempt, setAttempt] = useState(0);
  const callbacks = useRef({ microphone, onSignalLost, onMicrophoneError, onPlaybackError });
  callbacks.current = { microphone, onSignalLost, onMicrophoneError, onPlaybackError };

  useEffect(() => {
    if (call.mode !== "two") { setStatus("off"); return; }
    const host = call.hostId === userId, epoch = call.peerEpoch;
    const output = audio.current;
    const path = `${FACE_PATH}/${call.id}/signal`;
    let closed = false, applying = false, remoteSet = false, peer: RTCPeerConnection | null = null;
    let reconnect = 0;
    const events = relationshipEvents();
    setStatus(epoch ? "reconnecting" : "connecting");
    const retryLater = () => {
      if (closed || reconnect) return;
      setStatus("reconnecting");
      reconnect = window.setTimeout(() => { if (!closed && peer?.connectionState !== "connected" && host) callbacks.current.onSignalLost(); }, 1500);
    };
    const timeout = window.setTimeout(() => { if (!closed && peer?.connectionState !== "connected") setStatus("failed"); }, 30_000);
    const send = async (kind: "offer" | "answer", connection: RTCPeerConnection) => {
      const description = kind === "offer" ? await connection.createOffer() : await connection.createAnswer();
      await connection.setLocalDescription(description);
      await gather(connection);
      if (!closed) await relationshipApi(path, jsonBody({ epoch, type: kind, sdp: connection.localDescription?.sdp }));
    };
    const read = async () => {
      if (closed || !peer || applying || remoteSet || (host && !peer.localDescription)) return;
      applying = true;
      try {
        const result = await relationshipApi<{ epoch: number; signal: RTCSessionDescriptionInit | null }>(path);
        if (closed || result.epoch !== epoch || !result.signal) return;
        await peer.setRemoteDescription(result.signal);
        remoteSet = true;
        if (!host) await send("answer", peer);
      } catch { if (!closed) retryLater(); }
      finally { applying = false; }
    };
    const check = () => { void read(); };
    events.addEventListener("relationship", (event) => { const detail = faceEvent(event); if (detail?.eventType === "face.signal" && detail.objectId === call.id) check(); });
    events.addEventListener("ready", check);
    const poll = window.setInterval(check, 2_000);
    const open = async () => {
      if (typeof RTCPeerConnection === "undefined") { setStatus("failed"); return; }
      peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      const connection = peer;
      // The transceiver also receives audio with the mic off. One sender is reused across pause and resume.
      connection.addTransceiver("audio", { direction: "sendrecv" });
      connection.ontrack = (event) => {
        if (closed || !output) return;
        output.srcObject = event.streams[0] || new MediaStream([event.track]);
        void output.play().catch(() => { if (!closed) callbacks.current.onPlaybackError(); });
      };
      connection.onconnectionstatechange = () => {
        if (closed) return;
        if (connection.connectionState === "connected") { window.clearTimeout(reconnect); reconnect = 0; setStatus("connected"); }
        if (["disconnected", "failed"].includes(connection.connectionState)) retryLater();
      };
      control.current = connection.getTransceivers()[0].sender;
      if (allowed) {
        try { const stream = await callbacks.current.microphone(); if (!closed) await control.current?.replaceTrack(stream.getAudioTracks()[0]); }
        catch { if (!closed) callbacks.current.onMicrophoneError(); }
      }
      if (closed) return;
      if (host) await send("offer", connection);
      await read();
    };
    void open().catch(() => { if (!closed) retryLater(); });
    return () => {
      closed = true; events.close(); window.clearInterval(poll); window.clearTimeout(timeout); window.clearTimeout(reconnect);
      control.current = null; peer?.close(); if (output) output.srcObject = null;
    };
  }, [call.id, call.mode, call.peerEpoch, call.hostId, userId, attempt]);

  const control = useRef<RTCRtpSender | null>(null);
  useEffect(() => {
    const sender = control.current;
    if (!sender) return;
    let current = true;
    if (!allowed) void sender.replaceTrack(null).catch(() => {});
    else void callbacks.current.microphone().then((media) => { if (current) return sender.replaceTrack(media.getAudioTracks()[0]); }).catch(() => { if (current) callbacks.current.onMicrophoneError(); });
    return () => { current = false; };
  }, [allowed, call.peerEpoch, attempt]);
  return { status, restart: () => setAttempt((value) => value + 1) };
}
