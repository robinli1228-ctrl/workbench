English | [Simplified Chinese](README.zh-CN.md)

# Agent Workbench

**Turn your coding CLIs into one team across accounts and machines.**

Agent Workbench is a self-hosted workspace where **Codex, Claude Code, Grok Build, and Antigravity** work together. Give the team a goal, assign responsibilities, and let the CLIs pass work from planning through implementation, review, and testing. Each role runs on a device you choose, using that device's own CLI login, model, tools, and project folder.

For example, Claude Code can develop a plan, Codex can implement it, and Grok or Antigravity can review the result. Review feedback goes back to the implementer, who fixes the issues and returns the work for another check. Each role can continue its own conversation while the team moves the task forward.

Workbench keeps assignments, feedback, code deliveries, and artifacts in one project conversation. It coordinates the native CLIs; it does not replace their accounts or move a vendor's session between devices.

> Development preview (`0.4.0`), intended for a single trusted operator or a small trusted team. Workbench drives native CLIs; model access, billing, and quotas follow each provider's terms. See [current boundaries](#limitations-and-roadmap).

Unsent group and Sessions-page text stays available while switching chats within the open page. Refreshing or reopening starts with an empty composer. A submitted request whose receipt is still unknown keeps its original identifier for verification.

## From individual assistants to a working team

Using several coding assistants often means copying the same requirements into different terminals, forwarding review comments, finding the right code version, and asking who is waiting for whom.

Workbench makes those handoffs part of the project workflow:

- **Take turns on the same task.** Pass a plan to an implementer, send the implementation for review, and return feedback for revision.
- **Split independent work.** Assign separate parts of a project to different roles, subject to device capacity and workspace rules.
- **Review across models.** Ask other roles to inspect an implementation independently, then send the findings back to its author.
- **Hand off directly across devices.** A role can assign work to a role on another Worker without a manager turn in between; the answer returns to the caller. A queued recipient's wait starts when its execution begins, with a bounded grace period if it never starts.
- **Keep the next step visible.** Track assignments, pending replies, task records, and execution details in one place.

Address a role directly with `@role`, or ask the project manager to coordinate the work. A role combines a device, CLI, model, reasoning setting, and responsibility. Changing its model or reasoning setting on the same device and CLI updates queued work for that role; an active turn finishes with its original settings. You choose the team and its workflow.

A Worker logs launch steps that wait five seconds, including the path for directory checks. Launch file preparation has a 60-second shared deadline. A timeout fails that run before model input and frees its slot after its owned preparation process exits. A late file response is logged and cannot restart the run.

## A typical collaboration

Ask the manager:

> Add a quotation import feature. Agree on a plan, assign implementation, have two other roles review it independently, then test the fixes and report the result. Do not merge or deploy.

The team can work through the following cycle:

```mermaid
flowchart LR
    Request[Your request] --> Plan[Plan]
    Plan --> Build[Implement]
    Build --> Review[Independent reviews]
    Review -->|Changes requested| Build
    Review -->|Ready to verify| Test[Test]
    Test -->|Issues found| Build
    Test -->|Verified| Report[Report and artifacts]
```

| Stage | Example role | What it passes on |
| --- | --- | --- |
| Plan | Claude Code as manager | Scope, acceptance criteria, and assignments |
| Implement | Codex as developer | Code version, changes, and self-check results |
| Review | Grok and Antigravity as reviewers | Independent findings against the assigned version |
| Revise | Original developer | Fixes and responses to review findings |
| Verify and report | Tester and manager | Test evidence, artifacts, and remaining issues |

These are example assignments, not fixed vendor roles. Any supported CLI can take a suitable responsibility. Handoffs carry task instructions, code versions, artifacts, and feedback; the CLIs keep their own native sessions. The manager can coordinate the next step through Workbench's collaboration tools. Merge, deployment, and other production actions require separate explicit authorization.

## What you can do

### Ask one assistant about everything

On a phone, open the project list and tap **Assistant** at the bottom. On desktop, use the headset beside the workbench's name. In one conversation it looks up every group chat, session, task, project's notes and files on any device, and gives you advice. Choose its device, CLI and model under Settings → Assistant, where you also write the assistant instructions it always follows. Ask it for a chat or session and your page goes there; it also makes new sessions, group chats and projects for you. It has full access to every device, so only the owner can use it; share links never reach it.

