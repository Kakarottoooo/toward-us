import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const shots = "work/brief/user-review-ui-shots";
const password = "synthetic-user-review-1204";
const languages = {
  zh: { solo: "只有我", us: "我们俩", consent: "同意并继续", notSent: "没发出去", retry: "重试", delete: "删除", help: "危机援助", privacy: "只有你确认后才会分享", okay: "知道了", invite: "想和你当面说开", join: "加入", later: "晚点", lock: "锁屏或切到后台", listening: "Ourever 正在听", thinking: "Ourever 正在想", talking: "Ourever 正在说话", speaking: "Alex 正在说", waiting: "等候发言", minutes: "分钟", settings: "我们俩的资料" },
  en: { solo: "Just me", us: "Us", consent: "Agree and continue", notSent: "Not sent", retry: "Retry", delete: "Delete", help: "Crisis support", privacy: "only after you confirm", okay: "Got it", invite: "Wants to talk it through with you", join: "Join", later: "Later", lock: "Locking your screen", listening: "Ourever is listening", thinking: "Ourever is thinking", talking: "Ourever is speaking", speaking: "Speaking: Alex", waiting: "Waiting for someone to speak", minutes: "min", settings: "About us two" },
  es: { solo: "Solo yo", us: "Nosotros", consent: "Aceptar y continuar", notSent: "No se envió", retry: "Reintentar", delete: "Eliminar", help: "Apoyo en crisis", privacy: "cuando tú lo confirmas", okay: "Entendido", invite: "Quiere hablarlo contigo cara a cara", join: "Unirme", later: "Más tarde", lock: "Bloquear la pantalla", listening: "Ourever está escuchando", thinking: "Ourever está pensando", talking: "Ourever está hablando", speaking: "Hablando: Alex", waiting: "Esperando a que alguien hable", minutes: "min", settings: "Sobre los dos" },
};
type Language = keyof typeof languages;

