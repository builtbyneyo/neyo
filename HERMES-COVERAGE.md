# Hermes 1.1.2 coverage

User-facing capabilities of Hermes 1.1.2, collected from its API server, dashboard routes, gateway methods, CLI and slash commands, and user documentation. Recheck this inventory for every supported Hermes version.

All access goes through the Neyo server's allowlist. The API server does not expose every capability; use Hermes dashboard routes and gateway methods for the rest, or a narrowly allowlisted Hermes CLI command when only the CLI provides it.

Everyday capabilities appear in the main UI. Advanced capabilities appear in settings or menus, following Grok's patterns.

## Chat and sessions

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 1 | Create, resume, continue, and close chats; history and streaming replies | API sessions and chat streams; /v1/runs; hermes chat | Home, sidebar, chat | 4 |
| 2 | Stop, cancel, and interrupt a response | Run stop and cancel; session.interrupt; /stop | Composer | 4 |
| 3 | Copy messages, save chats, and export chats | /copy; session.save; /save; /api/sessions/{id}/export | Message menu; chat menu | 4 |
| 4 | Regenerate, retry, undo, and rewind messages | /retry; /undo; /rewind; session.undo | Message menu | 4 |
| 5 | Branch a whole chat or branch from an earlier message | /api/sessions/{id}/fork; session.branch; session.branch_stored | Chat menu; message menu | 4 |
| 6 | Search chat titles and message text | /api/sessions/search; session_search toolset | Sidebar search | 4 |
| 7 | Rename, pin, archive, hide, and mark chats unread | Session PATCH; session.title; session.archive; session.set_hidden | Sidebar chat menu | 4 |
| 8 | Delete chats, including bulk deletion and empty chats | /api/sessions delete; bulk-delete; empty sessions | Sidebar chat menu; chat list menu | 4 |
| 9 | Reasoning display and reasoning effort | Reasoning streaming; /reasoning | Chat; model picker | 4 |
| 10 | Tool-call progress, results, and detail level | Tool progress events; /verbose | Chat; Settings > Appearance | 4 |
| 11 | Approve or deny risky actions, once or for a session | Run approval; approval.pending; approval.respond; /approve; /deny | Chat approval cards | 4 |
| 12 | Answer clarifying questions and other agent requests | Run clarify; clarify.respond; request.answer | Chat question cards | 4 |
| 13 | Reconnect and recover interrupted runs; discard a lost turn | session.events.since; run resolve-unknown; /discard | Chat recovery messages | 4 |
| 14 | Steer or redirect a running response | /v1/runs/{id}/steer; session.steer; session.redirect | Composer while a response runs | 5 |
| 15 | Queue, replace, and resume queued prompts | /queue; /busy; prompt queue methods | Composer queue | 5 |
| 16 | Background prompts and side questions | /bg; /btw; prompt.background; prompt.btw | Composer tools menu; chat side panel | 5 |
| 17 | Slash commands, quick commands, command palette, and help | commands.catalog; complete.slash; command.dispatch; /help; /palette | Composer slash menu; command palette | 5 |
| 18 | References to files, folders, git diffs, and URLs | Context references (@); complete.path | Composer @ menu | 5 |
| 19 | Prompt history and expanded prompt composition | prompt.history.*; /prompt | Composer | 5 |
| 20 | Message reactions, timestamps, and response details | message.react; /timestamps; /footer; /statusbar | Message menu; Settings > Appearance | 5 |
| 21 | Suggestions, tours, and tips | /suggestions; desktop_ui toolset | Chat suggestions | 5 |
| 22 | Goals and subgoals across turns | /goal; /subgoal | Chat menu > Goal | 5 |
| 23 | Todo lists | todo toolset | Chat progress panel | 5 |
| 24 | Import chats from other agents on user request | /api/sessions/import; session.foreign.*; hermes sessions adopt | Sidebar menu > Import | 5 |
| 25 | Chat timeline, status, and statistics | Session timeline; /api/sessions/stats; session.status | Chat menu > Details | 5 |
| 26 | Chat retention and automatic pruning | hermes sessions; /api/sessions/prune; /autoprune | Settings > Data | 5 |
| 27 | Working directory for a chat | /api/chat/workspaces; session.cwd.set; session.workspace.move | Chat menu > Working folder | 5 |

