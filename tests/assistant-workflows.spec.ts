import { expect, test } from "@playwright/test";

// The first-run tour is covered in personal-lifecycle; these tests start after it.
test.beforeEach(async ({ context }) => { await context.addInitScript(() => localStorage.setItem("toward-us:onboarded", "1")); });

// Transport fixtures exercise the UI and microphone lifecycle. Semantic execution
// and persistence are covered separately through the real application API.
test("private dictation stays in an editable draft until send, and supports interruption and text retry", async ({ page, context }) => {
  const account = await context.request.post("/api/auth/register", { data: { adultConfirmed: true, name: "Voice tester", email: `voice-ui-${Date.now()}@example.invalid`, password: "synthetic-password-2026" } });
  expect(account.status()).toBe(201);
  expect((await context.request.post("/api/privacy/ai-consent", { data: { agree: true, noticeVersion: "2026-11-18", language: "zh" } })).ok()).toBe(true);
  await context.addInitScript(() => localStorage.setItem("toward-us.language", "zh"));
  const messages: Array<Record<string, unknown>> = [];
  const received: string[] = [];
  let failOnce = true;
  const session = () => ({ id: "ui-session", language: "zh", timezone: "UTC", version: messages.length + 1, messages });
  await page.addInitScript(() => {
    const state = { events: null as null | ((event: { data: string }) => void), stopped: 0, cancelled: 0 };
    Object.assign(window, { voiceTest: state });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => state.stopped++ }], getAudioTracks: () => [{}] }) } });
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: { cancel: () => state.cancelled++, speak: () => {}, getVoices: () => [] } });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: class { lang = ""; text: string; constructor(text: string) { this.text = text; } } });
    Object.defineProperty(window, "RTCPeerConnection", { configurable: true, value: class {
      channel: Record<string, unknown> = { close: () => {}, readyState: "open" };
      createDataChannel() { return this.channel; }
      addTrack() {} async createOffer() { return { sdp: "v=0" }; }
      async setLocalDescription() {} async setRemoteDescription() { state.events = this.channel.onmessage as typeof state.events; (this.channel.onopen as () => void)(); }
      close() {}
    } });
  });
  await page.route("**/api/assistant/sessions**", async route => {
    const request = route.request();
    if (request.url().endsWith("/realtime")) return route.fulfill({ body: "v=0", contentType: "application/sdp" });
    if (/\/(messages|transcripts)$/.test(request.url())) {
      const body = request.postDataJSON(); received.push(body.itemId);
      if (body.text === "重试这句话" && failOnce) { failOnce = false; return route.abort(); }
      if (!messages.some(message => message.itemId === body.itemId)) {
        messages.push({ id: body.itemId, role: "user", text: body.text, itemId: body.itemId, createdAt: new Date().toISOString() });
        messages.push({ id: `${body.itemId}-reply`, role: "assistant", text: "已保存私人提醒。", createdAt: new Date().toISOString(), cards: [{ id: "reminder-one", kind: "reminder", title: "周末散步", status: "active", version: 1, localDateTime: "2030-01-11T20:00", timezone: "UTC", frequency: "weekly" }] });
      }
    }
    return route.fulfill({ json: { session: session() } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "开始语音" }).click();
  await expect(page.getByRole("button", { name: "结束语音" })).toBeVisible();
  await page.evaluate(() => {
    const state = (window as unknown as { voiceTest: { events: (event: { data: string }) => void } }).voiceTest;
    for (const [item_id, transcript] of [["speech-one", "周五提醒我散步"], ["speech-two", "改到九点"]]) {
      state.events({ data: JSON.stringify({ type: "input_audio_buffer.speech_started", item_id }) });
      state.events({ data: JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript }) });
    }
  });
  await expect(page.getByTestId("conversation-input")).toHaveValue("周五提醒我散步改到九点");
  await expect(page.locator(".conversation-message.from-me")).toHaveCount(0);
  expect(received).toEqual([]);
  await page.getByRole("button", { name: "结束语音" }).click();
  await expect(page.getByTestId("conversation-input")).toBeEditable();
  await expect(page.getByTestId("conversation-input")).toHaveValue("周五提醒我散步改到九点");
  expect(received).toEqual([]);
  await page.getByTestId("conversation-send").click();
  await expect(page.locator(".conversation-message.from-me")).toHaveCount(1);
  expect(received).toHaveLength(1);
  await expect(page.locator(".conversation-card").last()).toContainText("周末散步");
  await page.getByTestId("conversation-input").fill("重试这句话");
  await page.getByTestId("conversation-send").click();
  await expect(page.locator(".conversation-retry")).toBeVisible();
  await page.locator(".conversation-retry").getByRole("button", { name: "重试" }).click();
  await expect(page.locator(".conversation-message.from-me")).toHaveCount(2);
  expect(received.at(-1)).toBe(received.at(-2));
  // Opening the drawer stops listening; the drawer only lists places to look.
  await page.getByRole("button", { name: "开始语音" }).click();
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("drawer-moments")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { voiceTest: { stopped: number } }).voiceTest.stopped)).toBeGreaterThan(1);
  await page.getByTestId("drawer-settings").click();
  await page.getByTestId("settings-language").getByRole("button", { name: "Español", exact: true }).click();
  await page.getByTestId("back-to-conversation").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("conversation-input")).toHaveAttribute("placeholder", "Pega lo que dijo…");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("every drawer page fits a phone and leads back to the conversation", async ({ page, context, browser }, testInfo) => {
  const suffix = Date.now();
  await context.request.post("/api/auth/register", { data: { aiConsent: true, name: "Alex", email: `drawer-a-${suffix}@example.invalid`, password: "synthetic-password-2026" } });
  const partner = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
  await partner.addInitScript(() => localStorage.setItem("toward-us:onboarded", "1"));
  try {
    await partner.request.post("/api/auth/register", { data: { aiConsent: true, name: "Sam", email: `drawer-b-${suffix}@example.invalid`, password: "synthetic-password-2026" } });
    const invitation = await (await context.request.post("/api/partner/invitations", { data: {} })).json();
    expect((await partner.request.post("/api/partner/accept", { data: { code: invitation.pairing.invitation.code } })).ok()).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const key of ["upcoming", "moments", "settings"]) {
      await page.goto("/");
      await page.getByTestId("open-drawer").click();
      await page.getByTestId(`drawer-${key}`).click();
      await expect(page.getByTestId("back-to-conversation")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByTestId("back-to-conversation").click();
      await expect(page.getByTestId("conversation-screen")).toBeVisible();
    }
  } finally { await partner.close(); }
});