async function capture(page: Page, name: string) {
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/${name}.png`, animations: "disabled" });
}

async function post(request: APIRequestContext, path: string, data: unknown) {
  const response = await request.post(path, { data });
  expect(response.ok(), `${path}: ${await response.text()}`).toBeTruthy();
  return response.json();
}

async function contextFor(browser: Browser, baseURL: string, language: Language, width = 375) {
  const context = await browser.newContext({ baseURL, viewport: { width, height: 812 }, locale: language === "zh" ? "zh-CN" : language, permissions: ["microphone"] });
  await context.route(/^https?:\/\//, (route) => route.request().url().startsWith(`${baseURL}/`) ? route.continue() : route.abort());
  await context.addInitScript((lang) => {
    localStorage.setItem("toward-us.language", localStorage.getItem("toward-us.language") || lang);
    localStorage.setItem("toward-us:onboarded", "1");
    Object.defineProperty(navigator, "vibrate", { value: () => { document.documentElement.dataset.vibrated = "true"; return true; } });

    // Fake provider media only. Browser navigation, UI, profiles, calls and speech actions use the loopback server.
    const Peer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Peer {
      private fixtureChannel?: RTCDataChannel;
      constructor(configuration?: RTCConfiguration) { super({ ...configuration, iceServers: [] }); }
      createDataChannel(label: string) {
        const channel = this.fixtureChannel = super.createDataChannel(label);
        Object.defineProperty(channel, "readyState", { get: () => "open" });
        channel.send = () => {};
        return channel;
      }
      async setRemoteDescription(description: RTCSessionDescriptionInit) {
        if (!this.fixtureChannel) return super.setRemoteDescription(description);
        this.fixtureChannel.onopen?.call(this.fixtureChannel, new Event("open"));
      }
    };
    if (window.speechSynthesis) {
      window.speechSynthesis.speak = (utterance) => {
        utterance.dispatchEvent(new Event("start"));
        window.setTimeout(() => utterance.dispatchEvent(new Event("end")), 900);
      };
    }
  }, language);
  return context;
}

async function register(request: APIRequestContext, language: Language, name: string) {
  return post(request, "/api/auth/register", { name, language, email: `${crypto.randomUUID()}@example.invalid`, password, adultConfirmed: true });
}

for (const language of Object.keys(languages) as Language[]) {
  const ui = languages[language];
  test(`375 ${language}: signup, private coach, failed bubble and safety resources`, async ({ browser, baseURL }) => {
    const context = await contextFor(browser, baseURL!, language);
    try {
      const page = await context.newPage();
      await page.goto("/");
      await page.getByTestId("start-button").click();
      await page.getByTestId("register-name").fill("Alex");
      await page.getByTestId("auth-email").fill(`${crypto.randomUUID()}@example.invalid`);
      await page.getByTestId("auth-password").fill(password);
      await page.getByTestId("auth-submit").click();
      const consent = page.locator(".ai-consent-screen");
      await expect(consent).toBeVisible();
      await expect(consent).toHaveCSS("background-color", "rgb(48, 14, 41)");
      await expect(consent.locator("main > p").first()).toHaveCSS("color", "rgb(255, 243, 222)");
      await capture(page, `375-${language}-consent`);
      await consent.getByRole("button", { name: ui.consent }).click();
      const coach = page.getByTestId("conversation-screen");
      const input = page.getByTestId("conversation-input");
      await expect(input).toBeVisible();
      await expect(coach.getByText(ui.solo, { exact: true })).toBeVisible();
      await expect(page.getByTestId("reply-coach-entry")).toBeVisible();
      await expect(coach.locator(".partner-invite-bar, [data-testid=conversation-invite], [data-testid=private-chat-starters]")).toHaveCount(0);
      const tab = page.getByTestId("tab-people");
      await expect(tab.locator("svg")).toBeVisible();
      expect((await tab.locator("svg").boundingBox())!.width).toBeGreaterThanOrEqual(16);
      await capture(page, `375-${language}-private-coach`);

      let sends = 0;
      const itemIds: string[] = [];
      await page.route("**/api/assistant/sessions/*/messages", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        sends += 1;
        itemIds.push(route.request().postDataJSON().itemId);
        await route.fulfill({ status: 503, json: { code: "ai_screening_unavailable", error: "Internal screening error" } });
      });
      await input.fill("Can you help me write back?");
      await input.press("Enter");
      const failed = page.getByTestId("private-retry");
      await expect(failed.locator(".conversation-message.from-me")).toHaveText("Can you help me write back?");
      await expect(failed).toContainText(ui.notSent);
      await expect(coach).not.toContainText(/screening|检查|revisión de seguridad/i);
      await page.locator("body").click({ position: { x: 180, y: 300 } });
      await capture(page, `375-${language}-send-failed`);
      await failed.getByRole("button", { name: ui.retry }).click();
      await expect.poll(() => sends).toBe(2);
      expect(itemIds[0]).toBe(itemIds[1]);
      await page.route("**/api/membership/allowance/notice", (route) => route.fulfill({
        json: { notice: { remaining: 12, resetAt: Date.now() + 60_000 } },
      }), { times: 1 });
      await page.reload();
      await expect(failed).toBeVisible();
      await expect(page.getByTestId("allowance-notice")).toContainText(/12.*(重置|Resets|renueva)/);
      await failed.getByRole("button", { name: ui.help }).click();
      await expect(page.getByRole("dialog", { name: ui.help })).toContainText("988");
      await expect(page.getByRole("dialog", { name: ui.help }).getByRole("link", { name: /988/ })).toBeInViewport({ ratio: 1 });
      await capture(page, `375-${language}-crisis-support`);
      await page.keyboard.press("Escape");
      await failed.getByRole("button", { name: ui.delete }).click();
      await expect(failed).toHaveCount(0);

      await page.getByTestId("open-drawer").click();
      const drawer = page.getByTestId("conversation-drawer");
      await expect(drawer.locator(".drawer-group").first().getByRole("button").first()).toHaveAttribute("data-testid", "drawer-upcoming");
      await drawer.getByTestId("drawer-settings").click();
      await expect(page.getByTestId("settings-profile")).toContainText(ui.settings);
      await page.getByTestId("settings-crisis-help").click();
      await expect(page.getByRole("dialog", { name: ui.help })).toContainText("988");
      await page.keyboard.press("Escape");
      await page.getByTestId("settings-membership").click();
      await expect(page.getByTestId("membership-ai-limits")).toContainText(/60.*100.*160/);
      await page.getByTestId("back-to-conversation").click();
      const danger = page.locator(".settings-group").filter({ has: page.getByRole("heading", { name: /账号保护与删除|Account security and deletion|Seguridad y eliminación de la cuenta/ }) });
      await expect(danger).toContainText(/项已保存的私人条目|saved private items?|Contenido privado guardado/);
      await expect(danger.getByRole("button", { name: /恢复码|Recovery code|Código de recuperación/ })).toBeVisible();
      await expect(danger.getByRole("button", { name: /删除账号|Delete account|Borrar la cuenta/ })).toBeVisible();
      await expect(page.locator(".settings-group:has(h2)").last()).toHaveText(await danger.innerText(), { useInnerText: true });
      await page.getByTestId("settings-access").click();
      await expect(page.locator(".settings-row").filter({ hasText: /和 Ourever 的私聊|Your private chat with Ourever|Tu chat privado con Ourever/ })).toContainText(/0 (条消息|messages|mensajes)/);
      await page.getByTestId("back-to-conversation").click();
      await page.getByRole("button", { name: /伴侣邀请|Partner invitation|Invitación de pareja/ }).click();
      await expect(page.getByTestId("conversation-invite")).toBeVisible();
      await expect(page.getByTestId("share-invite")).not.toHaveText(await page.getByTestId("conversation-invite").getByRole("heading").innerText());
    } finally { await context.close(); }
  });

  test(`375 ${language}: invited partner, global incoming card and call controls`, async ({ browser, baseURL }) => {
    const owner = await contextFor(browser, baseURL!, language);
    const invitee = await contextFor(browser, baseURL!, language);
    try {
      const a = await register(owner.request, language, "Alex");
      await register(invitee.request, language, "Blair");
      const { pairing } = await post(owner.request, "/api/partner/invitations", {});
      const b = await invitee.newPage();
      await b.goto(`/?invite=${pairing.invitation.code}`);
      const accept = b.getByTestId("invite-accept");
      await expect(accept).toBeEnabled();
      await b.locator(".entry-language-button").click();
      await expect(b.getByRole("menuitemradio")).toHaveText(["中文", "English", "Español"]);
      await b.keyboard.press("Escape");
      await accept.click();
      await b.getByTestId("ai-consent-agree").click();
      const intro = b.getByTestId("us-privacy-intro");
      await expect(intro).toContainText(ui.privacy);
      await expect(intro.getByRole("button")).toHaveCount(1);
      await capture(b, `375-${language}-partner-intro`);
      await intro.getByRole("button", { name: ui.okay }).click();
      await expect(intro).toHaveCount(0);
      const introRead = b.waitForResponse((response) => response.url().endsWith("/api/privacy/us-intro"));
      await b.reload();
      await b.getByRole("tab", { name: ui.us, exact: true }).click();
      const seen = await introRead;
      expect(await seen.json()).toEqual({ show: false });

      const pageA = await owner.newPage();
      await pageA.goto("/?channel=us");
      await pageA.getByTestId("ai-consent-agree").click();
      await expect(pageA.getByTestId("us-privacy-intro")).toHaveCount(0);
      const sharedInput = pageA.getByTestId("conversation-input");
      await sharedInput.fill("@Ourever Could you help us?");
      const outgoing = pageA.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/together/messages"));
      await sharedInput.press("Enter");
      expect((await outgoing).postDataJSON().recipient).toBe("assistant");
      await pageA.getByTestId("start-call").click();
      await pageA.getByTestId("face-choose-mode").click();
      await expect(pageA.getByTestId("face-mode").locator("..")).toContainText(ui.lock);
      await b.getByTestId("open-drawer").click();
      await b.getByTestId("drawer-settings").click();
      await expect(b.getByTestId("settings-profile")).toBeVisible();
      await pageA.getByTestId("face-two").click();

      const ringing = b.getByTestId("face-invite");
      await expect(ringing).toContainText("Alex");
      await expect(ringing).toContainText(ui.invite);
      await expect(ringing).toContainText(ui.lock);
      await expect(ringing.getByTestId("face-join")).toHaveText(ui.join);
      await expect(ringing.getByTestId("face-decline")).toHaveText(ui.later);
      await expect(b.locator("html")).toHaveAttribute("data-vibrated", "true");
      await capture(b, `375-${language}-incoming-settings`);
      await ringing.getByTestId("face-join").click();
      const live = b.getByTestId("face-live"), activity = live.getByTestId("face-activity");
      await expect(live).toBeVisible();
      await expect(activity.getByTestId("face-agent-state")).toHaveText(ui.listening);
      const choices = live.getByTestId("face-pause-length").getByRole("button");
      await expect(choices).toHaveText([5, 10, 20].map((minutes) => `${minutes} ${ui.minutes}`));
      for (const choice of await choices.all()) expect((await choice.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const { call } = await (await owner.request.get("/api/face-to-face")).json();
      const action = (action: string, value: string) => post(owner.request, `/api/face-to-face/${call.id}/action`, {
        action, value, speakerId: a.user.id, turnId: crypto.randomUUID(),
      });
      await action("speaking", "start");
      await expect(activity).toContainText(ui.speaking);
      await action("speaking", "stop");
      await expect(activity).toContainText(ui.waiting);
      const say = action("say", "Can we talk this through?");
      await expect(activity.getByTestId("face-agent-state")).toHaveText(ui.thinking);
      await say;
      await expect(activity.getByTestId("face-agent-state")).toHaveText(ui.talking);
      await capture(b, `375-${language}-call-live`);
      await choices.last().click();
      await expect(choices.last()).toHaveAttribute("aria-pressed", "true");
      await live.getByTestId("face-pause").click();
      await expect(live.getByTestId("face-countdown")).toContainText("20:00");
    } finally { await Promise.all([owner.close(), invitee.close()]); }
  });
}

test("427: demo uses a horizontal title, with feedback outside the choice cards", async ({ browser, baseURL }) => {
  const context = await contextFor(browser, baseURL!, "zh", 427);
  try {
    const page = await context.newPage();
    await page.goto("/demo");
    const demo = page.locator(".demo-entry");
    await expect(demo).toHaveCSS("background-color", "rgb(48, 14, 41)");
    await expect(demo.getByRole("heading", { level: 1 })).toHaveCSS("writing-mode", "horizontal-tb");
    const feedback = (await demo.getByRole("link", { name: "反馈" }).boundingBox())!;
    const choices = (await demo.locator(".demo-choice").boundingBox())!;
    expect(feedback.y + feedback.height).toBeLessThan(choices.y);
    await capture(page, "427-zh-demo");
  } finally { await context.close(); }
});
