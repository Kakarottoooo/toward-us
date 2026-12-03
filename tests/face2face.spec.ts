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
  await page.getByTestId(`face-${mode}`).click();
}

async function say(page: Page, text: string) {
  await page.getByTestId("face-text").fill(text);
  await page.getByTestId("face-send").click();
  await expect(page.getByTestId("face-text")).toHaveValue("");
}

test("375 px Chinese shared phone: label at speech start, draft, captions, and undo", async ({ browser, baseURL }) => {
  const { a, b, close } = await couple(browser, baseURL!, ["zh", "zh"]);
  try {
    // Stand in for the model's data channel. Invites, persistence and every user action still use the real app.
    await a.evaluate(() => {
      const NativePeer = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends NativePeer {
        channel: RTCDataChannel | undefined;
        async setRemoteDescription() { this.channel?.onopen?.call(this.channel, new Event("open")); }
        createDataChannel(label: string) {
          const channel = this.channel = super.createDataChannel(label);
          Object.defineProperty(channel, "readyState", { get: () => "open" });
          channel.send = (payload) => document.dispatchEvent(new CustomEvent("fixture-provider-send", { detail: payload }));
          document.addEventListener("fixture-provider-event", (event) => channel.onmessage?.call(channel, new MessageEvent("message", { data: JSON.stringify((event as CustomEvent).detail) })));
          return channel;
        }
      };
      document.addEventListener("fixture-provider-send", (event) => {
        document.documentElement.dataset.lastProviderEvent = (event as CustomEvent).detail;
        const message = JSON.parse((event as CustomEvent).detail);
        if (message.type === "conversation.item.create") document.documentElement.dataset.lastSpeakerLabel = message.item.content[0].text;
      });
    });
    await start(a, "same");
    await expect(a.getByTestId("face-live")).toBeVisible();
    await expect(a.getByTestId("face-connection")).toHaveText("已连接");
    await expect(a.getByTestId("face-speaker")).toHaveCount(2);
    expect((await a.getByTestId("face-mute").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await a.getByTestId("face-mute").click();
    await expect(a.getByTestId("face-mute")).toHaveAttribute("aria-pressed", "true");
    await a.getByTestId("face-speaker-toggle").click();
    await expect(a.getByTestId("face-speaker-toggle")).toHaveAttribute("aria-pressed", "true");
    const providerEvent = (type: string, id: string, transcript?: string) => a.evaluate(
      (detail) => document.dispatchEvent(new CustomEvent("fixture-provider-event", { detail })),
      { type, item_id: id, transcript },
    );
    await providerEvent("input_audio_buffer.speech_started", "first-turn");
    await a.getByTestId("face-speaker").filter({ hasText: "Blair" }).click();
    await providerEvent("conversation.item.input_audio_transcription.completed", "first-turn", "我希望早点知道谁负责洗碗");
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
  } finally { await close(); }
});

test("375 px EN / ES separate phones: live join, peer audio, visible pause and end by the partner", async ({ browser, baseURL }) => {
  const { a, b, close } = await couple(browser, baseURL!, ["en", "es"]);
  try {
    await start(a, "two");
    await expect(b.getByTestId("face-invite")).toContainText("Alex quiere hablar contigo");
    await b.getByTestId("face-join").click();
    await expect(a.getByTestId("face-live")).toBeVisible();
    await expect(b.getByTestId("face-live")).toBeVisible();
    await expect(a.getByTestId("face-connection")).toHaveText("Connected", { timeout: 20_000 });
    await expect(b.getByTestId("face-connection")).toHaveText("Conectados");
    await a.getByTestId("face-pause-length").selectOption("5");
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
    await expect(a.getByText("Alex invited you to talk it through. Try another time.")).toBeVisible();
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
    await start(a, "same");
    await expect(a.getByRole("heading", { name: "Hablemos cara a cara" })).toBeVisible();
    await expect(a.getByTestId("face-end")).toBeInViewport();
    await expect(a.getByTestId("face-live").getByText(/Bloquear la pantalla/)).toBeVisible();
    for (const testId of ["face-mute", "face-speaker-toggle", "face-end", "face-pause"]) {
      const bounds = (await a.getByTestId(testId).boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(427);
    }
    await a.getByTestId("face-end").click();
    await expect(a.getByTestId("face-summary")).toBeVisible();
  } finally { await close(); }
});
