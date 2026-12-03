import { expect, test, type Browser } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Founder 11-26: a computer browser shows the same plum welcome as the phone (with Apple and Google sign-in), laid out
// for a wide window, and a partner's invite link opens on the same plum design instead of the old cream page.
const WIDE = { width: 1440, height: 900 }, SHORT = { width: 1280, height: 720 }, PHONE = { width: 393, height: 852 };
const CJK = /[㐀-鿿]/;

async function open(browser: Browser, baseURL: string | undefined, viewport: { width: number; height: number }, path = "/", locale = "zh-CN", preferences = [locale]) {
  const context = await browser.newContext({ baseURL, viewport, locale });
  await context.addInitScript((tags) => Object.defineProperty(navigator, "languages", { get: () => tags }), preferences);
  const page = await context.newPage();
  const errors: string[] = [];
  // Vite's dev hot-reload socket can fail when another local dev server holds its port; it is not part of the app.
  page.on("pageerror", (error) => { if (!/^WebSocket closed without opened/.test(error.message)) errors.push(error.message); });
  // Local runs have no Apple/Google keys; production does, so the welcome is checked with all three entries.
  await page.route("**/api/auth/oauth/providers", (route) => route.fulfill({ json: { google: true, apple: true } }));
  await page.goto(path);
  return { context, page, errors };
}

test("a computer browser gets the plum welcome with every sign-in, and it fits a short window", async ({ browser, baseURL }) => {
  for (const viewport of [WIDE, SHORT]) {
    const { context, page, errors } = await open(browser, baseURL, viewport);
    await expect(page.locator("html")).toHaveClass(/plum-entry/);
    await expect(page.getByTestId("desktop-home")).toHaveCount(0);
    for (const id of ["welcome-apple", "welcome-google", "start-button"]) await expect(page.getByTestId(id)).toBeVisible();
    await expect(page.locator(".welcome-support")).toBeVisible();
    // Two columns: the squirrel left of the headline, and nothing runs off the bottom of the window.
    const art = await page.locator(".plum-welcome .welcome-squirrel").boundingBox();
    const title = await page.getByRole("heading", { level: 1 }).boundingBox();
    expect(art!.x + art!.width).toBeLessThanOrEqual(title!.x);
    const signIn = await page.locator(".welcome-sign-in").boundingBox();
    expect(signIn!.y + signIn!.height).toBeLessThanOrEqual(viewport.height);
    // The language switch stays clear of the feedback button in the corner.
    const lang = await page.getByRole("button", { name: "语言 · Language: 中文" }).boundingBox();
    const feedback = await page.locator(".feedback-launch").boundingBox();
    if (feedback) expect(lang!.x + lang!.width).toBeLessThanOrEqual(feedback.x);
    await page.getByRole("button", { name: "语言 · Language: 中文" }).click();
    await page.getByRole("menuitemradio", { name: "English" }).click();
    await expect(page.locator(".plum-welcome")).not.toContainText(CJK);
    await page.getByTestId("start-button").click();
    await expect(page.getByTestId("register-name")).toBeVisible();
    expect(errors).toEqual([]);
    await context.close();
  }
});

test("the phone welcome keeps its single column without the computer-only pieces", async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, PHONE);
  await expect(page.getByTestId("start-button")).toBeVisible();
  for (const selector of [".welcome-support", ".welcome-points", ".welcome-wordmark"]) await expect(page.locator(selector)).toBeHidden();
  await context.close();
});

test("a partner's invite link opens on the plum page, on a phone and a computer", async ({ browser, baseURL }) => {
  const inviter = await browser.newContext({ baseURL });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const register = await inviter.request.post("/api/auth/register", { data: { email: `plum-${suffix}@example.invalid`, name: "阿青", password: "synthetic-plum-2026", adultConfirmed: true } });
  expect(register.ok()).toBe(true);
  const made = await (await inviter.request.post("/api/partner/invitations", { data: {} })).json();
  const code = made.pairing?.invitation?.code ?? made.invitation?.code;
  expect(code).toMatch(/^[A-Z0-9]{8}$/);
  for (const viewport of [PHONE, WIDE]) {
    const { context, page, errors } = await open(browser, baseURL, viewport, `/?invite=${code}`);
    const landing = page.locator(".invite-landing");
    await expect(landing).toHaveClass(/plum-invite/);
    await expect(page.getByTestId("invite-landing-title")).toHaveText("加入阿青的共同空间");
    await expect(landing.locator(".welcome-squirrel")).toBeVisible();
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(48, 14, 41)");
    for (const id of ["invite-join", "invite-sign-in", "invite-decline"]) await expect(page.getByTestId(id)).toBeVisible();
    await landing.getByRole("button", { name: "语言 · Language: 中文" }).click();
    await page.getByRole("menuitemradio", { name: "Español" }).click();
    await expect(page.getByTestId("invite-landing-title")).toHaveText("Únete a 阿青");
    await page.getByTestId("invite-join").click();
    await expect(page.getByTestId("register-name")).toBeVisible();
    expect(errors).toEqual([]);
    await context.close();
  }
  await inviter.close();
});

