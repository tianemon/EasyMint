[简体中文](README.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png?v=m-quarter" />
    <img src="assets/appicon-light.png?v=m-quarter" width="88" alt="EasyMint" />
  </picture>
</p>

<h1 align="center">EasyMint · MiBo</h1>

<p align="center">
  <a href="https://github.com/tianemon/EasyMint/releases/latest"><img src="https://img.shields.io/github/v/release/tianemon/EasyMint?label=EasyMint%20Desktop&amp;style=for-the-badge&amp;logo=github&amp;logoColor=white&amp;color=1F6FEB" alt="EasyMint desktop release" /></a>
  <a href="https://github.com/tianemon/EasyMintMobile/releases/latest"><img src="https://img.shields.io/github/v/release/tianemon/EasyMintMobile?label=Android&amp;style=for-the-badge&amp;logo=android&amp;logoColor=white&amp;color=237A53" alt="EasyMint Android release" /></a>
  <a href="resources/mibo/README.md"><img src="https://img.shields.io/badge/MiBo%20Host-0.2.1-8250DF?style=for-the-badge" alt="MiBo Host 0.2.1" /></a>
</p>

<p align="center">
  <a href="https://github.com/earendil-works/pi/releases/tag/v1.10.0"><img src="https://img.shields.io/badge/Pi%20SDK-1.10.0-AC5A27?style=flat" alt="Pi SDK 1.10.0" /></a>
  <a href="https://github.com/electron/electron/releases/tag/v43.8.10"><img src="https://img.shields.io/badge/Electron-43.8.10-214267?style=flat&amp;logo=electron&amp;logoColor=9FEAF9" alt="Electron 43.8.10" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19.3.0-147E9A?style=flat&amp;logo=react&amp;logoColor=61DAFB" alt="React 19.3.0" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748B?style=flat&amp;logo=opensourceinitiative&amp;logoColor=white" alt="MIT license" /></a>
</p>

<p align="center"><strong>An open-source AI coding workspace built on Pi, with MiBo, a personal assistant you can self-host.</strong></p>

<p align="center">
  <a href="https://tianemon.github.io/EasyMint/#tour"><strong>Try the interactive demo</strong></a> ·
  <a href="https://github.com/tianemon/EasyMint/releases/latest">Download EasyMint</a> ·
  <a href="https://github.com/tianemon/EasyMintMobile/releases/latest">Download Android</a> ·
  <a href="#deploy-mibo">Deploy MiBo</a>
</p>

## Use cases

### What you can do on your own

- **Keep working with your computer off.** Put the files and tools MiBo needs on your own server. Have it check a project on a schedule, then read the result on your phone. To retrieve a file from another computer, that device must be online and grant access.
- **Coordinate devices from one conversation.** Ask MiBo to find a file on an authorized Windows PC or assign development work to Mint in the relevant project. The task runs in the background and reports back to the MiBo conversation where it started.
- **Keep acceptance checks in view.** On desktop, Mint and MiBo can pin an interactive checklist in the chat. Check off each item without scrolling back to the original reply.

### What teams can do

Run MiBo on an internal development server with your team’s existing project directories, models and tools. See [contact](#contact) for custom integration with your test or deployment workflow.

Multi-host clustering, enterprise-grade permissions and deployment orchestration are future directions and are not included in this release.

## Features and technology

- **Retrieve original files across devices.** MiBo searches authorized folders and sends the original file back to the conversation. The file card shows its size first; downloading or previewing starts when you tap it.
- **Messaging platforms and groups.** Resume your private MiBo conversation from a linked account on Weixin, QQ or another supported platform. Group conversations have separate histories and roles; you can set rules for forwarding messages to your private conversation. [Platform setup](resources/prompts/mibo-handbook/channels.md) · [Group settings](resources/prompts/mibo-handbook/groups.md) (Chinese)
- **Desktop companion.** Choose a character, open its action wheel or ask it to perform in chat. Preview [custom action packs](docs/mibo-pet-packs.md) locally before installing them on the host.
- **Delegate work and get reports back.** Assign development work to a project on an authorized device. Progress and results return to the MiBo conversation that started the task.
- **Proactive pins.** On desktop, Mint and MiBo can pin replies that need a decision or reports worth revisiting, so they stay visible in the current conversation.
- **Confirmation checklists.** A separate kind of pin with individually checkable items. On desktop, when the last check is confirmed by the host, the result can be sent back to the conversation automatically. Android's synced to-dos are a separate feature.
- **Full-duplex voice.** Use your own OpenAI or Qwen voice API key. Instant responses, interruption, natural backchanneling and expressive feedback come from the selected model. Supported models can also use tools while talking. WebRTC carries the audio; MiBo's host text model is configured separately. [Voice calls and data handling](PRIVACY.md#28-mibo-voice-calls-optional)

## Interactive demo

[Open the interactive workspace](https://tianemon.github.io/EasyMint/#tour). No install, sign-in or API key is needed. Try creating a project, pairing and assigning a task in MiBo, reviewing a file diff, or queuing a message. The demo uses sample data and does not access your files or devices.

### What can you do with EasyMint?

Connect DeepSeek and build an Android app called GuFa on your computer. When you spot cut-off scores on your phone, send MiBo a screenshot. Open the revised build on the same phone and check the sample report again. English subtitles are available.

[![Watch the getting started video · 1:28](docs/assets/gufa-guide.jpg)](https://tianemon.github.io/EasyMint/#demo-video)

[Watch the getting started video · 1:28](https://tianemon.github.io/EasyMint/#demo-video)

## Quick start

1. Download EasyMint from [GitHub Releases](https://github.com/tianemon/EasyMint/releases/latest).
2. Follow the setup guide to connect a model provider using the account authorization or API key it supports.
3. Create a project or open a folder, then describe what you want to build. For UI work, preview the prototype first if needed.

| Platform | Download |
| --- | --- |
| macOS · Apple silicon | `.dmg` |
| Windows · x64 | `.exe` installer / portable `.zip` |
| Linux · x64 | `.AppImage` / `.deb` / `.tar.gz` |

**First-time installation on macOS:** macOS marks downloaded apps as quarantined so Gatekeeper can check them on first launch. This package is not signed with an Apple Developer ID or notarized, so macOS may block it from opening. Confirm that the DMG came from the official GitHub Releases page linked above, then drag EasyMint into Applications. If macOS blocks the first launch, run this in Terminal:

```bash
sudo xattr -rd com.apple.quarantine /Applications/EasyMint.app
```

This command recursively removes the `com.apple.quarantine` attribute from `/Applications/EasyMint.app` and the files inside it. Reopen EasyMint; it should no longer encounter the same first-launch block caused by that flag. The command does not sign or notarize the app, disable Gatekeeper, or affect other apps. If you manually download and install a newer copy and see the same warning, run the command again. You can also use **System Settings → Privacy & Security → Open Anyway**.

The Windows portable build and Linux releases require manual updates. See [installation and updates](guides/workspace.en.md#installation-and-updates).

<a name="agent-templates"></a>
## Deploy MiBo

- **Try it locally:** Open MiBo in the EasyMint sidebar, choose the option to have Mint set it up, and select the local computer.
- **Keep it running on your own host:** Use a small cloud server or a machine on your LAN. Select an existing SSH connection in the setup flow and follow the prompts. Pair other EasyMint clients to the same host with pairing information. Each device must grant access to its projects.

The desktop installer includes a MiBo deployment bundle. Updating the desktop app does not update a separately deployed host; update that host as well to use new host features. MiBo has a separate model configuration. EasyMint and MiBo are open source and do not require an app subscription. Model providers, hosting and other third-party services bill separately. See the [server guide](resources/mibo/README.md) (Chinese).

### Mobile access

The [released mobile app](https://github.com/tianemon/EasyMintMobile/releases/latest) pairs with EasyMint on the same local network so you can view and continue your computer’s project sessions. Connecting an Android client directly to a self-hosted MiBo is a separate preview feature and requires a compatible client and MiBo host. Check each client’s release notes for what has shipped.

## Data and permissions

Development files and sessions stay on your computer by default; MiBo conversations are stored on the host you choose. Model requests send the relevant content to the selected provider. Development sessions offer read-only, standard and full-access modes. Full access does not use the OS sandbox. [Privacy and data handling](PRIVACY.md) · [Environment and permissions](guides/workspace.en.md#environment-and-permissions)

## Documentation

- [Workspace guide](guides/workspace.en.md): models, search, voice, Skills / MCP, mobile access, permissions and setup
- [MiBo server guide](resources/mibo/README.md): manual deployment, pairing, storage and migration (Chinese)
- [Changelog](CHANGELOG.md) · [Local development](guides/workspace.en.md#local-development) · [MIT license](LICENSE)

## Contact

[Open an issue](https://github.com/tianemon/EasyMint/issues) for feedback and bug reports, or join QQ group **730870205** (Chinese).

For enterprise deployment or custom development, contact the developer: [QQ Mail](mailto:811978297@qq.com) · [Gmail](mailto:th811978297@gmail.com).
