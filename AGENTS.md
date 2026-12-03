# Mobile Prototype Agent Guide

## Founder voice

Read `docs/founder-voice.md` before any task. It records every requirement and correction the founder has given and overrides older docs. When the founder states a new requirement or correction, add it there the same day.

## Prototype Instructions

In ChatGPT Work Mode, run `sites-preview start "$PWD"`, open `http://terminal.local:4173/` in the cloud browser, and verify the rendered app and its primary interactions. Keep that preview open and tell the user to inspect it in the cloud browser; do not present the local URL as a user-facing chat link. In Codex Desktop, run the local server yourself, open the preview in the in-app browser, and provide the clickable local URL. Do not deploy to Sites unless the user explicitly asks to share, publish, or deploy. Do not give the user server-start instructions when you can run it.

Before planning or implementing any mobile-app change, read this `AGENTS.md` in full. It is the source of truth for the template's runtime and component guidance.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

- The mediation room is AI-first and stays on one continuous ivory surface: transcript above, AI below, with no card border or hard divider. Preserve only one quiet centered drag touchpoint and let the transcript be pushed away.
- In shared-device voice mode, attribute each completed realtime turn to the participant selected when speech begins. After the shared analysis, both participants continue the same public AI conversation in-place.
- The product UI supports Simplified Chinese, English, and Spanish as complete interface languages. Show each language by its own name in signed-out entry and Settings. In English or Spanish mode, do not render Chinese interface text, except in language controls (native names and the bilingual Settings label) and the one-time welcome offer in its offered language. The product name is `Pinky` in every language (wordmark `PINKY`); `拉钩` appears only in Chinese tagline copy.
- Keep shared-space navigation and home entry descriptions comfortably readable; avoid tiny, low-contrast type in these primary entry points.
- Founder 11-08 UI rules: each card has at most one primary and one secondary button; anything tappable looks like a button; omit unnecessary explanation lines. Infer user state from stored data and use existing chat/call paths instead of adding entry points.
- Founder 11-26: the plum welcome, sign-in and signed-out partner-invite pages are the only entry design, at every width. A computer browser gets the same plum welcome laid out in two columns (squirrel left, headline, one support line and Apple/Google/email right); there is no separate cream/red-blue website landing.
- Founder 11-26 chat layout: messages keep equal 16px margins on both sides; each message's "…" sits inside its own bubble or card; no right gutter for floating chrome (the feedback button stays out of the chat unless it has news). In Us, the partner line, today's question and touch & cards share one compact row.
- Founder 11-30: the floating pet starts at the bottom of the chat stream and can be dragged along the edges. Keep its last position after release and reopen.
- Founder 11-26 instant pages: every page opens at once, for a first-time and a long-time member. Page code preloads in parallel right after the first screen; the menu pages' reads go through relationshipApi's kept-read cache (peekApi for the first frame, onFresh to refresh), prefetched after boot. Do not add a full-page loading state to a page that can show kept data.
- Founder 11-26 answer floor: Ourever runs on OpenAI models, so every answer must be at least as good as asking ChatGPT directly. Any layer added around the model (routing, one-call screenshot advice, format checks and rewrites, receipts or filing notes under answers, auto-created cards) must never make the output worse; prove it with the ChatGPT-only parity eval (`scripts/parity-eval/run.mjs --product-provider codex --chatgpt-only`, reusing frozen rival answers) before shipping, and remove or fix a layer that loses ground.
- Founder 12-02 dual blind release gate. Changes to answer prompts (`lightCoachInstructions` and other answer-generating instructions), models, reasoning effort, or answer pipelines require `scripts/parity-eval/run.mjs --dual` on a fresh, unused case set before release. ChatGPT and Claude both blind-judge each Ourever matchup against bare ChatGPT and bare Claude. Use `--reuse-opponents` to compare with the current production prompt on the same frozen rival answers. Keep any score drop within noise (about 6 percentage points). If either judge is out of quota, hold the release until both reviews are complete.
- Founder 11-27 light harness: answers to a private chat turn that changes nothing, and to a screenshot question, come from one free-text main-model call under `lightCoachInstructions` (memory + working out what a vague user needs + the words they cannot phrase), with no rewrite layer. Prove changes with `run.mjs --dual` (Ourever vs bare ChatGPT and bare Claude, both judging; target 60–70% wins) on a freshly written case set each round, never only on sets already tuned against.
- Make everyday workflows voice-first: let users express goals, fill missing details, revise, and complete actions conversationally while preserving every existing capability and text/touch path. Keep results visible and verifiable; preserve explicit private-to-shared consent, same-version approval by each authenticated principal, and required account verification.
- The formal product is first a private coach for one person, single or not, who may be getting to know several people, and becomes a two-principal Relationship Agent once they pair with one of them (founder 11-09). It is never a relationship score or a ranking of people. Each person they are getting to know is a private card of theirs that a partner never sees. Private material stays owner-only; only an owner-confirmed shareable summary may enter the shared agent; agreements require both principals to approve the same version.
- Preserve provenance, visibility, AI access scope, approval policy, and per-user server projection for every long-lived relationship object. Never rely on the frontend to hide another member's private data.

