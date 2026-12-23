# EasyMint workspace guide

[Back to README](../README.en.md) · [简体中文](workspace.md)

## Installation and updates

- Download from [GitHub Releases](https://github.com/tianemon/EasyMint/releases/latest). macOS uses an Apple silicon DMG; Windows x64 ships an installer and a portable ZIP; Linux x64 has AppImage, DEB and TAR.GZ packages.
- **macOS:** The package is unsigned and not notarized. Confirm that you downloaded it from the official release, move it to Applications, and use **System Settings → Privacy & Security → Open Anyway** if blocked. A manually downloaded update may require approval again.
- **Windows:** After confirming the source, use **More info → Run anyway** if SmartScreen prompts. Update the portable build by downloading and extracting a new ZIP.
- **Linux:** Run `chmod +x` on the AppImage before first launch. Download and install updates from the release page.
- Connect a model provider in the setup guide. For Windows command issues, use **Settings → Environment Check** to verify PowerShell, Node.js, npm and Git. Git Bash compatibility components can be prepared on demand.

## Projects, prototypes and collaboration

Describe an idea, use the creation guide to set the scope, feature list, UI direction and delivery preferences, or open an existing folder. For UI work, try a clickable prototype before committing to an implementation. Static prototype URLs work locally while EasyMint is running; they are not deployment URLs.

Mint can delegate implementation, verification or research to subagents. Open the subagent list at the top right of project chat to read a transcript, ask a follow-up or attach files. Old Builder, Evaluator and Research transcripts remain readable; delegate again from the original project conversation to continue their work. Review each turn's file diffs, open project files and preview HTML or diagrams in chat. The workspace supports multiple windows and conversations, archives, file browsing, project and conversation migration, and collapsible pinned notes. Ask Mint to run project scripts in chat. Open the background command indicator in the composer to view output or stop a command.

Both development conversations and MiBo support one-time or recurring reminders, and scheduled tasks can resume an existing development conversation. The development composer supports DeepSeek dictation, prompt refinement, and a queue whose entries can be sent early, taken back for editing or deleted.

## Models, voice and web access

- **Providers:** Choose a built-in provider under **Settings → Models**, or configure an OpenAI- or Anthropic-compatible endpoint. Use the provider's API key or account authorization. OpenAI API access and Codex account authorization are separate options. For image input, select a model that supports it or configure a separate vision model.
- **MiBo models:** Select the provider, model and thinking level in MiBo settings. Reusing a local provider copies its API key to the host's separate configuration. See [privacy and data handling](../PRIVACY.md).
- **Image generation and automatic routing:** Configure a native image model, or a planning and execution model pair, in settings. Image calls may be billed separately. Select `easymint-auto` after configuring routing; model switches can affect cache hits.
- **Web search and page fetches:** Configure search and fetching separately in model settings. Search supports Tavily, DeepSeek, Baidu Qianfan and Volcengine Doubao; fetching can use Tavily, DeepSeek or Doubao, or be turned off. For fees and free allowances, see [Tavily](https://docs.tavily.com/documentation/api-credits), [DeepSeek](https://api-docs.deepseek.com/zh-cn/guides/search/), [Baidu Qianfan](https://cloud.baidu.com/doc/qianfan-api/s/Jmwbl4qxs), and [Volcengine Doubao](https://docs.volcengine.com/docs/networked-search/networked-search?lang=zh).

## Skills, MCP and memory

- EasyMint can discover Claude Code, Codex and project-level Agent Skills. Project skills take precedence when names match. Installing a skill copies its files without running repository scripts; check the source and instructions before using it.
- MCP tools can be connected. Native Pi extensions run in-process and only load in explicitly authorized full-access sessions. They do not run in the ordinary tool sandbox.
- Ask Mint to remember, correct or forget information. Global memory is stored in Markdown, and project memory stays with the project. MiBo has its own memory and follow-up settings.

## Environment and permissions

| Mode | Use |
| --- | --- |
| Read-only | Inspect permitted project contents; no commands, writes or network access |
| Standard | Develop with scoped writes, a project-specific runtime and network rules; uses the OS sandbox on supported systems |
| Full access | Use your real environment and sign-ins; no OS sandbox, and switching requires confirmation |

Supported sandbox backends include Seatbelt on macOS, bubblewrap on Linux and MXC on supported Windows systems. Project-specific runtime directories are under `~/.easymint/runtimes/`. Standard mode has specific compatibility exceptions; full access does not provide strong isolation.

Files stay in the project folder; project configuration and to-dos are under `.easymint/`. App settings, sessions and development-provider credentials are under `~/.easymint/`. Credentials for development model providers are stored in plaintext; MCP OAuth prefers the OS credential store. See [privacy and data handling](../PRIVACY.md) for model requests and MiBo's data boundaries.

## Mobile and browser access

The mobile app uses two separate connections:

- **Desktop projects and development sessions:** Keep EasyMint running and connect both devices to the same local network. Open **Toolbox → Connect phone** on desktop, scan the code, verify the six-digit number and confirm on the computer. You can then browse projects and sessions, send messages and see progress.
- **MiBo chat:** Pair the phone with EasyMint first, then scan the phone-pairing code under **MiBo Settings → Devices** on desktop and approve the request on the computer. Android then connects directly to the selected MiBo host. If the self-hosted server is reachable, chatting, working with files on that server, and receiving results do not require the desktop computer to stay on. Work on the desktop computer itself still requires it to be online and authorized.
- **Mobile browser:** Enable phone browser access in EasyMint settings and use its separate pairing code.

[Download the Android APK](https://github.com/tianemon/EasyMintMobile/releases/latest) · [Pair Android with MiBo](../resources/mibo/README.md#android-连接-mibo) (Chinese). No public iOS installer is available.

## Local development

Requires Node.js 22.19.0 or newer. For Windows development, first run `node scripts/prepare-windows-runtime.cjs --arch x64` (use `--arch arm64` for ARM64). Windows packaging prepares the matching resources automatically.

```bash
git clone https://github.com/tianemon/EasyMint.git
cd EasyMint
node scripts/install-deps.cjs
npm run dev
npm run lint
npm run build
```

For a lockfile install use `node scripts/install-deps.cjs ci`. The script preserves an existing `ELECTRON_MIRROR` value. See the [changelog](../CHANGELOG.md).
