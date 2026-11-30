type Flow = "register" | "login" | "first_use" | "private_reply" | "oauth";
type Phase = "start" | "accepted" | "waiting_for_user" | "visible" | "cancelled" | "failed";
type ErrorCode = "network" | "back_end" | "rate_limited" | "not_rendered" | "not_accepted";
export type Operation = ReturnType<typeof startOperation>;

const endpoint = "/api/app-metrics/operation";
const version: string = import.meta.env.VITE_WEB_COMMIT || "local";
const maxDuration = 900_000;
const accountResult = ".first-run-screen, [data-testid=ai-consent], [data-testid=conversation-input], .settings-screen";

export function startOperation(flow: Flow, resumed?: { taskId: string; startAt: number }) {
  const taskId = resumed?.taskId || crypto.randomUUID();
  const startAt = resumed?.startAt || Date.now();
  const report = (phase: Phase, errorType?: ErrorCode) => {
    if (version === "local") return;
    const body = JSON.stringify({ version, step: `${flow}.${phase}`, taskId, elapsedMs: Math.max(0, Math.min(maxDuration, Date.now() - startAt)), ...(errorType ? { errorType } : {}) });
    void fetch(endpoint, { method: "POST", credentials: "omit", keepalive: true, headers: { "content-type": "application/json" }, body }).catch(() => {});
  };
  if (!resumed) report("start");
  const span = {
    taskId, startAt, report,
    failure(error: unknown) {
      const status = (error as { status?: number } | null)?.status;
      report("failed", status === 429 ? "rate_limited" : Number(status) >= 500 ? "back_end" : status ? "not_accepted" : "network");
    },
    afterRender(selector: string, waitMs = 5_000) {
      const until = performance.now() + waitMs;
      const tick = () => {
        if (document.hidden) { report("cancelled"); return; }
        if (document.querySelector(selector)?.getClientRects().length) { report("visible"); return; }
        if (performance.now() >= until) { report("failed", "not_rendered"); return; }
        window.setTimeout(tick, 150);
      };
      window.setTimeout(tick, 0);
    },
  };
  return { ...span, accountVisible: () => span.afterRender(accountResult) };
}

const oauthKey = "ourever:operation:oauth";

export function rememberOAuth(op: Operation) {
  try { sessionStorage.setItem(oauthKey, JSON.stringify({ taskId: op.taskId, startAt: op.startAt })); } catch { /* Telemetry is optional. */ }
}

export function resumeOAuth() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(oauthKey) || "null");
    sessionStorage.removeItem(oauthKey);
    const age = Date.now() - saved?.startAt;
    if (typeof saved?.taskId === "string" && age >= 0 && age <= maxDuration) return startOperation("oauth", saved);
  } catch { /* Telemetry is optional. */ }
  return null;
}

export function beginOAuth() {
  const span = startOperation("oauth");
  rememberOAuth(span);
  return { ...span, clear: resumeOAuth };
}