Switch on WeChat notifications under Settings → Plugins and scan a code, and the same conversation continues on your phone. The assistant then tells you what matters by itself: questions that wait for you (answer with a letter such as `4A`), failures nobody picked up, long work that is finished, and one daily summary of the rest. Say something about a numbered item, or name a chat or session, and it passes your words on; tell it to stop work or to change a setting, such as a role's model or a project's device access, and it does. Rules you give it ("you decide these from now on") let it answer such questions for you. Ask for a picture, a video or a file on any of your devices and it arrives in the chat, sent straight from that device; for an HTML report it can give you a link that opens on the phone without signing in and ends after 15 days.

Give it scheduled tasks too, as many as you like, by just telling it ("every morning at 8, look up …, write to me only if …"); it sets them up and changes them when you say so. It decides by what you asked whether something is worth a WeChat message, and says nothing otherwise. The Scheduled Jobs page shows every task with its prompt, time and last result, and lets you pause or delete it.

### Collaborate in a project group chat

Keep requirements, assignments, discussion, and final results together. Use direct mentions, manager coordination, role consultations, or whole-task transfers to decide who works next.

In a project with a manager, a message without `@` or a quote replies to the most recent eligible role answer from the last 30 minutes; otherwise it goes to the manager. A role's `wb note` notifies only the roles named with `--role`; in a `wb call` brief, mentioning another role with `@` sends it a copy. Either way the answer comes back to the sender.

You can quote a reply to a role on another device without publishing a Git commit. The quote provides conversation context; the recipient works in its own project folder. Use an explicit delivery when the task needs a fixed code version.

Each group has its own task list with descriptions, steps, owners, status, and change history. When the whole group has been quiet for its follow-up window, the oldest todo task that nobody works on is started with its owner automatically (once per task change); only an unanswered question to you holds it. Task records describe the work. The group queue counts messages and pending replies separately. Open “View all” to see why a message is waiting. Other roles can work while a role waits for your answer, but its next message in that chat waits for the current turn to end. Scheduled reminders are shown as platform messages rather than as your own words. A successful process exit does not by itself mean the task passed review. When the last turn on a task ends without closing it or handing it on, the task goes back to its owner once to close it or decide the next step. A Claude or Codex role that needs your decision asks with its question card above the chat composer and waits for your answer in the same turn.

When a role's turn in a group chat stops because its CLI's quota ran out, the platform adds a one-time scheduled job at the reset time so the role carries on by itself; delete it under Scheduled Jobs to call that off.

### Continue native conversations

When Codex delegates work to subagents, Workbench tracks the main turn through their reviews and shows the main agent’s final reply when it finishes.

Pausing a session queue also holds messages still waiting for Git credentials. If you remove a message waiting for a device slot, the next message can use the next free slot.

The Sessions view lets you browse and continue supported native CLI conversations. Read replies, expand tool calls on demand, and queue follow-up messages while a reply is running. With Claude and Codex, Steer on a queued message adds it to the running reply without interrupting it, on the Sessions page and in group chats.

Workbench can reopen a registered Codex conversation after Codex compresses its history to `.jsonl.zst`. It checks the original thread ID and lets Codex resume in the same workspace. Use a Codex CLI with compressed history support and a Node.js build with Zstandard (verified with Node 22.22.1). If the history is unavailable, Workbench keeps the existing binding and stops before sending the prompt.

Linux and WSL Workers support standalone Codex installations outside the Node.js directory. A project-scoped role can run the Codex sandbox helper without granting access to the rest of the installation folder.

When a role or a Sessions-page CLI asks you a question with its question tool, your answer is shown as your own message ("Reply to the question from …", each question with your answer) between the part of its reply before the question and the part after it. Claude and Codex also support side questions for a separate discussion alongside the main flow. History, side-question, and quota capabilities vary by CLI.

On the Sessions page, fields the CLI marks as secret are sent only while the device is connected. If the connection drops before confirmation, a question that is still pending can ask for the input again. Ordinary answers can still be delivered on reconnect.

