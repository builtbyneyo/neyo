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
- Standing decisions: free only, everything runs inside Hermes, no tracking, a fresh start with no imported data, no personal data, no beta, and the MIT license. Group rooms, Projects, and Build mode are out of scope. Connectors use 1-click OAuth or email and password, never pasted tokens, client IDs, or server addresses. The public voice name is "Neyo Voice".

## Phase 0: Live reference captures

Capture live Grok and Grok Bot at desktop, tablet, and iPhone sizes, in dark and light mode. Cover every screen, menu, submenu, state, and animation. Reference captures remain private and are never committed to this repository. No UI code is written before this phase is complete.

**Gate:** Evidence: a private capture index listing every required screen, size, theme, and state. Sign-off: the UI design reviewer. Zero gaps and zero open bugs.

## Phase 1: Clean scaffold with Hermes

Build a clean project scaffold with Hermes connected from the first commit. Every panel shows live data. CI blocks files over 400 lines, duplicate stylesheets, and patch-era names. Pin the supported Hermes version, starting with Hermes 1.1.2, and show a clear message when the connected Hermes version is not supported.

**Gate:** Evidence: a QA run log showing the app against a real Hermes instance, with zero placeholders, plus the unsupported-version message. Sign-off: QA. Zero open bugs.

## Phase 2: Pixel-perfect interface

Match each screen to its live capture, including layout, colors, fonts, and spacing: home, chat, composer, code blocks, sidebar, settings, model picker, and voice screen. Use Neyo's own logo. Cover desktop, tablet, and iPhone layouts, and Android in a mobile browser.

**Gate:** Evidence: automated pixel and style comparison reports for each screen and layout. Sign-off: the UI design reviewer, for each screen, before it merges. Zero open bugs.

## Phase 3: Animations and transitions

Match animations frame by frame, including screen slides, sidebar opening, button presses, and loading states.

**Gate:** Evidence: side-by-side recordings for each animation. Sign-off: the UI design reviewer. Zero open bugs.

## Phase 4: Full Hermes integration

Complete Hermes integration, including sessions, streaming, stopping a response, and model switching. The API key never reaches the browser. Unlisted and invalid requests are refused.

Live voice conversations, dictation, and read-aloud drive the voice screen using free, local-first speech, and the public voice name is "Neyo Voice". Add file and image attachments; copying a message; and regenerating and editing messages where Hermes supports them, using a branch when Hermes cannot replace a message in place. Add searching, renaming, pinning, archiving, marking unread, and deleting chats. Provide bots from Hermes profiles (opening, switching, creating, and editing personality), memory actions Hermes supports, routines, skills, and tools through Hermes. The default assistant tone matches Grok's conversational style.

Also show what Hermes 1.1.2 provides: reasoning, tool-call progress, approval prompts for risky actions, clarifying questions, subagent progress, session branching, chat export, and token usage for each chat. Connectors go through Hermes, using 1-click OAuth or email and password only. Recover from a dropped connection or a Hermes restart by keeping the draft, showing a clear error, and offering retry, without sending a message twice. Support keyboard navigation, visible focus, and screen-reader labels. Leave out any control that has no working Hermes function behind it.

**Gate:** Evidence: integration test results for every item in this phase, and the security review. Sign-off: QA and the security reviewer, plus the UI design reviewer for each new screen. Zero open bugs.

## Phase 5: Security hardening

Add and verify Content Security Policy, origin checks, link sanitization, safe image loading, and passcode flows, each with permanent tests. Neyo listens on localhost by default. Any non-local or remote exposure requires sign-in before any page or API responds, and a sign-out stays revoked after a restart.

**Gate:** Evidence: the list of security tests, each running on every pull request. Sign-off: the security reviewer. Zero failures and zero open bugs.

## Phase 6: Install, access and updates

Support iPhone Home Screen installation and secure remote access over HTTPS, with no paid service required. Remote access requires sign-in. The service worker never caches private API responses. Provide an easy installer, first-run setup for a fresh Hermes install, and an uninstaller that asks before removing user data, on Windows, macOS, and Linux. Add a one-click updater for Neyo, Hermes, models, and tools, manual by default, with an opt-in automatic check that is off by default. The updater verifies checksums, backs up first, moves Hermes only to versions that passed Neyo's tests, and rolls back automatically if the update fails. Add opt-in notifications, off by default, and offline handling. Every feature added after Phase 5 gets the Phase 5 security checks and a security review before this gate.

**Gate:** Evidence: logs of a clean install, an update, a failed update that rolls back, an uninstall, and an iPhone install, on Windows, macOS, and Linux, from a fresh setup, plus the security review. Sign-off: QA and the security reviewer, plus the UI design reviewer for each new screen. Zero open bugs.

## Phase 7: Full QA sweep

QA checks every menu, button, and gesture, as well as offline mode, a real microphone, and a real iPhone installation. The sweep includes all new features, accessibility, keyboard use, tablet and Android layouts, reconnect and error recovery, and recorded performance budgets, on Windows, macOS, and Linux. Every item QA checks is built in an earlier phase. Test chats are deleted after the run.

**Gate:** Evidence: two consecutive clean pass records, each naming the commit, with no code change between them. Sign-off: QA. Zero open bugs.

## Phase 8: Release

The maintainer tests the app on real devices, followed by the public release. There is no separate beta phase. The release includes the MIT license, README, security policy, contributing guide, changelog, third-party notices, checksums, and a versioned release. No dead or unwired control ships. The public download is checked on a clean machine.

**Gate:** Evidence: the release checklist for the exact release commit, including the public download check. Sign-off: the maintainer, in writing. Zero open bugs, and no dead or unwired controls.
