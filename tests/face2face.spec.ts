import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

const CJK = /\p{Script=Han}/u;
const PASSWORD = "only-for-offline-test-2026";
type Language = "zh" | "en" | "es";

async function post(request: APIRequestContext, path: string, data: unknown) {
  const response = await request.post(path, { data });
  expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
  return response.json();
}

async function couple(browser: Browser, url: string, languages: [Language, Language], width = 375) {
  const suffix = crypto.randomUUID();
  const partners = await Promise.all(languages.map(async (language, index) => {
    const context = await browser.newContext({ baseURL: url, viewport: { width, height: 812 }, permissions: ["microphone"] });
    await context.route(/https?:\/\//, (route) => route.request().url().startsWith(`${url}/`) ? route.continue() : route.abort());
    await context.addInitScript((lang) => {
      localStorage.setItem("toward-us:onboarded", "1");
      localStorage.setItem("toward-us.language", lang);
      // Local ICE only. The peer connection and app's authenticated SDP exchange still run against the real UI and server.
      const NativePeer = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends NativePeer {
        constructor(configuration?: RTCConfiguration) { super({ ...configuration, iceServers: [] }); }
      };
    }, language);
    await post(context.request, "/api/auth/register", { name: index ? "Blair" : "Alex", language, email: `${index}-${suffix}@example.invalid`, password: PASSWORD, aiConsent: true, adultConfirmed: true });
    return context;
  }));
  const invite = await post(partners[0].request, "/api/partner/invitations", {});
  await post(partners[1].request, "/api/partner/accept", { code: invite.pairing.invitation.code });
  const pages = await Promise.all(partners.map(async (context) => {
    const page = await context.newPage();
    await page.goto("/?channel=us");
    await page.getByTestId("ai-consent-agree").click();
    await expect(page.getByTestId("start-call")).toBeVisible();
    return page;
  }));
  return { a: pages[0], b: pages[1], close: () => Promise.all(partners.map((context) => context.close())) };
}

async function start(page: Page, mode: "same" | "two") {
  await page.getByTestId("start-call").click();
  await expect(page.getByTestId("face-mode")).toBeVisible();
  await page.getByTestId("face-choose-mode").click();
  await page.getByTestId(`face-${mode}`).click();
}

async function say(page: Page, text: string) {
  await page.getByTestId("face-text").fill(text);
  await page.getByTestId("face-send").click();
  await expect(page.getByTestId("face-text")).toHaveValue("");
}

async function controlRealtime(page: Page, automatic = true) {
  await page.evaluate((automatic) => {
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      channel: RTCDataChannel | undefined;
      opening: (() => void) | undefined;
      async setRemoteDescription(description: RTCSessionDescriptionInit) {
        if (!this.channel) return super.setRemoteDescription(description);
        document.documentElement.dataset.providerReady = "true";
        if (automatic) this.opening?.();
      }
      createDataChannel(label: string) {
        const channel = this.channel = super.createDataChannel(label);
        let state = "connecting";
        Object.defineProperty(channel, "readyState", { get: () => state });
        channel.send = (payload) => {
          if (state !== "open") throw new Error("channel closed");
          const message = JSON.parse(String(payload));
          document.documentElement.dataset.lastProviderEvent = message.type;
          if (message.type === "conversation.item.create") document.documentElement.dataset.lastSpeakerLabel = message.item.content[0].text;
        };
        this.opening = () => { state = "open"; channel.onopen?.call(channel, new Event("open")); };
        document.addEventListener("fixture-provider-open", this.opening);
        document.addEventListener("fixture-provider-close", () => { state = "closed"; channel.onclose?.call(channel, new Event("close")); });
        document.addEventListener("fixture-provider-event", (event) => channel.onmessage?.call(channel, new MessageEvent("message", { data: JSON.stringify((event as CustomEvent).detail) })));
        return channel;
      }
    };
  }, automatic);
}

async function providerEvent(page: Page, detail: Record<string, unknown>) {
  await page.evaluate((detail) => document.dispatchEvent(new CustomEvent("fixture-provider-event", { detail })), detail);
}

