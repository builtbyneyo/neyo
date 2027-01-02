# Neyo 2.0 rebuild plan

This is the approved plan for rebuilding Neyo. Each phase ends at a hard gate. No phase starts until the previous phase's gate passes.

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

## Phase 0: Live reference captures

Capture live Grok and Grok Bot at desktop and iPhone sizes, in dark and light mode. Cover every screen, menu, submenu, state, and animation. Reference captures remain private and are never committed to this repository. No UI code is written before this phase is complete.

**Gate:** The complete capture set is checked and approved by the UI design reviewer.

## Phase 1: Clean scaffold with Hermes

Build a clean project scaffold with Hermes connected from the first commit. Every panel shows live data. CI blocks files over 400 lines, duplicate stylesheets, and patch-era names.

**Gate:** The app runs against a real Hermes instance with zero placeholders, confirmed by QA.

## Phase 2: Pixel-perfect interface

Match each screen to its live capture, including layout, colors, fonts, and spacing: home, chat, composer, code blocks, sidebar, settings, model picker, and voice screen. Use Neyo's own logo.

**Gate:** Automated pixel and style comparisons pass, and the UI design reviewer signs off on each screen before it merges.

## Phase 3: Animations and transitions

Match animations frame by frame, including screen slides, sidebar opening, button presses, and loading states.

**Gate:** Side-by-side recordings match, and the UI design reviewer signs off.

## Phase 4: Full Hermes integration

Complete Hermes integration, including sessions, streaming, stopping a response, and model switching. The API key never reaches the browser. Unlisted and invalid requests are refused.

Live voice conversations and dictation drive the voice screen using free, local-first speech. Add file and image attachments; regenerating and editing messages; and searching, renaming, and deleting chats. Provide bots (opening, switching, and creating), memory, routines, and tools through Hermes. The default assistant tone matches Grok's conversational style.

**Gate:** Integration tests and the security review pass. New screens built in this phase also need the UI design reviewer's sign-off.

## Phase 5: Security hardening

Add and verify Content Security Policy, origin checks, link sanitization, safe image loading, and passcode flows, each with permanent tests.

**Gate:** Every known class of bug has an automated test that runs on every pull request, with zero failures.

## Phase 6: Install, access and updates

Support iPhone Home Screen installation and secure remote access over HTTPS, with no paid service required. Provide an easy installer and first-run setup for a fresh Hermes install. Add a one-click updater for Neyo, Hermes, models, and tools, manual by default, with an opt-in automatic check that is off by default. Add opt-in notifications, off by default, and offline handling.

**Gate:** A clean install, an update, and an iPhone install all work on a fresh setup, verified by QA, and the security review passes.

## Phase 7: Full QA sweep

QA checks every menu, button, and gesture, as well as offline mode, a real microphone, and a real iPhone installation. The sweep includes all new features.

**Gate:** Two consecutive clean passes with zero bugs.

## Phase 8: Release

The maintainer tests the app on real devices, followed by the public release. There is no separate beta phase.

**Gate:** The maintainer gives written sign-off.
