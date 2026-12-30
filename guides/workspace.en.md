# EasyMint workspace guide

[Back to README](../README.en.md) · [简体中文](workspace.md)

## Installation and updates

- Download from [GitHub Releases](https://github.com/tianemon/EasyMint/releases/latest). macOS uses an Apple silicon DMG; Windows x64 ships an installer and a portable ZIP; Linux x64 has AppImage, DEB and TAR.GZ packages.
- **macOS:** The package is unsigned and not notarized. Confirm that you downloaded it from the official release, move it to Applications, and use **System Settings → Privacy & Security → Open Anyway** if blocked. A manually downloaded update may require approval again.
- **Windows:** After confirming the source, use **More info → Run anyway** if SmartScreen prompts. Update the portable build by downloading and extracting a new ZIP.
- **Linux:** Run `chmod +x` on the AppImage before first launch. Download and install updates from the release page.
- Connect a model provider in the setup guide. For Windows command issues, use **Settings → Environment Check** to verify PowerShell, Node.js, npm and Git. Git Bash compatibility components can be prepared on demand.

## Projects, prototypes and collaboration

Choose **New project** in the project menu. Quick start needs only a name and location. Guided setup helps you describe features, design and delivery preferences. Its six references stay in the original setup conversation. Try a prototype, change your mind or rework any part whenever useful. Static prototype links work locally while EasyMint is running.

Use **Working directories** in the project menu to add folders shared by all chats in this project. Commands start in the main folder. Removing a folder keeps its files.

Mint can delegate implementation, verification or research to subagents. Open the subagent list at the top right of project chat to read a transcript, ask a follow-up or attach files. Old Builder, Evaluator and Research transcripts remain readable; delegate again from the original project conversation to continue their work. Review each turn's file diffs, open project files and preview HTML or diagrams in chat. The workspace supports multiple windows and conversations, archives, file browsing, project and conversation migration, and collapsible pinned notes. Ask Mint to run project scripts in chat. Open the background command indicator in the composer to view output or stop a command.

Both development conversations and MiBo support one-time or recurring reminders, and scheduled tasks can resume an existing development conversation. The development composer supports DeepSeek dictation, prompt refinement, and a queue whose entries can be sent early, taken back for editing or deleted.

## Models, voice and web access

- **Providers:** Choose a built-in provider under **Settings → Models**, or configure an OpenAI- or Anthropic-compatible endpoint. Use the provider's API key or account authorization. OpenAI API access and Codex account authorization are separate options. For image input, select a model that supports it or configure a separate vision model.
- **MiBo models:** Select the provider, model and thinking level in MiBo settings. Reusing a local provider copies its API key to the host's separate configuration. See [privacy and data handling](../PRIVACY.md).
- **Image generation and automatic routing:** Configure a native image model, or a planning and execution model pair, in settings. Image calls may be billed separately. Select `easymint-auto` after configuring routing; model switches can affect cache hits.
- **Web search and page fetches:** Configure search and fetching separately in model settings. Search supports Tavily, DeepSeek, Baidu Qianfan and Volcengine Doubao; fetching can use Tavily, DeepSeek or Doubao, or be turned off. For fees and free allowances, see [Tavily](https://docs.tavily.com/documentation/api-credits), [DeepSeek](https://api-docs.deepseek.com/zh-cn/guides/search/), [Baidu Qianfan](https://cloud.baidu.com/doc/qianfan-api/s/Jmwbl4qxs), and [Volcengine Doubao](https://docs.volcengine.com/docs/networked-search/networked-search?lang=zh).

## Import from Pi

During onboarding or under **Settings → General → Native pi settings**, detect local Pi settings or choose a Pi `agent` folder. Select the items and review the plan before applying it. EasyMint copies data and leaves the source unchanged. Only import trusted settings. Enabled MCP servers may start local programs when reloaded.

- Expand a provider to choose models. Identical configurations can be reused. Conflicts are skipped by default. Check the endpoint and account before replacing a provider. Some custom providers can be saved under another name. MCP sign-in requires separate authorization.
- Relocate moved folders in **Projects**. If you use a custom session folder, select it separately. Filter sessions by project, name or date and select the matching new items. Identical sessions are skipped. An extended or divergent history can be saved as a separate copy.
- Skills, Pi extensions and prompts are optional. Copying extension source does not grant execution approval or install dependencies. Prompts become inactive collaboration modes. EasyMint retains its own permissions and startup tools.
- You can revise the selection before applying. Review the plan again if files change. Results include the backup location, current model and outstanding issues. File checks do not verify online sign-in or model requests.

### Project cards on mobile

Open the same project chat on a paired phone or mobile web browser. Selections and text fields sync with the computer. Submit sends only the fields assigned to that button to the original chat. Plugin actions use that session’s permissions. The app can pin a card to the desktop project page. Mobile web shows chart values as text. Older hosts show the card’s text summary.

## Skills, MCP and memory

- Choose professional skills in **Settings → Plugins → Skills**. New installations start with presets and external discovery off. Upgrades keep previous preferences. Restoring defaults preserves skills you installed or created.
- Discover Claude Code, Codex, Pi and GitHub skills and enable them by source. Check which version takes precedence when names match. Use `/skill:name` for manual skills. Installation copies files without running repository scripts.
- Ask Mint how to use a feature or where to find it. Mint can consult the [built-in handbook](../resources/prompts/easymint-handbook/index.md).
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
- **MiBo chat:** Pair the phone with EasyMint first, then scan the phone-pairing code under **Settings → MiBo → Host and devices** on desktop and approve the request on the computer. Android then connects directly to the selected MiBo host. If the self-hosted server is reachable, chatting, working with files on that server, and receiving results do not require the desktop computer to stay on. Work on the desktop computer itself still requires it to be online and authorized.
- **Mobile browser:** Enable phone browser access in EasyMint settings and use its separate pairing code.

### Updating paired devices

Keep the existing pairings. Update EasyMint on the computer to use project cards and view its scheduled tasks from a phone. If MiBo runs as a separate service, update the original instance from MiBo settings on a computer with management access. Check the host version and your existing chats after reconnecting. See the [host update guide](../resources/mibo/README.md#已部署主机的更新) (Chinese).

For an Android phone and a Mac hosting MiBo locally, turn on remote access under **Settings → MiBo → Host and devices**. Open the paired app once on the same network. The Mac must stay awake with EasyMint and MiBo running. Project pairing still uses the local network.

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