## Delivery and self-verification

### Model swap regression gate

Before changing a model, prompts, the harness, or model-related dependencies, run
`npm run gate:model -- --model <id> --channel claude|openai`.
Machine checks fail only on regressions from a passing archived check; known
archive gaps and unbaselined absolute checks are listed separately. Product
timeouts/errors fail that case; only provider rejection, authentication or quota
failures are UNAVAILABLE. Only a full `GATE: PASS` permits switching. `FAIL`, `UNAVAILABLE`, and a quick-only
result do not authorize a switch. `--quick` runs historical deterministic replay
and machine checks for all 60 fixed cases without judges. Before the first full
Claude run, record the missing representative baseline with
`npm run gate:model -- --model sonnet --record-baseline`, review it and commit it.
Do not record it during TASK-66. The immutable 40-answer archive comes from main
`de725b8`; never substitute answers from rejected PR #197. OpenAI requires an
explicit model and same-channel main answers; missing/provider-unavailable
evidence blocks switching without paid API or credits fallback. See
`scripts/parity-eval/README.md` for provenance, commands, and limits.

- Treat a reproducible product bug report as authorization to diagnose, fix, regression-test, deploy under existing authority, and verify production unless the user explicitly asks for analysis only.
- Before handing off a UI change, exercise the affected interaction at representative phone widths (the desktop web version is no longer maintained), including focus, keyboard, hover, disabled, and responsive states that the change can influence.
- Keep `docs/features.zh-CN.md` (the founder's long-lived feature list) current: any PR that adds, changes or removes a user-visible feature updates it in the same PR, in plain words as the user sees it, and bumps its 最后更新 date.
- Do not use the user as the first acceptance tester. Run the cheapest reliable automated checks first, then perform a real browser acceptance pass on the deployed route when deployment is in scope.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

## Editing Boundary

- Build app-specific UI in `src/Prototype.tsx` and `src/prototype.css`.
- Treat `src/App.tsx`, `src/main.tsx`, `src/styles.css`, `src/mobile/`, `public/assets/iphone/`, `public/assets/android/`, `public/assets/status/`, `vite.config.ts`, `worker/index.js`, and `scripts/prepare-sites-build.mjs` as protected runtime files. Do not edit, replace, remove, or recreate them unless the user explicitly asks to change the mobile runtime itself. For an explicit runtime change, update the affected lock hashes only after verifying the new runtime behavior.
- Run `npm run check:runtime` before preview or handoff. If it fails, restore the protected runtime instead of weakening or bypassing the check.
- `npm run build` preserves the mobile runtime and prepares the static Cloudflare Worker output required by Sites. Before a Sites handoff, confirm `dist/client/index.html`, `dist/server/index.js`, `dist/.openai/hosting.json`, and source `.openai/hosting.json` exist, then run `npm run test:sites`. Do not replace this project with a Vinext starter.

## Runtime Contract

- Preserve the mobile device runtime unless the user's task explicitly asks otherwise. Do not replace it with a standalone page. Visual fidelity applies to app-owned content inside the device screen, not to template-owned device chrome.
- Keep `App` composed around `PhoneFrame` -> `KeyboardProvider`, with `StatusBar`, app content, `HomeIndicator`, and `KeyboardDock` mounted inside the phone frame. `StatusBar` and the iOS home indicator are overlaid device chrome. When the Android keyboard is closed, the app viewport reserves the protected navigation-bar region instead of painting behind it. When the Android keyboard is open, preserve the current full-screen keyboard layout: its asset includes the IME navigation strip and the separate black navigation bar is hidden. iOS screens continue to paint behind the home-indicator area and own their safe-area content padding.
- Preserve the `iPhone` / `Pixel 10` device picker and both calibrated device presets. The Pixel screen is `427 x 952`; its `32 x 32` camera circle and `public/assets/android/navigation-bar.svg` bottom navigation bar are protected device chrome, not app content.
- Preserve the device picker's intentionally lightweight Codex styling in the top-right corner: its trigger wrapper is borderless and transparent, its trigger sizes to content, and its right-aligned menu uses the compact 3px inset plus the specified hairline and elevation shadow layers. Keep the prototype root and default app screen white.
- Preserve `StatusBar` as live device chrome, including its platform-specific typography, source status-icon assets, and spacing. Pixel 10 uses Roboto, Android indicators, and 32px top, left, and right padding. iPhone uses its iOS indicators, system typography, and calibrated spacing. Do not hardcode screenshot times like `9:41` into the status bar, replace its real-time clock, or move status bar content into app markup unless the user explicitly asks for a fixed/mock device time.
- `PhoneFrame` owns the calibrated device frame, screen portal, device picker, camera cutout, and custom cursor. Keep device assets in `public/assets/iphone/` and `public/assets/android/`; if an asset fails to load, repair the asset path or restore the asset instead of removing the frame, keyboard, or image render.
- Use `MobileScroll` directly for simple single-screen prototypes. Use `FlowStack` for conventional multi-screen flows whose routes can own their fixed header and footer; when using it, define each route as a `FlowScreen`: `{ id, header?, headerHeight?, footer?, footerHeight?, render }`, and use `flow.push(screen)`, `flow.pop()`, and `flow.replace(screen)` from `FlowStack` render callbacks or `useFlow()` instead of introducing another router.
- Use `Carousel` for a carousel, horizontal rail, swipeable cards, image or media strip, horizontally scrollable cards, chip rail, or other horizontal collection.
- For a layered app shell—such as a persistent composer, independently presented sheet, pushed/peek sidebar, or app-wide transition—compose directly in `Prototype.tsx` rather than forcing it through `FlowStack`. Keep app-owned fixed chrome as sibling layers outside `MobileScroll`.
- When using `FlowScreen`, put route-owned fixed headers or footers in `FlowScreen.header` or `FlowScreen.footer`. Set `headerHeight` to the visible app-toolbar height; `FlowStack` adds the device's top safe-area/status-bar inset automatically. Do not include `StatusBar` or its height in the header. Set `footerHeight` to the full app-footer height. `FlowScreen.footer` is an overlay, not reserved layout space; screens using it must add their own bottom content padding such as `padding-bottom: calc(var(--flow-footer-height) + var(--mobile-safe-area-height) + 24px)` so final content can scroll above the footer while still painting behind it.
- Render only scrollable content inside `MobileScroll`; it is for content that should move with scroll and rubber-band overscroll. Keep app-owned headers, nav bars, tabs, composers, and overlays outside it. This keeps scroll physics, safe areas, keyboard insets, scrollbars, and drag click suppression active without letting content paint under fixed chrome.
- Buttons, links, cards, and images inside `MobileScroll` should still allow drag scrolling when the pointer moves beyond tap slop. Use `data-scroll-drag="ignore"` only for rare controls that must own the drag gesture themselves.
- Do not add `var(--keyboard-height)` to ordinary screen/content padding inside `MobileScroll`; the scroll viewport already shrinks above the simulated keyboard. For custom fixed composers, search bars, or toast chrome, use `useKeyboardInsets().bottomInset`. It is relative to the app viewport: Android returns `0` while the closed-keyboard viewport already reserves navigation, then returns the keyboard height while open; iOS continues to clear the home indicator while closed and ride directly above the keyboard while open. Do not pin custom bottom chrome to `bottom: 0` or only `keyboardHeight`.
- Use `KeyboardInput`, `KeyboardTextarea`, or `MobileTextField` for every text-entry control. A raw `input` or `textarea` disconnects focus, keyboard animation, safe-area insets, and attached surfaces.
- Use `BottomSheet` for phone-scoped sheets. Its props are `open`, `onOpenChange`, `title`, optional `description`, optional `snap`, and `children`; it renders through the phone screen portal and dismisses the keyboard before opening.

## Horizontal Carousels

- Use `Carousel` for horizontally draggable cards, images, media, chips, or other horizontal collections. Do not recreate these with `overflow-x`, custom pointer handlers, or a generic div.
- `Carousel` can be nested directly inside `MobileScroll`. It owns horizontal gestures and automatically yields vertical gestures to the parent.
- Exception (founder 11-07, "这一排圆形小图标还是有点卡"): the Moments story-bubble row (`.story-bubbles-native` in `MomentsPage`) scrolls natively (`overflow-x: auto; touch-action: pan-x pan-y`, so a vertical swipe on it still scrolls the page) instead of using `Carousel`, because native compositor scrolling measured smoother. Do not convert other rows without the founder asking.
- Never put `data-scroll-drag="ignore"` on or around a `Carousel`; doing so prevents vertical parent scrolling when a gesture begins inside it.
- Do not add CSS scroll snapping to `Carousel`; its runtime owns momentum and release motion.
- Use `data-scroll-drag="ignore"` only when a control must prevent parent scrolling in every drag direction.

See `src/mobile/COMPONENTS.md` for the full component and gesture contract.

## Keyboard Rule

The simulated keyboard is a separate top-layer component. Before presenting anything that behaves like iOS navigation or modal UI, dismiss it first.

Call `keyboard.hide()` before:

- pushing, popping, or replacing FlowStack routes
- opening bottom sheets, action sheets, dialogs, menus, or navigation sheets
- starting transitions where the destination should not inherit text-input focus

`FlowStack` already hides the keyboard for `push`, `pop`, and `replace`. `BottomSheet` already hides it before opening. If you add new modal/sheet/navigation primitives, follow the same rule.

When a composer, search surface, or other keyboard-attached component closes, call `keyboard.hide()` in the same event before changing that component's open state. Position attached surfaces from `useKeyboardInsets()` rather than a separate timer or visibility flag so both dismiss together.

When any text-entry control loses focus, dismiss the simulated keyboard. If the control is custom or does not use the runtime's keyboard-aware fields, handle its blur event and call `keyboard.hide()` explicitly. Keep the keyboard open only when focus is moving directly to another text-entry control that should share the same keyboard session.

## Interaction Rules

- Do not trigger buttons or inputs after a pointer has become a drag. Preserve the drag suppression behavior in `MobileScroll`.
- Do not allow native browser image/file dragging inside the phone frame. Preserve the phone-level `dragstart` suppression and non-draggable image styles so scroll drags that begin on images still scroll the prototype.
- Use `KeyboardInput`, `KeyboardTextarea`, or `MobileTextField` for text entry so the simulated keyboard and safe-area insets stay connected.
- Fixed phone chrome should not animate with pushed screens. Screen content can animate; the status bar, camera cutout, and preview chrome should stay put.
- Keep the keyboard below the home indicator/safe area layer in z-index, and above ordinary app UI while visible.
- Keep the home indicator as the topmost safe-area layer in the z-index above everything else in the prototype.