On a Mac running Home, a WSL Worker can offer the Windows host desktop through a preconfigured private SSH forward. With the Remote desktop plugin on, select the device in **Open remote desktop**, then open Windows App or copy the local address. Sign in with your Windows account. A remote sign-in locks the Windows console. See the [setup guide](docs/SETUP-GUIDE.md#separate-windows-desktop) for the Worker setting.

On a phone, open the project list to switch between Sessions, Group chats, Assistant and Settings. The status controls beside the list title show all rows, running work, questions waiting for you or unread replies. **Settings → AI overview** opens the robot view: how many AI sessions are working, how many ended today, how many devices are online, and the newest eight sessions, including work in the Codex app, Codex CLI and WorkBuddy outside Workbench. Each conversation keeps its own robot, picked from five designs. After two or three loops it returns to a standing pose and picks another action, which can be the same one. Resting robots can dance and turn in place. A working robot may occasionally hop out of its card. The mechanical ox can also charge across the card and nudge its status. The overview is read-only and reads nothing while closed. The remote desktop opens from a device's card there.

### Hand work between your computer and servers

Run planning or interactive work on your computer and assign another role to a server with the required environment. Each execution device has a Worker that drives its installed CLIs and accesses its configured project directories.

Bind the corresponding project folders on participating devices. Use fixed-commit Git deliveries when a reviewer or collaborator needs an exact code version. Each repository can name a unified branch: the Repositories list shows every device's copy against it (behind, unpushed, other branch, uncommitted changes, folder missing), aligns them by fast-forward or a confirmed switch of a clean checkout, and lets you choose another folder for a device or remove a device or the repository without deleting files. Optional source synchronization exchanges saved files within explicitly configured scopes, with visible status and conflict records. Its panel is a sync switch and the list of files waiting to sync; filtered to conflicts, ticked files can be synced from one chosen device or from whichever device changed them last. Synchronization is enabled per project scope; it does not commit, merge, or deploy code. When all participating Workers support bounded transfers, both manual and automatic synchronization split large changes into ordered parts instead of rejecting the project for having more than 10,000 files. File-size, storage, exclusion, and conflict protections still apply. Home automatically reclaims unused synchronization content during maintenance and before a storage-limit refusal, while preserving active transfers, retained versions and conflict evidence. While the File sync tab is open it lists the files waiting to sync (name, place, direction, size and modification time on the device) and what a running sync is writing where; the list is worked out on demand and never stored.

If you pause folder sync while a device has an unacknowledged offline edit, the device reports the current folder state when sync resumes.

Directory synchronization leaves `.workbench/tmp/` on its original device, including in projects that share outputs. Shared reports under `.workbench/docs/` remain eligible. For unchanged files a fully watched directory can reuse the last verified content when its baseline and metadata still match. The Worker still checks the path, and validates file contents before overwriting.

Scheduling and terminal ownership checks use indexed run metadata. When a Worker reports free capacity, Home checks only unacknowledged commands. A role that has resumed repeatedly keeps its full history, while the scheduler checks only its current wait. File sync skips large plans during the five-second resend interval. Data-page statistics and retention planning scan bounded metadata batches so large histories do not monopolize Home request handling. Expired sync commands and their uploads are reclaimed while other tasks run, with receipt proofs kept for reconnects. Database file compaction is a separate maintenance operation.

Completed Run inputs are kept losslessly: after seven days without updates, Home maintenance compresses large frozen context and instruction fields. Scheduling reads the small record; details and session continuation decode original input on demand. Results, logs and role/session identity remain intact. See [architecture](docs/ARCHITECTURE.md#cold-run-input-storage) before downgrading to an older Home.

Home scheduling rests between complete work units after about 200 ms, so HTTP and Worker events can run between slices. Settings → Data shows the latest 100 operations taking at least 200 ms, including scheduling stages, file-sync stages and HTTP request-to-finish durations. These observations stay in memory until Home restarts and use fixed operation labels, without request paths or contents. A single blocking JavaScript or SQLite step cannot be interrupted; HTTP timings include transfer/wait time and start when Home receives the request.

When a nested repository is bound or removed, directory sync updates the affected exclusions at the next safe point. It preserves both copies of differing files that re-enter the scope. A red sync light opens the conflict list, workspace settings or device list according to the cause. Incomplete lists show **Check pending**.

On updated Workers, queued file synchronization does not block new managed tasks. The Worker arbitrates launch against its actual local synchronization reservation and retries the same launch after the reservation clears; older Workers retain the conservative guard.

Managed tasks start without a full-project file-attribution scan. Automatic synchronization retains its conflict checks; an unavailable project directory is reported and retried independently of other projects.

Cross-device collaboration passes work and its inputs between roles. It does not migrate a vendor's native session to another device.

### Inspect the work and its outputs

Open run details to inspect inputs, CLI output, tool calls, and results. Media reads retain verified continuous file prefixes on Home, so later playback or downloads reuse saved bytes and fetch the missing suffix; files beyond the cache limit still stream without a saved copy. View Markdown reports and file previews in a dialog or side panel. Long history and tool details load on demand.

Bare filenames in replies use explicit file paths from the same turn's tool records when the match is unique. Group-chat history loads those records on a file click; ambiguous names remain unresolved. Completed session replies stay visible while native history catches up, then return to the history view without duplicating the final answer.

Device availability, queues, failures, and supported Token or quota information help you decide where to assign the next task. Usage figures are observations from the CLI environment, not provider billing statements. The token page also ranks roles and group chats by the tokens their turns used, from what each CLI reported for the turn.

### Keep your existing CLI environment

Install and log in to the CLIs on the devices where they will run. Workbench uses those native runtimes and their tool environments. GitHub and Gitee repository hosting are supported.

On desktop, Settings uses a sidebar. Select a device to view its CLI tools, or expand an enabled plugin to see its options. Token Usage has optional device filters and 7, 14 and 30 day shortcuts. Changing a filter reads saved data. Only the refresh button requests a manual backfill.

In Project Settings, **Current group chat** and **Shared project settings** have separate desktop entries. Narrow screens keep the shared settings under Basic information. Edit **Current group chat** to rename only that chat. Each chat inherits the shared project description until you uncheck **Use the project description**. Changes save automatically. A blank custom description clears the instructions for this chat. Check the box again to restore inheritance. Each role receives the effective notes (up to 4,000 characters) once per version, including when continuing a uniquely linked role session from Sessions. A running turn keeps its original instructions.

Automatic organizing follows the chat's own setting or the project default. In a project with multiple chats, an automatic change creates or updates only the source chat's own notes. A single original chat with no override continues to update the project default.

Workbench no longer creates `AGENTS.md` or `CLAUDE.md`; existing ones are still read by each CLI itself. Rules that travel with the repository belong in its `AGENTS.md` (with a `CLAUDE.md` pointer where needed), collaboration rules and background in the project notes. Workbench also keeps one platform memory shared by every project (environment, accounts and secrets, lessons, procedures, personal details, platform-wide decisions), organized once a day from all group chats by a separately configured small model (which also merges duplicates daily) and searched with `wb memory search` by roles and by CLIs on the Sessions page; a project's own decisions stay in its chat history (`wb history search`). It is not added to prompts and can be edited in Settings → Memory. Existing instruction files are preserved when a project is prepared. Role-specific instructions can define how each collaborator contributes.

### Leave out what you do not need, connect outside tools

Remote access through your relay server, WeChat notifications, phone notifications and remote desktop are plugins: switch them on under Settings → Plugins, where their settings then appear. What is off runs nothing and shows nothing; what you had set up before stays on after an update.

The same page takes an MCP server's configuration as MCP clients write it (`{"mcpServers":{"name":{"url":…,"headers":…}}}`, one HTTP or HTTPS server each). Workbench connects before saving and shows the tools it found. From the next turn every role on every device, and the assistant, reads one line saying what the plugin is for, and uses it with `wb plugin NAME` (tools and parameters) and `wb plugin NAME TOOL '{JSON}'`. Home makes the calls, so only the Home device has to reach the server and no CLI needs a setup of its own. Without an enabled plugin nothing is added to instructions or help, and nothing runs in the background. Work a share-link guest asked for cannot use plugins. CLIs opened from the Sessions page do not have them yet, and servers started by a command (stdio) are not supported.

## Architecture overview

| Component | Responsibility |
| --- | --- |
| **Home** | Serves the web UI, stores project and conversation state, and coordinates queues and assignments |
| **Worker** | Runs on an execution device, discovers its CLIs, executes work, and reports events and results |
| **Native CLI** | Uses its own session, model access, tools, and local project files to perform the assigned work |

A single-machine setup runs Home and Worker together as separate processes. For multiple devices, keep one Home and connect Workers from the other computers or servers over authenticated WebSockets.

The implementation uses JavaScript ES modules, Node.js, SQLite, and a browser/PWA interface with no front-end build step. See the [architecture document](docs/ARCHITECTURE.md) for implementation boundaries.

## Requirements

- Node.js **22.16 or later**. The repository's `.nvmrc` pins a tested version.
- Git.
- At least one supported CLI installed and logged in on each execution device: `codex`, `claude`, `grok`, or `agy`.
- For a collaboration team, configure multiple roles using the CLIs and models available on your devices.
- SSH access is optional and used by the remote-device onboarding helper.

## Quick start (single machine)

```sh
git clone https://github.com/robinli1228-ctrl/workbench.git
cd workbench
nvm use          # optional, if you use nvm
npm ci
npm run dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). The default listener is local only. `npm run dev` starts Home and Worker as separate processes.

In the UI:

1. Open Settings → Devices and CLIs and check that your device and installed CLIs are detected.
2. Create a project, choose its folder, and select a device, CLI, and model for the manager.
3. Configure the repositories and roles yourself, or ask the manager to propose them and confirm its configuration cards.
4. Give the manager a goal, or `@` a role to start a specific assignment.

To start the processes separately:

```sh
npm start        # Home
npm run worker   # Worker, in another terminal
```

## Configuration

Use [`.env.example`](.env.example) as a reference. Workbench does not automatically load `.env` files; export settings in your shell or service manager.

| Setting | Purpose |
| --- | --- |
| `HOST`, `PORT` | Home listener; defaults to `127.0.0.1:4317` |
| `DATA_DIR` | Home's private data directory |
| `API_TOKEN` | Browser/API access token; required for non-loopback listening |
| `WORKER_TOKEN` | Shared Worker registration credential; must match Home |
| `HOME_URL` | Worker's WebSocket connection to Home |
| `WORKER_ROOTS` | Project directories the Worker may use |
| `WORKER_READ_ROOTS` | Optional extra folders that stay readable with `wb device ls/read` in addition to what the cross-device access in project and session settings allows; separated like `PATH`. Usually not needed any more: the settings' "whole device" level reads everything |
| `WORKER_DATA_DIR` | Private data directory for that Worker |
| `WORKER_CONCURRENCY` | Device execution capacity; defaults to `2` |
| `CODEX_BIN`, `CLAUDE_BIN`, `GROK_BIN`, `AGY_BIN` | Optional paths to CLI executables |

Keep runtime data, credentials, logs, and private validation artifacts out of Git. Do not share one Worker data directory between processes. For remote access, use an SSH tunnel or an HTTPS/WSS reverse proxy; Home does not terminate TLS itself.

The [operating guide](docs/OPERATING-GUIDE.md) covers device onboarding, account configuration, multi-device setup, data handling, and release procedures.

## Limitations and roadmap

- **Trusted operators.** Browsers share Home credentials; there is no per-user identity or enterprise tenant isolation. Managed CLI execution uses automatic approval modes, with no native per-step approval. Workbench is not an OS sandbox for untrusted code.
- **One Home.** Automatic replication and failover are not implemented. An unavailable or sleeping Home cannot dispatch work.
- **CLI differences.** Available models, history, side questions, and quota reporting depend on the CLI and device. Missing information is not evidence of zero usage or a completed task.
- **Explicit file synchronization.** Synchronization must be configured. The optional simple metadata mode supports two devices and retains the Mac display-side requirement; compare its behavior and limits in the [file-sync contract](docs/design-source-sync.md).
- **Concurrent editing.** Roles of one project take turns on a device, but a role waiting for your answer lets the others go on. The project's Concurrent edits switch is off by default. Turning it on does not add file-level locks; roles editing the same files can overwrite one another's changes.
- **Task handoffs, not native-session migration.** Roles can exchange assignments, fixed code versions, and artifacts across devices. Controlled cross-device migration of native sessions remains a [design](docs/design-session-handoff.md).
- **Review and release remain distinct.** A completed run, an accepted review, a merged commit, and a deployed version are separate outcomes. The collaboration workflow does not grant automatic merge or deployment permission.

## Development

```sh
npm ci
npm run check    # JavaScript syntax checks
npm test         # behavior tests
git diff --check
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before contributing. Behavior changes also need verification appropriate to the affected flow; syntax checks alone do not establish runtime correctness.

## Documentation

- [Operating guide](docs/OPERATING-GUIDE.md): setup, accounts, devices, and release procedures.
- [Architecture](docs/ARCHITECTURE.md): current components and interface boundaries.
- [Product scope](docs/PRD.md): goals and planned capabilities.
- [Coordination design](docs/design-coordination.md): manager and role collaboration.
- [Review delivery](docs/design-review-delivery.md): fixed-version review inputs.
- [Source synchronization](docs/design-source-sync.md): scope, conflict handling, and current limits.
- [Documentation index](docs/README.md): detailed feature contracts and designs.

## License

[MIT](LICENSE).

The page header and installed-app icons share the blue-and-silver stacked-terminal mark, with a larger foreground window and balanced rear-window exposure, maintained in `assets/app-icon.svg`. The complete mark is centered at 81% scale within the icon canvas. Inside the blue tile, the paired terminal windows and prompt glyph are scaled together to 90% about the center. A matching `assets/app-icon.icns` export is available for macOS app packaging.

Workers now detect silent or unregistered Home connections and reconnect independently. Home can rebuild a failed managed reverse SSH tunnel with generation checks, serialized operations, proxy cooldown and bounded retry; human route switching still requires idle-device checks. Device cards expose connection diagnostics. Interrupted links are reported as execution state unconfirmed, and tasks are not automatically rerun. Replies on the Sessions page run to the end while the link or Home is away and arrive when it is back; messages waiting behind them stay in the queue. See `docs/ARCHITECTURE.md` for the deadlines and recovery boundaries.
Workers report filesystem stalls separately from connectivity. While a filesystem probe is stalled, new work waits; stop and acknowledgement traffic remain available. Service-managed Workers collect bounded diagnostics and may restart only after execution is idle (at most three times per six hours). Set `WORKER_FS_STALL_RESTART=0` to disable automatic recovery, or `1` to explicitly enable it under a custom supervisor. The development launcher disables it. See the filesystem-health section in `docs/ARCHITECTURE.md` for deadlines and recovery conditions.

After a Worker starts shutting down on macOS or Linux (including WSL), a separate process covers native exit hangs. It gives the original Worker 20 seconds to exit. The release controller can use [rollout alerts](docs/OPERATING-GUIDE.md#rollout-alerts) to report a failed switch even when Home is unavailable. Waiting for idle services does not start this timer.

On macOS, the installed Workbench app shows a Dock count for items needing attention. A red dot on the app icon at the top left (on phones, on the project button) opens **Needs your attention**, where a reminder can be opened or acknowledged. A question stays there until it is answered, whether a role asked it in a group chat or a CLI on the Sessions page; a failure leaves once its chat was opened on any of your devices, or its session in the installed Mac or Android app.

Browser rendering skips hidden execution-history and device-settings lists. History shows 50 recent tasks at a time plus the selected older task; opening the tab draws current data. Run lookups share a per-state task index. Browser boot copies use a conservative size budget before serialization: oversized history is trimmed while active tasks and their runs remain intact. Partial copies never supply an incremental cursor; Home supplies a fresh complete snapshot after the initial cached view. Oversized required state is not cached.

Role sidebar cards retain their DOM nodes when their display dependencies are unchanged; due clock boundaries still force a redraw and refresh the next deadline. Message-card signatures use ID indexes cached by immutable state-array identity, while existing keyed ordering, scroll restoration and composer handling remain in place. Run indexes are built lazily when the runs array changes, with timestamps parsed once per index.

### Group chat history

Group chats open at the latest 50 messages; what a role sends to other roles is folded to one line inside its own reply and is not counted. Click the line to read it all. Use the earlier and newer controls to read one page at a time, or return directly to the latest page. Running tasks and pending questions remain accessible while browsing. Closing execution details releases the transcript from the page. The full record is available on demand.

### Group chat models

The `@` menu and the role card show the model for the next turn in the selected chat. Past replies keep the models that produced them.

A CLI's own fast replies are turned on per role with the bolt on its card (for the open chat) or per session with the same bolt at the title of the model card, from the next message on; while on, the agent's icon in the chat has a red outline. It is off by default because it costs more: Codex uses more quota (1.5–2× speed), Claude charges usage credits on top of the plan (up to 2.5×; Fable 5.2, Opus 5.5 and Opus 5 only), and Grok switches to its pricier fast model. Antigravity has none.

Open a role card to edit the role; one Save button. The model and reasoning effort saved there apply only to the group chat the card was opened in: the role's waiting work in that chat and its future turns. The current turn finishes with the model it started with, and the next turn resumes the chat's existing native session. The rest — name, device, Agent, permissions, responsibility and prompt — is the role itself and is shared by all chats of the project; changing the device or Agent re-binds the role, so every chat then uses the model chosen with it (the role's earlier chat choices are dropped).

### Group chat folders

Name the new project and choose whether to share the source folder or copy its business files. Both choices give the project its own settings and chat history. The separate new-chat action keeps a chat inside the current project.

Projects that share a folder take turns writing it on each device, like roles of one project, and a terminal takeover in either holds both. The project created first owns the folder: file sync is turned on there and covers both, and Sessions-page sessions working inside it get its project notes. A copy brings the project files and the project documents (`.workbench/docs`), without Git history (it cannot commit or deliver), dependencies or links; a large copy runs in the background and shows how many files it has copied.