## Context, models and usage

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 28 | Context usage and breakdown by category | session.context_breakdown; session.usage; /context | Chat context indicator | 5 |
| 29 | Automatic and manual context compression | session.compress; /compress | Chat context indicator; Settings > Advanced | 5 |
| 30 | Context files and generated repository instructions | /init; context files; /context | Chat context indicator; bot settings | 5 |
| 31 | Switch models per chat and set the default model | /api/model/options; session model lock; hermes model | Model picker | 4 |
| 32 | Local model catalog, downloads, loading, unloading, and hardware status | /api/local-models/* | Model picker; Settings > Models | 5 |
| 33 | Model provider sign-in and sign-out | /api/providers/oauth/*; hermes auth | Settings > Models | 5 |
| 34 | Custom model endpoints and alternative agent runtimes | /api/providers/custom-endpoints; hermes codex-runtime | Settings > Models > Advanced | 5 |
| 35 | Auxiliary models, fallback providers, and provider routing | /api/model/auxiliary; hermes fallback; provider routing settings | Settings > Models > Advanced | 5 |
| 36 | Mixture of Agents and fast mode | /api/model/moa; /moa; /fast | Model picker; Settings > Models | 5 |
| 37 | Custom model aliases | Custom model aliases; /model | Model picker; Settings > Models | 5 |
| 38 | Token usage for each chat | Session input and output tokens | Chat context indicator | 4 |
| 39 | Usage and cost analytics, insights, and rate limits | /api/analytics/usage; /api/analytics/models; insights.get; hermes usage | Settings > Usage | 5 |

## Files, media and voice

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 40 | File, image, PDF, media, and clipboard attachments | /api/chat/file-upload; file.attach; image.attach; pdf.attach; media.attach; clipboard.paste | Composer attachments | 4 |
| 41 | Library of uploaded files, generated artifacts, and media | /api/files; /api/media; deliverable mode; desktop artifacts | Sidebar > Library | 5 |
| 42 | Browse, preview, edit, create, rename, download, and delete files | /api/files/*; /api/fs/* | Library; chat side panel | 5 |
| 43 | Read documents such as PDFs, Office files, and notebooks | Document extraction; read_file | Chat; Library previews | 5 |
| 44 | Export reports | /api/fs/export-report | Library menu; chat menu | 5 |
| 45 | Image understanding, generation, and annotation | vision; image_gen; image.generate; desktop_ui annotation | Chat; composer tools menu | 5 |
| 46 | Video understanding, generation, and editing | video; video_gen | Chat; composer tools menu | 5 |
| 47 | Web search, page extraction, and X search | web; x_search | Composer tools menu; chat sources | 5 |
| 48 | Live voice conversations, dictation, and read-aloud | /api/audio/*; voice.*; /voice | Composer; message read-aloud | 4 |
| 49 | Speech providers, voice selection, and audio settings | /api/audio/voice-config; voice and TTS settings | Settings > Voice | 5 |
| 50 | Wake word for hands-free voice | /wake; wake.* | Settings > Voice | 5 |

## Bots, memory and skills

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 51 | List, open, create, edit, and switch bots through Hermes profiles | /api/profiles/*; /p/{profile}/; profiles.* | Bots; sidebar | 4 |
| 52 | Bot personality and instructions | /api/profiles/{name}/soul; /personality | Bot settings | 4 |
| 53 | Bot avatars, descriptions, per-bot models, and deletion | profiles.set_asset; profile PATCH and DELETE; profile model route | Bot settings | 5 |
| 54 | Direct messages between bots | Bot mode; bot_delivery.list; agent-to-agent tools | Bots > Messages | 5 |
| 55 | Export, import, clone, and distribute bots | Profile export and import routes; profile distributions | Bot settings; Bots menu | 5 |
| 56 | View and manage agent memory and user memory | /memory; memory toolset; /api/memory | Settings > Memory | 4 |
| 57 | Approve or discard pending memory writes | /api/memory/pending | Chat; Settings > Memory | 4 |
| 58 | External memory providers and resetting memory | /api/memory/provider; /api/memory/providers/*; /api/memory/reset | Settings > Memory | 5 |
| 59 | Learning journey, memory graph, and self-improvement review | /journey; /api/learning/*; /refine | Settings > Memory > Learning | 5 |
| 60 | Browse, search, enable, and disable skills | /v1/skills; /api/skills; /api/skills/toggle | Composer slash menu; Settings > Skills | 4 |
| 61 | Install, preview, scan, update, edit, publish, lock, and remove skills | /api/skills/*; /api/skills/hub/*; hermes skills | Settings > Skills | 5 |
| 62 | Invoke skills from chat, learn skills, and approve skill changes | Dynamic skill commands; /learn; /skills | Composer slash menu; chat approval cards | 5 |
| 63 | Skill bundles | hermes bundles; /bundles | Settings > Skills | 5 |
| 64 | Automatic skill curation | /api/curator; hermes curator | Settings > Skills > Advanced | 5 |
| 65 | Connectors, multiple connector accounts, and per-agent policies | connectors.* | Composer tools menu; Settings > Connectors | 4 |
| 66 | MCP servers: catalog, add, enable, choose tools, test, reload, and remove | /api/mcp/*; mcp.*; /reload mcp | Settings > Connectors | 4 |
| 67 | Tools and toolsets | /v1/toolsets; /api/tools/toolsets | Composer tools menu; Settings > Tools | 4 |
| 68 | Tool providers, tool models, and per-platform tool settings | /api/tools/toolsets/{name}/*; hermes tools | Settings > Tools > Advanced | 5 |

## Automation and agents

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 69 | Create, edit, run, pause, resume, and delete routines | /api/jobs; /api/cron/jobs; /cron | Routines | 4 |
| 70 | Routine history, cancellation, blueprints, and delivery targets | /api/cron/jobs/{id}/runs; /api/cron/delivery-targets; /blueprint | Routines | 5 |
| 71 | Loops and heartbeat prompts within a chat | /loop; /heartbeat | Chat menu > Repeat | 5 |
| 72 | Kanban tasks, boards, comments, attachments, and workers, including boards across projects and gateways | kanban plugin; hermes kanban; /kanban | Bots menu > Tasks | 5 |
| 73 | Pause and resume all automation | hermes pause; hermes resume; /pause | Routines menu; Settings > System | 5 |
| 74 | Subagent activity | Subagent events; subagent.list | Chat | 4 |
| 75 | Steer, interrupt, and inspect subagents; configure delegation | subagent.*; delegation.*; /api/delegation/* | Chat > Subagents; Settings > Agents | 5 |
| 76 | Independent review of completed work | /review | Message menu | 5 |
| 77 | Agent web browsing | browser toolset; browser.manage | Chat tool activity | 4 |
| 78 | Watch and control a bot's browser or screen | /api/display/ws; display.*; bot screen | Chat side panel | 5 |
| 79 | Computer use and permissions | /api/tools/computer-use/*; hermes computer-use | Chat tool activity; Settings > Tools | 5 |
| 80 | Terminal, console, code execution, and background processes | terminal; code_execution; process.*; /api/pty; /api/console | Chat tool activity; Settings > Advanced > Terminal | 5 |
| 81 | Terminal backends and sandboxes, including local, Docker, SSH, and cloud | /api/tools/terminal/* | Settings > Advanced > Execution | 5 |
| 82 | Checkpoints, file history, diffs, and restoring files | rollback.*; hermes checkpoints; /rollback | Chat menu > Checkpoints | 5 |
| 83 | Execute tasks on the user's computer from a remote agent | Execution on this computer | Settings > Advanced > Execution | 5 |
| 84 | Webhooks and event subscriptions | /api/webhooks; hermes webhook | Settings > Automation | 5 |
| 85 | Event hooks and approval of hooks | /api/ops/hooks; hermes hooks | Settings > Automation | 5 |
| 86 | Batch processing of prompts | Batch processing; batch_runner | Settings > Advanced | 5 |

## Messaging

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 87 | Install, enable, pause, and test messaging platforms; control the gateway | /api/messaging/platforms; /platforms; hermes gateway | Settings > Messaging | 5 |
| 88 | Send messages through a platform and hand off a chat | hermes send; handoff.*; /handoff | Chat menu > Send to | 5 |
| 89 | Pairing, allowed users, home channels, topics, and muting | /api/pairing; /sethome; /topic; /mute; /whoami | Settings > Messaging | 5 |
| 90 | Messaging for multiple bots | Multi-profile gateways | Settings > Messaging | 5 |
| 91 | Telegram, WhatsApp, Weixin, and Signal | Messaging docs; Telegram and WhatsApp onboarding routes | Settings > Messaging | 5 |
| 92 | Email, Matrix, ntfy, IRC, SimpleX, and Raft | Messaging docs | Settings > Messaging | 5 |
| 93 | Discord, Slack, Google Chat, Microsoft Teams, and Teams meetings | Messaging docs; Microsoft Graph webhooks | Settings > Messaging | 5 |
| 94 | WhatsApp Cloud API, SMS, LINE, Feishu/Lark, DingTalk, WeCom, QQ, and Yuanbao | Messaging docs | Settings > Messaging | 5 |
| 95 | BlueBubbles, Photon, Mattermost, Home Assistant, Buzz, and A2A | Messaging docs; plugins/platforms | Settings > Messaging | 5 |
| 96 | Shared messaging relay and linked accounts | /api/messaging/relay | Settings > Messaging | 5 |
| 97 | Spotify and Google Workspace integrations | Spotify and Google Workspace docs | Settings > Connectors | 5 |

## Extensions and settings

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 98 | Plugins: catalog, install, enable, disable, update, and remove | Dashboard plugin routes; plugins.*; hermes plugins | Settings > Plugins | 5 |
| 99 | Plugin pages and interface extensions | Dashboard and desktop plugins | Settings > Plugins | 5 |
| 100 | Built-in disk cleanup, security guidance, and achievements | Built-in plugins; achievements plugin | Settings > Plugins | 5 |
| 101 | Animated pets and pet generation | hermes pets; pet.* | Settings > Appearance | 5 |
| 102 | Themes, fonts, skins, and language packs | /api/dashboard/theme; /api/dashboard/font; i18n.*; /skin | Settings > Appearance | 5 |
| 103 | Keyboard shortcuts and quick entry | Desktop keyboard navigation; Quick Entry | Command palette; Settings > Shortcuts | 5 |
| 104 | Tabs, panes, and compact floating chat | Desktop windows, tabs, panes, and HUD mode | Chat menu > View | 5 |
| 105 | Notifications, inbox, and mobile device tools | Session notifications; inbox.*; mobile_device | Settings > Notifications | 7 |
| 106 | Hermes configuration, defaults, validation, and migration | /api/config; config.get; config.set; hermes config | Settings > Advanced | 5 |
| 107 | Managed and remote configuration | Managed scope; remote config | Settings > Advanced | 5 |
| 108 | Saved approval rules and approval modes | /approvals; /yolo; approval.save_rule; hermes approvals | Settings > Security | 5 |
| 109 | Credential vault for saved logins and addresses | vault.*; hermes vault | Settings > Security | 5 |
| 110 | External secret managers and credential pools | hermes secrets; /api/credentials/pool | Settings > Security | 5 |
| 111 | Outbound network restrictions and egress proxy | hermes egress; /api/egress/status | Settings > Security | 5 |
| 112 | Language server diagnostics for code | hermes lsp | Settings > Advanced | 5 |
| 113 | Security and dependency audits | /api/ops/security-audit; hermes security audit | Settings > Security | 5 |

## System, connections and maintenance

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 114 | Hermes health and connection status | /health; /api/status | Sidebar connection status | 1 |
| 115 | Hermes version and capability discovery | /v1/capabilities; /version; gateway.capabilities | Sidebar; Settings > About | 4 |
| 116 | Sign in to a Hermes gateway | /api/auth/*; dashboard authentication | Settings > Connections | 5 |
| 117 | Multiple Hermes gateways and machines | /api/gateway-connections; hermes machines | Settings > Connections | 5 |
| 118 | Peer agents on other machines | hermes peer; a2a.forward | Settings > Connections | 5 |
| 119 | Start, stop, restart, and drain gateways | /api/gateway/*; /restart | Settings > System | 5 |
| 120 | Back up, restore, and transfer Hermes data | hermes backup; hermes import; ops backup and transfer routes | Settings > Data | 5 |
| 121 | Import setups from other agents on user request | hermes migrate; hermes import-agent; hermes claw | Settings > Data | 5 |
| 122 | Logs, system statistics, diagnostics, and doctor | /api/logs; /api/system/stats; /api/ops/doctor; hermes dump; hermes prompt-size | Settings > System | 5 |
| 123 | Export debugging reports | /api/ops/dump; /api/ops/debug-share; /debug | Settings > System | 5 |
| 124 | Session storage recovery and gateway migration | Session storage recovery; /api/gateway/migrate/* | Settings > System | 5 |
| 125 | Serve other apps through the API server, ACP, MCP server, or subscription proxy | hermes serve; hermes acp; mcp-serve; hermes proxy | Settings > Advanced > Integrations | 5 |
| 126 | Hermes Cloud machines, agents, portal account, and tool gateway | /api/cloud/*; hermes cloud; hermes portal | Settings > Connections | 5 |
| 127 | Account billing, subscriptions, and free-tier status | billing.*; subscription.*; free_tier.* | Settings > Account | 5 |
| 128 | Hermes shared metrics consent | /api/shared-metrics/consent; shared_metrics.* | Settings > Privacy | 5 |
| 129 | Setup wizard and first-run onboarding | hermes setup; setup.status; onboarding.* | First-run setup | 7 |
| 130 | Install Hermes natively, in containers, or through package managers | Installation docs; hermes pm | Installer; first-run setup | 7 |
| 131 | Check, apply, and cancel Hermes updates; manage packages and update channels | /api/hermes/update*; hermes update; hermes pm | Settings > Updates | 7 |
| 132 | Remote and mobile web access | hermes webapp; /api/webapp-access/* | Settings > Remote access | 7 |
| 133 | Uninstall Hermes | hermes uninstall | Uninstaller | 7 |

## Flagged: equivalents of previously cut features

| # | Hermes capability | Hermes source | Neyo location | Phase |
|---|---|---|---|---|
| 134 | Group chats and hosted rooms, including invitations and members on other machines | groups.*; room links; bot mode groups | Bots > Groups (pending decision) | 5 |
| 135 | Projects: named multi-folder workspaces and grouping of chats | projects.*; /api/profiles/projects/tree; hermes project | Sidebar > Projects (pending decision) | 5 |
| 136 | Implementation plans for building software | /plan | Chat menu > Plan (pending decision) | 5 |
| 137 | Git status, diffs, commits, branches, pull requests, and worktrees | /api/git/*; hermes worktree; /diff; /worktree | Chat side panel > Code review (pending decision) | 5 |
| 138 | Verify a project's build, tests, and startup | hermes verify; verification.status | Chat menu > Verify project (pending decision) | 5 |
| 139 | Live previews of generated pages and artifacts | desktop_ui preview tools; preview.restart | Chat side panel > Preview (pending decision) | 5 |

## Conflicts with standing decisions

Neyo never asks users to paste tokens, API keys, client IDs, or server addresses. Existing connections already configured in Hermes can still be shown and used. The following need the maintainer's written decision before the Phase 5 gate.

- **Group rooms, Projects, and Build mode:** Hermes has group chats and hosted rooms, projects, and development features close to Build mode: implementation plans, Git review and worktrees, project verification, and live previews. These were previously cut for 1.0. Phase 5 is the proposed phase; they are not built unless the maintainer approves them in writing.
- **Messaging platforms requiring developer credentials:** Discord, Slack, Google Chat, Microsoft Teams and Teams meetings, Microsoft Graph webhooks, WhatsApp Cloud API, SMS, LINE, Feishu/Lark, DingTalk, WeCom and WeCom Callback, QQ, Yuanbao, Home Assistant, and BlueBubbles require a token, app or client ID, or service credentials. Buzz uses a private key. A2A can use bearer tokens.
- **Messaging platforms with alternatives or conditions:** Telegram supports Create with QR as well as a manual bot token. WhatsApp, Signal, and Weixin support QR pairing. Photon supports device-code sign-in. Matrix supports username and password as well as an access token. Email may require an app password. ntfy uses an optional token for private topics. The shared relay for Telegram, Discord, and Slack is documented for hosted Team Gateway.
- **Other credentials:** API-key model providers and tool providers, MCP servers that use API keys or a user-supplied OAuth client, some memory providers and secret managers, webhooks, peer gateways, and access to the Hermes API server. Access keys for the API server remain on the Neyo server and are never shown in the browser.
- **Free only:** Paid subscriptions, billing, some cloud services, and providers that require payment conflict with this decision unless a free option is available.
- **No tracking:** Hermes shared metrics and uploaded diagnostics conflict with this decision. Neyo keeps them off.
- **Fresh start:** Neyo imports no data automatically. Importing chats, bots, or backups happens only when the user requests it.

## Internal plumbing excluded

- Health probes for internal services, socket tickets, heartbeats, client capability negotiation, and event transport: connection mechanics.
- Worker registration, relay delivery queues, bot relay synchronization, and storage ownership backfill: internal coordination between Hermes processes.
- Alternative transport endpoints and deprecated command aliases: duplicate ways to reach capabilities already mapped above.
- Static dashboard assets and terminal-only redrawing: details of Hermes' own interfaces.
- Shell completion: convenience for operating Hermes from a terminal.
- Developer SDKs, tests, and evaluation harnesses: tools for developing Hermes.
- Prompt caching and other automatic engine behavior: no separate user control is needed.
