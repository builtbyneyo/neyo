# Neyo 2.0 rebuild plan

This is the approved plan for rebuilding Neyo. Each phase ends at a hard gate. No phase starts until the previous phase's gate passes. Phases are never skipped or reordered. A change to this plan needs the maintainer's written approval and a pull request.

## Rules for every phase

- Every change is made on its own branch and submitted through a pull request.
- Direct pushes to `main` are not allowed. Repository rules enforce this.
- No pull request is merged without an approving review from a different account (`neyo-review`) and passing `ci` and `personal-data-scan` checks.
- No one reviews their own work.
- The local model, Muse, with high reasoning writes code whenever its quality matches the required standard. Quality is never sacrificed.
- Nothing is called done without a real test.
- No placeholders, fake data, tracking, or telemetry, ever.
- Neyo must match Grok and Grok Bot in appearance and behavior on desktop and mobile, using Neyo's own logo. References come from the live apps.
- Every root cause of a bug gets a permanent automated check so the bug cannot return. Fixes stay small, with no unused code.
- Every new screen, in any phase, needs the UI design reviewer's sign-off before it merges.
- A gate passes only when its named evidence is recorded against the exact commit, the named reviewer signs off, and zero bugs are open.
- Standing decisions: everything runs inside Hermes, a fresh start with imports only when the user asks, no personal data, and the MIT license. Neyo itself is free; users may optionally connect paid providers with their own accounts, and nothing paid is required. Hermes shared metrics and uploaded diagnostics stay off. Connections prefer 1-click OAuth, QR, device, or email and password sign-in. The public voice name is "Neyo Voice".
- Every user-facing Hermes capability is covered in [HERMES-COVERAGE.md](HERMES-COVERAGE.md), with no unexplained gaps. Only internal plumbing may be excluded, with a one-line reason. Recheck the inventory for each supported Hermes version. A gate cannot pass with an unmapped item, and each phase's capabilities must be working before its gate passes. Everyday features go in the main UI; advanced features go in settings or menus, following Grok's patterns.

## Phase 0: Live reference captures (complete)

Capture live Grok and Grok Bot at desktop and iPhone sizes, in dark and light mode. Cover every screen, menu, submenu, state, and animation. Reference captures remain private and are never committed to this repository. No UI code is written before this phase is complete.

**Gate:** The complete capture set is checked and approved by the UI design reviewer.

## Phase 1: Clean scaffold with Hermes (complete)

Build a clean project scaffold with Hermes connected from the first commit. Every panel shows live data. CI blocks files over 400 lines, duplicate stylesheets, and patch-era names.

**Gate:** The app runs against a real Hermes instance with zero placeholders, confirmed by QA.

## Phase 2: Pixel-perfect interface

Match each screen to its live capture, including layout, colors, fonts, and spacing: home, chat, composer, code blocks, sidebar, settings, model picker, and voice screen. Use Neyo's own logo. Cover desktop and iPhone layouts.

**Gate:** Evidence: automated pixel and style comparison reports for each screen and layout. Sign-off: the UI design reviewer, for each screen, before it merges. Zero open bugs.

## Phase 3: Animations and transitions

Match animations frame by frame, including screen slides, sidebar opening, button presses, and loading states.

**Gate:** Evidence: side-by-side recordings for each animation. Sign-off: the UI design reviewer. Zero open bugs.

## Phase 4: Full Hermes integration

Complete Hermes integration, including sessions, streaming, stopping a response, and model switching. The API key never reaches the browser. Unlisted and invalid requests are refused. Pin the supported Hermes version, starting with Hermes 1.1.2, and show a clear message when the connected Hermes version is not supported.

Live voice conversations, dictation, and read-aloud drive the voice screen using free, local-first speech. Add file and image attachments; copying a message; and regenerating and editing messages through Hermes. Add searching, renaming, pinning, archiving, marking unread, and deleting chats. Provide bots from Hermes profiles (opening, switching, creating, and editing personality), memory actions Hermes supports, routines, skills, and tools through Hermes. The default assistant tone matches Grok's conversational style.

