import { useEffect, useState } from "react";
import { useKeyboard } from "../../mobile";
import type { Language } from "../../i18n";
import { FaceInvitation } from "./FaceToFace";
import { faceProblem, useFaceSession, type FaceSession } from "./faceSession";

export function FaceArrival({ userId, language, onJoined, onSession }: {
  userId: string; language: Language; onJoined: (id: string) => void; onSession: (session: FaceSession | null) => void;
}) {
  const face = useFaceSession(language), keyboard = useKeyboard();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
  const incoming = face.call?.status === "ringing" && face.call.inviterId !== userId ? face.call : null;
  const ringingId = incoming?.id;
  useEffect(() => { onSession(face); }, [face, onSession]);
  useEffect(() => () => onSession(null), [onSession]);
  useEffect(() => { if (ringingId) navigator.vibrate?.(180); }, [ringingId]);
  if (!incoming) return null;

  const answer = async (action: string) => {
    if (busy) return;
    keyboard.hide(); setBusy(true); setFailure(null);
    try {
      const next = await face.act(incoming.id, action);
      if (action === "join" && next?.status === "active") onJoined(next.id);
    } catch (error) { setFailure({ id: incoming.id, message: faceProblem(language, error) }); }
    finally { setBusy(false); }
  };
  return <div className="incoming-face">
    <FaceInvitation call={incoming} language={language} userId={userId} busy={busy} problem={failure?.id === incoming.id ? failure.message : ""} onAction={(action) => void answer(action)} />
  </div>;
}
