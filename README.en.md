[简体中文](README.md) | English

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png" />
    <img src="assets/appicon-light.png" width="128" alt="EasyMint" />
  </picture>
</p>

<h1 align="center">EasyMint</h1>

<p align="center">
  <strong>An open-source AI coding workspace, from your first idea to working software.</strong>
</p>

<p align="center">
  <a href="https://github.com/tianemon/EasyMint/releases"><img src="https://img.shields.io/github/v/release/tianemon/EasyMint?style=flat-square&color=16a34a" alt="Version" /></a>
  <img src="https://img.shields.io/badge/Pi%20Coding%20Agent-1.8.0-blue?style=flat-square" alt="Pi Coding Agent" />
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="License" />
</p>

---

## Overview

Describe what you want to build, refine the features with Mint, and continue through design, development, and acceptance in one desktop workspace. For UI projects that need a prototype, choose a visual direction and try an interactive page before approving implementation.

EasyMint is powered by the built-in [Pi Coding Agent](https://github.com/earendil-works/pi). It supports macOS, Windows, and Linux, with guided project creation for beginners and a multi-agent coding workspace for developers.

![Mint presents a project delivery summary, with execution details folded above it](assets/screenshots/main.png)

*A project conversation in EasyMint. Read the delivery summary first and expand thinking and tool activity when needed. Screenshots currently show the Chinese interface; the application also supports English.*

## Design philosophy: turn an idea into a project that can be discussed

Many software projects do not begin with a complete requirements document. They begin with a vague observation: a workflow is too cumbersome, a tool is missing something, or someone wants to build a small product for themselves. The real questions appear only after starting—how should the features be separated, how do prototyping, development, and acceptance fit together, and how should the request be expressed to an AI so that the result is usable?

EasyMint does not assume that the user already knows these things. The four-step project definition turns “what I want to make” into constraints that can be selected and revised one at a time: basic information establishes scope; the feature list helps decompose capabilities; visual direction turns aesthetic preference into comparable pages; and delivery preferences make completeness, deployment, AI capabilities, and cost boundaries explicit. The user does not need to learn prompt engineering or understand a project structure first; they only need to make judgments about the choices in front of them.

Once the project begins, Mint moves between implementation, explanation, and review. The user can see how requirements become tasks, how tasks become prototypes and code, which constraints shaped the result, and how the next round of changes can be expressed. EasyMint is not intended to let people skip learning. It is intended to make the first project possible, then build an understanding of software lifecycles and AI collaboration through real work.

## Quick start

Download an installer from [Releases](https://github.com/tianemon/EasyMint/releases):

| Platform | Download |
|---|---|
| macOS · Apple Silicon | `.dmg` |
| Windows · x64 | `.exe` installer or `.zip` portable (no install) |
| Linux · x64 | `.AppImage`, `.deb`, or `.tar.gz` |

### First launch on macOS

The build has no Apple Developer ID and cannot be notarized, so macOS blocks it once with "Apple cannot check EasyMint for malicious software". The dialog only offers "Done" and "Move to Trash".

Right-click → Open no longer bypasses this since macOS 15. Use either of these (once).

**Option 1: terminal (fastest)**

```bash
sudo xattr -rd com.apple.quarantine /Applications/EasyMint.app
```

Enter your login password (it stays invisible while typing), then double-click the app. This only clears the quarantine flag for this app; it changes no system security settings and affects no other applications.

**Option 2: System Settings**

1. Click "Done" in the blocking dialog — not "Move to Trash"
2. Open System Settings → Privacy & Security
3. Scroll down to the Security section; macOS lists EasyMint as blocked
4. Click "Open Anyway" and confirm with your password or Touch ID
5. Double-click EasyMint again; the dialog now has an "Open" button

**Every manual installer download needs this once**: a newly downloaded dmg carries the quarantine flag again. In-app auto-updates are unaffected (they bypass the browser, so no quarantine flag is set). Uninstalling the old version deletes no projects, sessions, or settings — they live in `~/.easymint/`.

On Windows, if SmartScreen appears, click "More info" → "Run anyway". On Linux, the AppImage needs `chmod +x` first.

Windows uses the system PowerShell by default and includes Node.js, npm and Git. Standard mode uses MXC isolation. Settings → Environment verifies the toolchain by running commands inside it. For projects with an npm lockfile and missing local dependencies, clicking Run installs the dependencies first, with logs and cancellation in the same window. The host browser opens local previews directly. Standard mode also lets sandboxed commands reach host loopback services. The optional Git Bash component downloads on demand. Git Bash commands and scripts that depend on `sh` require a compatible execution environment.

See [CHANGELOG.md](CHANGELOG.md) for release and compatibility notes (Chinese).

1. **Configure an AI provider.** Follow the first-launch setup and use an API key or account authorization supported by your provider. EasyMint has no separate account system; model usage follows your provider's billing rules. See [AI providers](#ai-providers).
2. **Create or open a project.** Describe your idea in chat, use the four-step form, or import an existing directory. The form covers project details, features, visual style, and delivery preferences.
3. **Try the result.** For a UI project that needs a prototype, open its preview and discuss changes before approving implementation. Simple tasks can proceed directly; project guidance adapts to the scope.
4. **Continue development.** Mint implements directly or delegates suitable work. Review the result, use configured project scripts in the run panel, and describe the next change.

Static prototype links are **local to your computer and remain available while EasyMint is running**. They are not public hosting links. Applications that need a build tool or backend use their own development service.

## Features

- **Project guidance and visual direction**: start from conversation or a four-step form, preview complete page styles for web and mobile, and add your own design brief.
- **Interactive prototypes**: try a page before implementation. Static HTML previews come with a clickable local link without requiring a separate server setup.
- **Multi-agent work**: Mint coordinates requirements and tasks; Builder, Evaluator, Mint-D, and custom agents can take on suitable implementation, review, design, and research work. Progress and results stay visible.
- **A conversation workspace**: multiple tabs and windows, archived sessions, searchable input history, floating pinned notes, and execution records that keep conclusions visible while thinking and tools stay folded. Monitor context usage and compact long conversations when needed.
- **Tasks, to-dos, and run scripts**: track development tasks and issues, collect follow-up ideas, and run configured project commands with port status and colored logs. The run panel reads the project's `.easymint/run.json` configuration.
- **Models and image tools**: choose providers or compatible custom endpoints, use image-capable models, generate image assets, or use planning and execution models through automatic routing.
- **Skills and integrations**: reuse skills from Claude Code, Codex, and GitHub Agent Skills, connect MCP tools, and explicitly approve native Pi extensions for Full access sessions.
- **Local data and controlled access**: development chats and project files stay local by default. Select Read-only, Standard, or Full access, and transfer projects and sessions between paired devices over the local network.

## What's new in 1.8.0

- **MiBo** can run in EasyMint on your computer, on a LAN server, or on a cloud server you manage. Paired devices share the MiBo chat, with a brief read receipt when the host receives a message. Delegate work, revisit progress by topic, or grant MiBo access to projects on a paired device.
- **Scheduled tasks** support one-time or recurring reminders and can wake an existing chat to run a task. Create them from a development chat or MiBo and manage them in the app.
- **Chat input** supports DeepSeek voice transcription, prompt refinement, automatic draft saving, and message queues. Open sent images and files from chat.
- **Deliverables and memory** include in-chat diagrams, interactive HTML, and file changes by turn. Memory is stored in readable Markdown. MiBo has its own memory and follow-up settings.
- **Web tools** add Baidu Qianfan and Doubao for search. Choose separate services for search and page fetching.

## How a project begins: four steps, then collaboration

The four-step flow is not a questionnaire that must be completed in one pass. It unfolds the decisions that are easiest to blur into an order of dependency. Each step offers comparable choices and accepts a custom description; the user makes the first decision, and Mint continues to clarify it in conversation.

| Step | What the user decides | What becomes a project constraint |
|---|---|---|
| **Step 1 · Basics** | What the project is, how it will be used, and where it runs | Name, use case, and target platforms |
| **Step 2 · Features** | What the first version must accomplish | A feature list that can be discussed and decomposed, with optional recommendations from Mint |
| **Step 3 · Visual direction** | How it should look and feel | Complete page previews across web and mobile, or a custom design brief |
| **Step 4 · Delivery** | How complete this version should be, how it runs, and what it may cost | Completeness, deployment, AI capabilities, and budget boundaries |

### Steps 1–2: turn a vague idea into project scope

Start with a name, purpose, and target platforms, then separate “the thing I want to build” into concrete capabilities. It is acceptable not to know the full requirements yet: choose the closest use case, ask Mint for feature suggestions, and add or remove items from there.

![Project wizard with name, location, use case, and target platforms](assets/screenshots/project-create.png)

### Step 3: express visual preference through pages, not terminology

Visual styles are not presented as abstract labels. Each direction is rendered as a complete page, with web and mobile previews and support for a custom description. The user does not need design vocabulary to judge whether the result feels right.

![Cyberpunk style shown as a complete interactive page in the project wizard](assets/screenshots/style-select.png)

### Step 4: define completeness and delivery boundaries

The final step grounds the project in more concrete constraints: whether this version is a full release, an MVP, or a demonstration prototype; whether it runs locally or in the cloud; whether it needs AI capabilities; and whether the technical budget is flexible, limited, or free-only. These choices do not replace later discussion, but they give the first implementation a clear scope and explicit trade-offs.

### After creation: from tasks and prototypes to a runnable project

Once the four steps are confirmed, Mint turns the project scope into subsequent tasks. UI projects can be tried through a local prototype link before implementation is approved. During development, task progress and run scripts remain beside the conversation. Repeatable commands live in the run panel, so starting, stopping, and inspecting logs do not require leaving the workspace.

| Task progress | Run scripts |
|---|---|
| ![Task list alongside a project conversation](assets/screenshots/task-panel.png) | ![Run panel with local preview and project scripts](assets/screenshots/run-panel.png) |

<details>
<summary>More workspace tools: agent templates, skills, input history, and pinned notes</summary>

Choose agent responsibilities and reuse skills and MCP integrations in settings. During a conversation, revisit earlier prompts or keep useful output visible as a floating note.

| Agent templates | Skills and integrations |
|---|---|
| ![Built-in Mint, Mint-D, Builder, and Evaluator agent templates](assets/screenshots/agent-templates.png) | ![Skill settings showing discovered skills and enable controls](assets/screenshots/skills-mcp.png) |

| Input history | Pinned notes |
|---|---|
| ![Searchable prompt history in a side drawer](assets/screenshots/history-drawer.png) | ![Important output pinned beside the conversation](assets/screenshots/pin-notes.png) |

</details>

## Local data and permissions

EasyMint has **no account system, telemetry, or cloud storage operated by the project**. Development chats make model requests from your computer. When enabled, MiBo runs on the host you choose, which stores its chats and provider settings and sends its model requests. Messages, files the agent reads, command output, and images may enter those requests. The provider's privacy and retention policies apply. See [Privacy & Data Handling](PRIVACY.md).

Default local storage is split across:

| Location | Contents |
|---|---|
| Your project directory | Source code, documents, and generated assets |
| `<project>/.easymint/` | Project configuration, to-dos, and project-specific knowledge |
| `~/.easymint/` | App settings, provider credentials, sessions, skills, and project runtimes |

Provider credentials are stored locally in plaintext. MCP OAuth credentials use the operating system's secure storage when available, with a plaintext fallback on Linux systems without a keyring. Keep the global data directory private.

| Permission mode | Typical use | Boundary |
|---|---|---|
| Read-only | Inspect project content | Approved read tools; no commands, writes, or network access |
| Standard · default | Develop and run checks | OS sandbox, a separate project runtime, and a network allowlist, with defined compatibility exemptions |
| Full access | Use the host environment and credentials | No OS sandbox; pre-execution checks provide best-effort protection |

<details>
<summary>Permission enforcement, compatibility exemptions, and Pi extension boundaries</summary>

EasyMint checks operations **before execution**. Standard mode also runs commands inside an operating-system sandbox. Three categories define the boundaries:

- **System core**: system directories, raw devices, and disk or security mechanisms such as `csrutil`, `spctl`, and `fdesetup` are blocked in all modes.
- **Dangerous operations**: privilege escalation (`sudo` / `doas`), system service changes, and persistent configurations that can execute code—such as MCP configuration, startup directories, and EasyMint model/provider settings—are blocked in all modes.
- **Ordinary resources**: Read-only mode limits reads to approved ordinary project content. Standard mode confines writes to the project, its runtime, and permitted temporary areas, and blocks highly sensitive credentials. Full access removes the ordinary workspace restriction.

Pi extensions are explicitly approved main-process code and load only in **Full access** sessions. Extension initialization and event handlers do not pass through the ordinary tool sandbox. When switching to Standard or Read-only, the current response may finish, extension tools stop immediately, and the session is rebuilt with the new permissions when idle.

The modes differ as follows:

- **Read-only**: allows approved read tools for ordinary project content. Unknown tools, commands, file and application-state changes, MCP, network access, and sensitive credentials are blocked. Builds, tests, dependency installation, and Git operations are unavailable.
- **Standard (default)** redirects `HOME`, `TMPDIR`, and npm/pip/cargo caches into `~/.easymint/runtimes/<project-id>/`. macOS uses Seatbelt, Linux uses bubblewrap, and supported Windows systems use MXC. The OS blocks writes outside permitted directories and restricts access to credentials. Network access follows the allowlist. On macOS and Linux, the `open` exemption accepts one HTTP(S) URL. Compound commands, pipes, redirects, and command substitution are subject to the sandbox. `git push` and `fetch` can use SSH-agent signing when the key is already loaded.
- **Full access**: uses the real host environment without an OS sandbox. Tools such as `gh`, Git, system commands, browsers, and Playwright can use the host environment. Switching requires a risk confirmation. Protection for system-core writes, privilege escalation, and persistent configuration is best effort before execution, not strong isolation against dynamic scripts.
- **Conservative preflight checks**: checks target identifiable paths and privilege escalation. Message text, regular expressions, and script content are not treated as file paths. Kernel enforcement provides the additional boundary in sandboxed modes.
- **Visible mode indicators**: the input card shows a lock shield for Read-only, a checked shield for Standard, and a warning shield with a danger color for Full access.

</details>

## Workspace details

<details>
<summary>Agent roles and templates, project tools, reusable knowledge, and skills</summary>

### Multi-agent collaboration

- **Mint (project manager)**: understands requirements, plans tasks when needed, coordinates agents, and tracks progress.
- **Builder (coding)**: implements tasks, runs tests, and fixes problems; supports TDD.
- **Evaluator (acceptance)**: checks the result against requirements and returns incomplete work for revision.
- **Mint-D (UI design)**: produces HTML prototypes using the brand library and design guidelines.
- **General subagents**: handle typed exploration, review, and implementation tasks, returning summaries to the main session.

Task progress is visible in the panel. Role-specific tasks use their assigned templates; general tasks use standard subagents. Delegation depth and task types are controlled.

### Agent templates

You can edit the development chat personality and rules in Settings → Agent → Conversations → Development chat. Development chats and MiBo can use the built-in Builder, Evaluator, and research roles as needed.

Enable the global assistant, open MiBo, and choose **Set up MiBo with Mint** to start a local host, deploy to a server, or connect to an existing host. Change its appearance, model, thinking level, personality, and rules from MiBo settings.

### Project management

- File tree and Monaco editor with syntax highlighting and completion.
- Multiple session tabs and windows.
- Project renaming with automatic session-data migration, relocation, and existing-directory import.
- Git integration.
- Cross-device transfer of files and sessions.

### Pinned notes

Pin important AI output as floating notes in the chat area. Notes can be resized, attached as colored sticky notes, and persisted with the session.

### Memory

Ask Mint to remember, correct, or forget important details in chat. View and edit global `MEMORY.md` in Settings, and control memory and background organization separately. Each project has its own memory, and MiBo's memory is available in MiBo settings.

### Skills

- **Automatic discovery**: discover standard skills in Claude Code (`~/.claude/skills/`), Codex (`~/.codex/skills/`), and project GitHub Agent Skills (`.github/skills/`) directories without changing the original files.
- **Project precedence**: skills in a project's `.claude/skills/`, `.codex/skills/`, and `.github/skills/` override global skills with the same name. The interface shows their source and shadowed status.
- **Install from a path or link**: send Mint a GitHub repository URL or local skill directory. Installation copies files without running repository scripts.
- **AI-managed skills**: enable skill management in settings to let Mint create, update, and delete skills in a dedicated area separate from manually authored skills.

</details>

## AI providers

Presets include **Anthropic, OpenAI, OpenAI Codex, GitHub Copilot, OpenRouter, DeepSeek, Zhipu GLM (Z.AI), Kimi, MiniMax, Qwen, Xiaomi MiMo, xAI, Google Gemini, and OpenCode**. Custom OpenAI- and Anthropic-compatible providers are also supported. Configure multiple providers and switch between them. A separate vision model can handle image understanding and interface checks.

Authentication depends on the provider:

- **Account login (browser authorization)**: available presets include Anthropic (token-based charges rather than plan allowance), OpenAI Codex (ChatGPT Plus / Pro account), GitHub Copilot (subscription account), OpenRouter, Kimi Coding, and xAI.
- **API key**: used by the other built-in presets—including OpenAI, DeepSeek, Zhipu GLM / Z.AI, MiniMax, Qwen, Google Gemini, Xiaomi MiMo, and OpenCode—and custom providers. Keys and account credentials are stored locally **in plaintext under `~/.easymint/`**, comparable to `.npmrc`, `git-credentials`, or `~/.aws/credentials`. MCP OAuth credentials use OS-protected storage when available; see the privacy document for fallback behavior. See [PRIVACY.md](PRIVACY.md).

> Supported authentication methods come from the built-in engine's provider declarations. The settings selector appears only when both methods are supported. **OpenAI and OpenAI Codex are separate presets**: OpenAI uses the official API (`api.openai.com`) with an API key; OpenAI Codex uses the subscription endpoint (`chatgpt.com/backend-api`) with account login.

## Web search

In **Settings → Models → Model capabilities → Web access** or during onboarding, save separate keys for Tavily, DeepSeek, Baidu Qianfan, and Doubao and choose one web search provider. Search settings are independent of your model, and the chat tool row shows the provider used. DeepSeek's standalone search and extraction APIs are billed separately and can use an existing official DeepSeek model key. [Create a Tavily key](https://app.tavily.com/home) · [DeepSeek API docs](https://api-docs.deepseek.com/guides/search/)

Set page extraction independently to Tavily, DeepSeek, Doubao, or Off. Doubao extraction uses the pay-as-you-go search key saved above. Upgrades retain the previous service selection. Development chats using Tavily may fetch a page directly from your computer if extraction fails. [Doubao Fetch API](https://docs.volcengine.com/docs/networked-search/doubao-search-web-analysis-fetch?lang=en) · [Privacy notice](PRIVACY.md)

Baidu Qianfan provides 1,500 free standard web searches per month, allocated daily. Doubao Custom, Global, and Fetch share 500 free monthly requests. Your provider account determines what happens when those allowances run out. EasyMint leaves the service enabled and does not estimate your remaining quota. [Baidu search allowance](https://cloud.baidu.com/doc/qianfan-api/s/Jmwbl4qxs) · [Doubao search allowance](https://docs.volcengine.com/docs/networked-search/networked-search?lang=zh) · [Doubao Fetch billing](https://docs.volcengine.com/docs/networked-search/web-parsing-product-billing?lang=en) · [Tavily credits](https://docs.tavily.com/documentation/api-credits)

Clearing a service's key disables the built-in tools that use that key. Configured MCP tools or commands run by an agent can have their own networking permissions and capabilities.

## Vision

Choose a model that supports image input in the chat to inspect images or screenshots. For custom models, configure image input in the model settings.

## Native images and automatic models

In **Settings → Models → Native images and automatic models**, select an image model from a configured provider. Start or reopen a chat to ask Mint to generate an asset or edit reference images. Assets are saved in an existing project directory and open from their chat links. Calls use provider credentials and incur image API charges.

Configure planning and execution models, then select `easymint-auto` under the planning provider. Each new message starts with planning; successful file edits switch to execution, while retries keep their model. Replies show the actual provider and model. Wait for an active automatic-model run to finish before changing its configuration. Switching can lose prompt caching or trigger compaction; assess costs on your own workloads.

## Mobile access (app and browser)

Connect a phone to the desktop application on the **same local network**. After QR-code pairing, browse the computer's projects and open conversations to send messages, view model thinking and tool calls, answer questions, monitor background tasks and subagents, and attach images or documents. Opening a project that is not already open creates its window on the desktop.

When connected to an older desktop version, the phone shows projects already open on the computer.

Mobile repository: [**tianemon/EasyMintMobile**](https://github.com/tianemon/EasyMintMobile).

- **Install**: download the Android APK from [EasyMintMobile Releases](https://github.com/tianemon/EasyMintMobile/releases). iOS requires your own signing; the repository includes local build scripts.
- **Pair**: open the desktop sidebar toolbox (工具箱), choose “Connect phone” (连接手机), scan the QR code, compare the six-digit code, and confirm on the desktop.

The phone stores pairing credentials only. Projects, sessions, and messages stay on the computer. Communication uses P-256 ECDH and AES-256-GCM encryption. The desktop does not send project absolute paths or API keys to the phone.

### Browser access

The desktop application provides a browser channel independent of the mobile app under **Settings → Mobile browser access** (设置 → 手机浏览器访问). Once enabled, the desktop serves a static page on the local network. Scan the "Browser" QR code with a phone, compare the six-digit verification code, and confirm on the desktop; the browser can then access projects and sessions on the computer. The two channels are independent and can be used simultaneously.

The static page listens on port 47779 by default; pairing and data transfer use the encrypted channel on port 47778. The page supports Android, HarmonyOS, and iOS browsers and can be added to the home screen. Paired devices are managed in settings, where they can be renamed or revoked.

## Interface language

Choose Simplified Chinese, English, or Follow system on the welcome page or under **Settings → General → Interface language** (设置 → 通用 → 界面语言). The default is Follow system: both Simplified and Traditional Chinese systems use the Simplified Chinese interface; all other system languages use English. Explicit language choices are preserved.

Application controls support Simplified Chinese and English, including settings, project creation and management, chat actions, permission and error messages, environment checks, device transfers, and the HTML prototype editor. Manual language changes apply without restarting and synchronize across application windows.

Switching language does not rewrite chat history, user-defined names, project files, built-in prompts, or prototype template content. AI responses continue to follow the user's language. Third-party output and raw diagnostics retain their original language; native system controls follow the platform language.

## Technology stack

| Layer | Technology |
|---|---|
| Desktop | Electron 43 |
| Frontend | React 19 + Vite + TypeScript 6 |
| UI | Tailwind CSS 4 + custom components |
| State | Zustand 5 |
| Editor / terminal | Monaco Editor / xterm.js |
| Plugins | Pi Extensions / Model Context Protocol SDK |
| AI engine | Pi Coding Agent 1.8.0 |

## Local development

```bash
git clone https://github.com/tianemon/EasyMint.git
cd EasyMint
node scripts/install-deps.cjs
npm run dev          # Vite dev server + Electron
npm run build        # Production build
npm run lint         # ESLint + TypeScript checks
```

For Windows source development, first run `node scripts/prepare-windows-runtime.cjs --arch x64` (`--arch arm64` for ARM64) to prepare the bundled runtime resources. Windows packaging prepares the matching architecture automatically.

Requires a Node.js environment. The installer configures Electron downloads through `ELECTRON_MIRROR`, preserving an existing value. For lockfile installation, use `node scripts/install-deps.cjs ci`.

## Development story

EasyMint's development is itself an experiment in AI coding: approximately 99% of the project was produced using DeepSeek models (the lowest-cost flash tier since July), growing from a 14-file shell template into a desktop product.

[**Building a desktop coding agent with a low-cost model**](PROJECT_STORY.md) (Chinese).

## Contact

- **Enterprise, private deployment and custom development**: [811978297@qq.com](mailto:811978297@qq.com) · [th811978297@gmail.com](mailto:th811978297@gmail.com)
- **Community group (QQ, Chinese)**: 730870205

For bug reports and feature requests, please [open an issue](https://github.com/tianemon/EasyMint/issues). You are also welcome to join the QQ group. For enterprise collaboration, on-premise deployment, private-network deployment requirements or custom development, email us with a brief description of your use case, team size and requirements.