const LANGUAGES = [
  { id: "en", tag: "en-US", label: "Language: English", name: "English", settings: "Language · 语言", offerTag: "zh-CN", offer: "切换到中文？" },
  { id: "zh", tag: "zh-CN", label: "语言 · Language: 中文", name: "中文", settings: "语言 · Language", offerTag: "es-ES", offer: "¿Cambiar a español?" },
  { id: "es", tag: "es-ES", label: "Idioma · Language: Español", name: "Español", settings: "Idioma · Language", offerTag: "en-US", offer: "Switch to English?" },
] as const;
const SHOTS = "work/brief/lang-shots";

for (const viewport of [{ width: 375, height: 812 }, { width: 427, height: 932 }, WIDE]) {
  for (const language of LANGUAGES) {
    test(`welcome language picker and offer fit ${viewport.width}px in ${language.id}`, async ({ browser, baseURL }) => {
      const { context, page, errors } = await open(browser, baseURL, viewport, "/", language.tag);
      const prefix = `${SHOTS}/${viewport.width}-${language.id}`;
      const trigger = page.getByRole("button", { name: language.label, exact: true });
      const menu = page.getByRole("menu");
      await expect(trigger).toBeVisible();
      await expect(page.getByTestId("home-screen").locator('button[aria-haspopup="menu"]')).toHaveCount(1);
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await expect(page.locator(".welcome-language-offer")).toHaveCount(0);
      const target = (await trigger.boundingBox())!;
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: `${prefix}-closed.png`, animations: "disabled" });
      await trigger.focus();
      await trigger.press("Enter");
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await expect(trigger).toHaveAttribute("aria-controls", (await menu.getAttribute("id"))!);
      const current = menu.getByRole("menuitemradio", { name: language.name, checked: true });
      await expect(current).toBeFocused();
      for (const option of LANGUAGES) await expect(menu.getByRole("menuitemradio", { name: option.name, checked: option.id === language.id })).toBeVisible();
      const bounds = (await menu.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
      await page.screenshot({ path: `${prefix}-menu.png`, animations: "disabled" });
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await trigger.click();
      const next = LANGUAGES.find(item => item.tag === language.offerTag)!;
      await menu.getByRole("menuitemradio", { name: next.name }).click();
      await expect(menu).toHaveCount(0);
      await expect(page.getByRole("button", { name: next.label })).toBeFocused();
      expect(errors).toEqual([]);
      await context.close();

      const offered = await open(browser, baseURL, viewport, "/", language.tag, [language.tag, language.offerTag]);
      const offer = offered.page.getByRole("button", { name: language.offer, exact: true });
      await expect(offer).toBeVisible();
      const offeredTarget = (await offered.page.getByRole("button", { name: language.label }).boundingBox())!;
      expect((await offer.boundingBox())!.y).toBeGreaterThanOrEqual(offeredTarget.y + offeredTarget.height);
      await offered.page.screenshot({ path: `${prefix}-offer.png`, animations: "disabled" });
      await offered.context.close();
    });
  }
}

test("the welcome offers only the first different supported device language and remembers a choice", async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, PHONE, "/", "en-US", ["en-US", "en-GB", "fr-FR", "zh-CN", "es-ES"]);
  const offer = page.getByRole("button", { name: "切换到中文？" });
  await expect(offer).toBeVisible();
  await expect(page.getByRole("button", { name: "¿Cambiar a español?" })).toHaveCount(0);
  await offer.click();
  await expect(page.getByRole("button", { name: LANGUAGES[1].label })).toBeVisible();
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: LANGUAGES[1].label })).toBeVisible();
  await expect(page.locator(".welcome-language-offer")).toHaveCount(0);
  await context.close();
});