test("375 px Chinese shared phone: label at speech start, draft, captions, and undo", async ({ browser, baseURL }) => {
  const { a, b, close } = await couple(browser, baseURL!, ["zh", "zh"]);
  try {
    // Stand in for the model's data channel. Invites, persistence and every user action still use the real app.
    await controlRealtime(a);
    await start(a, "same");
    await expect(a.getByTestId("face-live")).toBeVisible();
    await expect(a.getByTestId("face-connection")).toHaveText("已连接");
    await expect(a.getByTestId("face-speaker")).toHaveCount(2);
    expect((await a.getByTestId("face-mute").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await a.getByTestId("face-mute").click();
    await expect(a.getByTestId("face-mute")).toHaveAttribute("aria-pressed", "true");
    await a.getByTestId("face-speaker-toggle").click();
    await expect(a.getByTestId("face-speaker-toggle")).toHaveAttribute("aria-pressed", "true");
    await providerEvent(a, { type: "input_audio_buffer.speech_started", item_id: "first-turn" });
    await a.getByTestId("face-speaker").filter({ hasText: "Blair" }).click();
    await providerEvent(a, { type: "conversation.item.input_audio_transcription.completed", item_id: "first-turn", transcript: "我希望早点知道谁负责洗碗" });
    await expect(a.locator("html")).toHaveAttribute("data-last-speaker-label", "[Alex] 我希望早点知道谁负责洗碗");
    await expect(a.locator("html")).toHaveAttribute("data-last-provider-event", /response.create/);
    await expect(a.getByTestId("face-captions").locator("li").filter({ hasText: "我希望早点知道谁负责洗碗" })).toContainText("Alex");
    await say(a, "我希望晚饭后先休息十分钟");
    await a.getByTestId("face-end").click();
    await expect(b.getByText("TA 结束了通话。", { exact: true })).toBeVisible();
    const summary = a.getByTestId("face-summary");
    await expect(summary).toContainText("我希望早点知道谁负责洗碗");
    await expect(summary).toContainText("我希望晚饭后先休息十分钟");
    await expect(summary).toContainText("今晚晚饭时一起写下明天的家务安排");
    await a.getByTestId("face-draft-agreement").click();
    await expect(b.getByTestId("agreement-card").last()).toBeVisible();
    await expect(a.getByTestId("agreement-card").last().getByRole("button", { name: "我同意" })).toBeVisible();
    await a.getByTestId("face-view-captions").click();
    await expect(a.getByRole("slider", { name: "字幕位置" })).toBeVisible();
    await a.getByRole("slider", { name: "字幕位置" }).press("Home");
    await expect(a.getByRole("dialog").getByText("我希望早点知道谁负责洗碗")).toBeVisible();
    await a.getByTestId("face-delete").click();
    await expect(b.getByTestId("face-deleted")).toBeVisible();
    await a.getByTestId("face-undo").click();
    await expect(b.getByTestId("face-summary")).toContainText("今晚晚饭时一起写下明天的家务安排");
    await b.getByTestId("agreement-card").last().getByRole("button", { name: "我想改一下" }).click();
    const revision = a.getByTestId("agreement-card").last();
    await revision.getByText("修改约定", { exact: true }).click();
    await revision.getByRole("textbox", { name: /具体条款/ }).fill("明天早餐后分工");
    await revision.getByRole("checkbox").check();
    await revision.getByRole("button", { name: "确认草稿，提交双方批准" }).click();
    await expect(b.getByTestId("agreement-card").last()).toContainText("明天早餐后分工");
  } finally { await close(); }
});

test("375 px EN / ES separate phones: live join, peer audio, visible pause and end by the partner", async ({ browser, baseURL }) => {
  const { a, b, close } = await couple(browser, baseURL!, ["en", "es"]);
  try {
    await start(a, "two");
    await expect(b.getByTestId("face-invite").locator("header")).toHaveText("Alex");
    await expect(b.getByTestId("face-invite")).toContainText("Quiere hablarlo contigo cara a cara");
    await b.getByTestId("face-join").click();
    await expect(a.getByTestId("face-live")).toBeVisible();
    await expect(b.getByTestId("face-live")).toBeVisible();
    await expect(a.getByTestId("face-connection")).toHaveText("Connected", { timeout: 20_000 });
    await expect(b.getByTestId("face-connection")).toHaveText("Conectados");
    await a.getByTestId("face-pause-length").getByRole("button", { name: "5 min" }).click();
    await a.getByTestId("face-pause").click();
    await expect(b.getByTestId("face-countdown")).toContainText(/5:00|4:5[0-9]/);
    await expect(b.getByTestId("face-text")).toHaveCount(0);
    await b.getByTestId("face-resume").click();
    await expect(a.getByTestId("face-countdown")).toHaveCount(0);
    await say(a, "Chores before dinner");
    await expect(b.getByTestId("face-captions")).toContainText("Chores before dinner");
    await b.reload();
    await expect(b.getByTestId("face-captions")).toContainText("Chores before dinner");
    await expect(b.getByTestId("face-connection")).toHaveText("Conectados", { timeout: 20_000 });
    const visibleControls = (page: Page) => page.getByTestId("face-live").locator("button, select, header, .face-note").allInnerTexts();
    expect((await visibleControls(a)).join(" ")).not.toMatch(CJK);
    expect((await visibleControls(b)).join(" ")).not.toMatch(CJK);
    await b.getByTestId("face-end").click();
    await expect(a.getByText("Your partner ended the call.", { exact: true })).toBeVisible();
  } finally { await close(); }
});

test("375 px invitation can be declined or missed", async ({ browser, baseURL }) => {
  const { a, b, close } = await couple(browser, baseURL!, ["en", "en"]);
  try {
    await start(a, "two");
    await b.getByTestId("face-decline").click();
    await expect(a.getByText("You invited your partner to talk it through. Try another time.")).toBeVisible();
    await expect(a.getByTestId("face-invite")).toHaveCount(0);
    await start(a, "two");
    await expect(b.getByTestId("face-join")).toBeVisible();
    await expect(b.getByText("Alex invited you to talk it through. The call was missed.")).toBeVisible({ timeout: 65_000 });
    await expect(a.getByTestId("face-invite")).toHaveCount(0);
    await expect(b.getByTestId("face-invite")).toHaveCount(0);
  } finally { await close(); }
});

test("427 px Spanish shared phone: touch targets and controls remain on screen", async ({ browser, baseURL }) => {
  const { a, close } = await couple(browser, baseURL!, ["es", "es"], 427);
  try {
    await a.getByTestId("start-call").click();
    await a.getByTestId("face-choose-mode").click();
    await expect(a.getByText(/Bloquear la pantalla/)).toBeVisible();
    await a.getByTestId("face-same").click();
    await expect(a.getByRole("heading", { name: "Hablemos cara a cara" })).toBeVisible();
    await expect(a.getByTestId("face-end")).toBeInViewport();
    for (const testId of ["face-mute", "face-speaker-toggle", "face-end", "face-pause"]) {
      const bounds = (await a.getByTestId(testId).boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(427);
    }
    await a.getByTestId("face-end").click();
    await expect(a.getByTestId("face-summary")).toBeVisible();
  } finally { await close(); }
});

test("recoverable realtime errors keep the call open and queued typed text sends when the channel opens", async ({ browser, baseURL }) => {
  const { a, close } = await couple(browser, baseURL!, ["en", "en"]);
  try {
    await controlRealtime(a, false);
    await start(a, "same");
    const html = a.locator("html");
    await expect(html).toHaveAttribute("data-provider-ready", "true");
    await say(a, "I would like to finish this thought.");
    await expect(a.getByTestId("face-text-undelivered")).toBeVisible();
    await expect(html).not.toHaveAttribute("data-last-speaker-label", /.+/);
    await a.evaluate(() => document.dispatchEvent(new Event("fixture-provider-open")));
    await expect(html).toHaveAttribute("data-last-speaker-label", "[Alex] I would like to finish this thought.");
    await expect(a.getByTestId("face-text-undelivered")).toHaveCount(0);
    await providerEvent(a, { type: "error", error: { type: "invalid_request_error", code: "response_cancel_not_active" } });
    await providerEvent(a, { type: "conversation.item.input_audio_transcription.failed", item_id: "failed", error: { code: "audio_unintelligible" } });
    await providerEvent(a, { type: "response.done" });
    await expect(a.getByTestId("face-connection")).toHaveText("Connected");
    await say(a, "Let's try after dinner.");
    await expect(html).toHaveAttribute("data-last-speaker-label", "[Alex] Let's try after dinner.");
    await providerEvent(a, { type: "error", error: { code: "insufficient_quota" } });
    await expect(a.getByTestId("face-connection")).toHaveText("Voice unavailable");
    await expect(a.getByTestId("face-end")).toBeVisible();
  } finally { await close(); }
});

test("two-phone speech mutes both outgoing tracks and a caption survives a pause during retry", async ({ browser, baseURL }) => {
  const { a, b, close } = await couple(browser, baseURL!, ["en", "en"]);
  let release: () => void = () => {};
  try {
    await controlRealtime(a);
    await a.evaluate(() => {
      let peerTrack: MediaStreamTrack | null = null, captionTrack: MediaStreamTrack | null = null, playing: SpeechSynthesisUtterance | null = null;
      const replaceTrack = RTCRtpSender.prototype.replaceTrack;
      RTCRtpSender.prototype.replaceTrack = function (track) { peerTrack = track; return replaceTrack.call(this, track); };
      const addTrack = RTCPeerConnection.prototype.addTrack;
      RTCPeerConnection.prototype.addTrack = function (track, ...streams) { captionTrack = track; return addTrack.call(this, track, ...streams); };
      Object.defineProperty(document.documentElement, "fixtureMicState", { get: () => [peerTrack?.enabled, captionTrack?.enabled] });
      window.speechSynthesis.speak = (utterance) => { playing = utterance; utterance.onstart?.call(utterance, new SpeechSynthesisEvent("start", { utterance })); };
      window.speechSynthesis.cancel = () => {};
      document.addEventListener("fixture-speech-end", () => {
        if (playing) playing.onend?.call(playing, new SpeechSynthesisEvent("end", { utterance: playing }));
      });
    });
    const tracks = () => a.locator("html").evaluate((html) => (html as HTMLElement & { fixtureMicState: boolean[] }).fixtureMicState);
    await start(a, "two");
    await b.getByTestId("face-join").click();
    await expect.poll(tracks).toEqual([true, true]);
    await say(a, "Let's work out the chores.");
    await expect.poll(tracks).toEqual([false, false]);
    await a.evaluate(() => document.dispatchEvent(new Event("fixture-speech-end")));
    await expect.poll(tracks).toEqual([true, true]);
    await say(a, "Could we make a list first?");
    await expect.poll(tracks).toEqual([false, false]);
    await a.getByTestId("face-speaker-toggle").click();
    await expect.poll(tracks).toEqual([true, true]);

    const held = new Promise<void>((resolve) => { release = resolve; });
    let seen = 0;
    await a.route(/\/api\/face-to-face\/[^/]+\/action$/, async (route) => {
      if (route.request().postDataJSON().value !== "A caption before the break" || ++seen > 1) return route.continue();
      await held;
      await route.fulfill({ status: 409, json: { code: "face_paused" } });
    });
    await providerEvent(a, { type: "input_audio_buffer.speech_started", item_id: "caption-before-pause" });
    await providerEvent(a, { type: "conversation.item.input_audio_transcription.completed", item_id: "caption-before-pause", transcript: "A caption before the break" });
    await expect.poll(() => seen).toBe(1);
    await b.getByTestId("face-pause").click();
    await expect(a.getByTestId("face-countdown")).toBeVisible();
    release();
    await expect(a.getByTestId("face-caption-queued")).toBeVisible();
    await b.getByTestId("face-resume").click();
    await expect(b.getByTestId("face-captions").getByText("A caption before the break")).toHaveCount(1);
    await expect(a.getByTestId("face-caption-queued")).toHaveCount(0);
    expect(seen).toBe(2);
  } finally { release(); await close(); }
});

test("the Us phone sheet offers the old Ourever voice call as its secondary button", async ({ browser, baseURL }) => {
  const { a, close } = await couple(browser, baseURL!, ["en", "en"]);
  try {
    await controlRealtime(a);
    await a.route("**/api/voice/start", async (route) => route.fulfill({ json: { id: "fixture-call", sdp: route.request().postDataJSON().sdp, secondsLeft: 120 } }));
    await a.route("**/api/voice/close", async (route) => route.fulfill({ json: { closed: true } }));
    await a.getByTestId("start-call").press("Enter");
    const dialog = a.getByTestId("face-mode");
    await expect(dialog.getByRole("button")).toHaveCount(2);
    await expect(dialog.getByTestId("face-choose-mode")).toHaveClass("card-primary");
    const startRequest = a.waitForRequest("**/api/voice/start");
    await dialog.getByTestId("face-ourever-only").press("Enter");
    const payload = (await startRequest).postDataJSON();
    expect(payload.channel).toBe("us");
    expect(payload.faceCallId).toBeUndefined();
    await expect(a.getByTestId("call-panel")).toBeVisible();
    await providerEvent(a, { type: "session.started" });
    await a.getByTestId("call-hangup").click();
    await expect(a.getByTestId("call-panel")).toHaveCount(0);
  } finally { await close(); }
});

test("an automatic voice reconnect stops after three attempts", async ({ browser, baseURL }) => {
  const { a, close } = await couple(browser, baseURL!, ["en", "en"]);
  let starts = 0;
  try {
    await controlRealtime(a);
    await a.route("**/api/voice/start", async (route) => {
      if (++starts === 1) return route.continue();
      await route.fulfill({ status: 502, json: { code: "voice_connection_uncertain" } });
    });
    await start(a, "same");
    await expect(a.getByTestId("face-connection")).toHaveText("Connected");
    await a.evaluate(() => document.dispatchEvent(new Event("fixture-provider-close")));
    await expect.poll(() => starts, { timeout: 35_000 }).toBe(4);
    await expect(a.getByTestId("face-connection")).toHaveText("Voice unavailable");
    await expect(a.getByTestId("face-reconnect")).toBeVisible();
    // A fourth automatic attempt would happen within the next retry interval.
    const unexpected = a.waitForRequest("**/api/voice/start", { timeout: 4000 }).catch(() => null);
    expect(await unexpected).toBeNull();
  } finally { await close(); }
});