Also show what Hermes 1.1.2 provides: reasoning, tool-call progress, approval prompts for risky actions, clarifying questions, subagent progress, session branching, chat export, and token usage for each chat. Connectors go through Hermes. Recover from a dropped connection or a Hermes restart by keeping the draft, showing a clear error, and offering retry, without sending a message twice. Support keyboard navigation, visible focus, and screen-reader labels. Leave out any control with no working function behind it.

**Gate:** Evidence: integration test results for every item in this phase, and the security review. Sign-off: QA and the security reviewer, plus the UI design reviewer for each new screen. Zero open bugs.

## Phase 5: Additional Hermes integration

Build all Phase 5 capabilities in HERMES-COVERAGE.md through Hermes, including the Library, context usage, messaging gateways, usage and cost analytics, group chats, projects, and the development tools in items 134–139.

**Gate:** Evidence: integration test results for every Phase 5 capability in HERMES-COVERAGE.md, the rechecked inventory, and the security review. Sign-off: QA and the security reviewer, plus the UI design reviewer for each new screen. Zero open bugs.

## Phase 6: Security hardening

Add and verify Content Security Policy, origin checks, link sanitization, safe image loading, and passcode flows, each with permanent tests. Neyo listens on localhost by default. Any non-local or remote access requires sign-in before any page or API responds, except the sign-in page and its assets. Sign-in attempts are rate limited, uploaded files are handled safely, and a sign-out stays revoked after a restart. Tokens, API keys, client IDs, and server addresses may be entered only in an advanced settings area, and only when no simpler sign-in exists. Stored secrets stay on the server and are never shown again in the browser.

**Gate:** Evidence: the list of security tests, each running on every pull request. Sign-off: the security reviewer. Zero failures and zero open bugs.

## Phase 7: Install, access and updates

Support iPhone Home Screen installation and secure remote access over HTTPS, with no paid service required. Remote access requires sign-in. The service worker never caches private API responses. Provide an easy installer, first-run setup for a fresh Hermes install, and an uninstaller that asks before removing user data, on Windows, macOS, and Linux. Add a one-click updater for Neyo, Hermes, models, and tools, manual by default, with an opt-in automatic check that is off by default. The updater verifies checksums, backs up first, moves Hermes only to versions that passed Neyo's tests, and rolls back automatically if the update fails. Add opt-in notifications, off by default, and offline handling. Take live tablet captures, then build tablet layouts and Android in a mobile browser. Meet these performance budgets: first load under 2 seconds on a local network, interactions respond within 100 ms, and long chats (500 messages) scroll smoothly. Every feature added after Phase 6 gets the Phase 6 security checks and a security review before this gate.

**Gate:** Evidence: from fresh setups, logs of a clean install, an update, a failed update that rolls back, and an uninstall on each of Windows, macOS, and Linux; a log of an iPhone install against one of them; comparison reports for the tablet and Android layouts; performance measurements meeting the budgets; plus the security review. Sign-off: QA and the security reviewer, plus the UI design reviewer for each new screen. Zero open bugs.

## Phase 8: Full QA sweep

QA checks every capability in HERMES-COVERAGE.md, every menu, button, and gesture, as well as offline mode, a real microphone, and a real iPhone installation. The sweep includes all new features, accessibility, keyboard use, tablet and Android layouts, reconnect and error recovery, and the Phase 7 performance budgets, on Windows, macOS, and Linux. Every item QA checks is built in an earlier phase. Test chats are deleted after the run.

**Gate:** Evidence: two consecutive clean pass records, each naming the commit, with no code change between them. Sign-off: QA. Zero open bugs.

## Phase 9: Release

The maintainer tests the app on real devices, followed by the public release. There is no separate beta phase. The release includes the MIT license, README, security policy, contributing guide, changelog, third-party notices, checksums, and a versioned release. No dead or unwired control ships. Right after publishing, the public download is checked on a clean machine; the release is not called done until this check passes.

**Gate:** Before publishing. Evidence: the release checklist for the exact release commit. Sign-off: the maintainer, in writing. Zero open bugs, and no dead or unwired controls.

## Later

Out of scope for this release: signed releases.