test("dismissing the welcome offer persists even without a saved language", async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, PHONE, "/", "en-US", ["en-US", "zh-CN"]);
  const offer = page.getByRole("button", { name: "切换到中文？" });
  await expect(offer).toBeVisible();
  await page.getByRole("button", { name: "关闭语言建议" }).click();
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: LANGUAGES[0].label })).toBeVisible();
  await expect(offer).toHaveCount(0);
  await context.close();
});

test("only a supported first preference can start a welcome offer, and choosing the current language suppresses it", async ({ browser, baseURL }) => {
  const fallback = await open(browser, baseURL, PHONE, "/", "fr-FR", ["fr-FR", "en-US", "zh-CN"]);
  await expect(fallback.page.getByRole("button", { name: LANGUAGES[0].label })).toBeVisible();
  await expect(fallback.page.locator(".welcome-language-offer")).toHaveCount(0);
  await fallback.context.close();

  const { context, page } = await open(browser, baseURL, PHONE, "/", "en-US", ["en-US", "zh-CN"]);
  const offer = page.getByRole("button", { name: "切换到中文？" });
  await expect(offer).toBeVisible();
  await page.getByRole("button", { name: LANGUAGES[0].label }).click();
  await page.getByRole("menuitemradio", { name: "English", checked: true }).click();
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: LANGUAGES[0].label })).toBeVisible();
  await expect(offer).toHaveCount(0);
  await context.close();
});

test("the sign-in and recovery each have a single accessible language picker", async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, PHONE, "/", "en-US", ["en-US", "zh-CN"]);
  await page.getByRole("button", { name: "Have an email account? Sign in" }).click();
  const signIn = page.locator(".auth-screen");
  await expect(signIn.locator('button[aria-haspopup="menu"]')).toHaveCount(1);
  await expect(page.locator(".welcome-language-offer")).toHaveCount(0);
  await page.getByTestId("auth-email").focus();
  await signIn.getByRole("button", { name: LANGUAGES[0].label }).click();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menuitemradio", { name: "中文" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(signIn.getByRole("button", { name: LANGUAGES[1].label })).toBeFocused();
  await signIn.getByRole("button", { name: "忘记密码？" }).click();
  const recovery = page.locator(".recovery-screen");
  await expect(recovery.locator('button[aria-haspopup="menu"]')).toHaveCount(1);
  await recovery.getByRole("button", { name: LANGUAGES[1].label }).click();
  await page.getByRole("menuitemradio", { name: "Español" }).click();
  await expect(recovery.getByRole("button", { name: LANGUAGES[2].label })).toBeFocused();
  await context.close();
});

test("email registration saves the welcome choice and Settings uses all three labels", async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL, { width: 375, height: 812 }, "/", "en-US");
  // Isolate the account language written by registration from the post-sign-in preference sync.
  await page.route("**/api/me/language", route => route.fulfill({ json: { language: "es" } }));
  await page.getByRole("button", { name: LANGUAGES[0].label }).click();
  await page.getByRole("menuitemradio", { name: "Español" }).click();
  await page.getByTestId("start-button").click();
  await expect(page.getByRole("button", { name: LANGUAGES[2].label })).toBeVisible();
  await page.getByTestId("register-name").fill("Language tester");
  await page.getByTestId("auth-email").fill(`picker-${randomUUID()}@example.invalid`);
  await page.getByTestId("auth-password").fill("synthetic-language-password");
  const submitted = page.waitForResponse(response => response.url().endsWith("/api/auth/register"));
  await page.getByTestId("auth-submit").click();
  const registration = await submitted;
  expect(registration.status()).toBe(201);
  expect(registration.request().postDataJSON().language).toBe("es");
  const missing = await context.request.get(`/api/issues/${randomUUID()}`, { headers: { "accept-language": "en-US" } });
  expect(missing.status()).toBe(404);
  expect((await missing.json()).error).toBe("No se encontró esta decisión compartida.");

  await page.getByRole("button", { name: "Ir a mi espacio privado" }).click();
  await page.getByTestId("ai-consent-decline").click();
  await page.getByTestId("open-drawer").click();
  await page.getByTestId("drawer-settings").click();
  const row = page.getByTestId("settings-language");
  await expect(row.locator(".settings-label")).toHaveText(LANGUAGES[2].settings);
  for (const language of LANGUAGES) {
    const button = row.getByRole("button", { name: language.name, exact: true });
    await button.click();
    await expect(row.locator(".settings-label")).toHaveText(language.settings);
    await expect(button).toHaveAttribute("aria-pressed", "true");
    const bounds = (await button.boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
  }
  await context.close();
});
