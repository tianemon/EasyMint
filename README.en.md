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
  <a href="resources/mibo/README.md"><img src="https://img.shields.io/badge/MiBo%20Host-0.2.7-8250DF?style=for-the-badge" alt="MiBo Host 0.2.7" /></a>
</p>

<p align="center">
  <a href="https://github.com/earendil-works/pi/releases/tag/v1.12.0"><img src="https://img.shields.io/badge/Pi%20SDK-1.12.0-AC5A27?style=flat" alt="Pi SDK 1.12.0" /></a>
  <a href="https://github.com/electron/electron/releases/tag/v43.8.10"><img src="https://img.shields.io/badge/Electron-43.8.10-214267?style=flat&amp;logo=electron&amp;logoColor=9FEAF9" alt="Electron 43.8.10" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19.3.0-147E9A?style=flat&amp;logo=react&amp;logoColor=61DAFB" alt="React 19.3.0" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748B?style=flat&amp;logo=opensourceinitiative&amp;logoColor=white" alt="MIT license" /></a>
</p>

<p align="center"><strong>EasyMint is an open-source AI coding workspace. MiBo is its self-hostable, enterprise-grade Personal Agent platform.</strong></p>

<p align="center"><a href="https://tianemon.github.io/EasyMint/#tour">Try the demo</a> · <a href="https://github.com/tianemon/EasyMint/releases/latest">Download desktop</a> · <a href="https://github.com/tianemon/EasyMintMobile/releases/latest">Get Android</a> · <a href="#deploy-mibo">Deploy MiBo</a></p>

[![What can you do with EasyMint? Watch the demo · 1:28](docs/assets/readme/walkthrough.jpg)](https://tianemon.github.io/EasyMint/#demo-video)

**[Watch the demo · 1:28](https://tianemon.github.io/EasyMint/#demo-video)**　In the GuFa demo, the first Android build cuts off the scores. Send MiBo a screenshot, then open the revised build on the same phone to check the fix.

[Try the interactive workspace](https://tianemon.github.io/EasyMint/#tour) with sample data. No installation, sign-in or API key required.

## Features at a glance

| Area | What you can do |
| --- | --- |
| Development | Ask Mint for a prototype, try it in the built-in browser, then review and keep or undo edits by file |
| Collaboration | Queue messages, steer active tasks, pin reports and check off acceptance criteria |
| Devices | Ask MiBo to delegate work to authorized computers, retrieve files and report progress on your phone |
| Project workspace | Add folders to one project, search past conversations and pin interactive cards to project pages |
| MiBo tools | Open **More** on desktop or **Features** on mobile. Notes and the file library are on by default. Turn on journals or bookkeeping when needed. |
| Custom plugins | Ask MiBo to build a reusable tool or a page. Manage it in [Plugins](resources/prompts/mibo-handbook/plugins.md). |
| Messaging | Continue private chats on [Weixin, QQ, Feishu and more](resources/prompts/mibo-handbook/channels.md). Set separate histories and roles for [groups](resources/prompts/mibo-handbook/groups.md) (Chinese) |
| Voice and characters | Interrupt [full-duplex calls](PRIVACY.md#28-mibo-语音通话可选) and install [custom desktop animations](docs/mibo-pet-packs.md) |
| Images | Enable image generation in Settings → Models and choose a provider. Describe an image, attach references or refine a previous result. Mint saves the files in your project. |
| Extensions | Choose providers, search the web, use Skills and MCP, manage memory and permissions |

## Quick start

1. Download EasyMint from [GitHub Releases](https://github.com/tianemon/EasyMint/releases/latest).
2. Follow the setup guide to connect a model provider using the account authorization or API key it supports.
3. Create a project with a name and folder, follow the guided setup, or open an existing folder. You can add more working directories later.

| Platform | Download |
| --- | --- |
| macOS · Apple silicon | `.dmg` |
| Windows · x64 | `.exe` installer / portable `.zip` |
| Linux · x64 | `.AppImage` / `.deb` / `.tar.gz` |

<details>
<summary>Trouble opening EasyMint on macOS?</summary>

The macOS build is unsigned and not notarized. Verify the download source and see [installation and updates](guides/workspace.en.md#installation-and-updates).

</details>

The Windows portable build and Linux releases require manual updates. See [installation and updates](guides/workspace.en.md#installation-and-updates).

<a name="agent-templates"></a>
## Deploy MiBo

- **Try it locally:** Open MiBo in the EasyMint sidebar, choose the option to have Mint set it up, and select the local computer.
- **Keep it running on your own host:** Use a small cloud server or a machine on your LAN. Select an existing SSH connection in the setup flow and follow the prompts. Pair other EasyMint clients to the same host with pairing information. Each device must grant access to its projects.

The desktop installer includes a MiBo deployment bundle. Updating the desktop app does not update a separately deployed host; update that host as well to use new host features. MiBo has a separate model configuration. EasyMint and MiBo are open source and do not require an app subscription. Model providers, hosting and other third-party services bill separately. See the [server guide](resources/mibo/README.md) (Chinese).

### Mobile access

- **Resume a project.** Pair with EasyMint on the same local network to continue a desktop session.
- **Connect to MiBo.** Pair the [Android app](https://github.com/tianemon/EasyMintMobile) separately with a compatible MiBo host to exchange files and manage tasks. The demo devices are already paired and authorized.

### Enterprise deployment

MiBo is an enterprise-grade Personal Agent platform. Deploy it on an internal network and integrate your team’s models, tools and workflows. [Contact us](#contact) about customization. Multi-host clustering, enterprise permissions and deployment orchestration are not yet available.

## Data and permissions

Development files and sessions stay on your computer by default; MiBo conversations are stored on the host you choose. Model requests send the relevant content to the selected provider. Development sessions offer read-only, standard and full-access modes. Full access does not use the OS sandbox. [Privacy and data handling](PRIVACY.md) · [Environment and permissions](guides/workspace.en.md#environment-and-permissions)

## Documentation

- [Workspace guide](guides/workspace.en.md): models, search, voice, Skills / MCP, mobile access, permissions and setup
- [MiBo server guide](resources/mibo/README.md): manual deployment, pairing, storage and migration (Chinese)
- [Changelog](CHANGELOG.md) · [Local development](guides/workspace.en.md#local-development) · [MIT license](LICENSE)

## Contact

[Open an issue](https://github.com/tianemon/EasyMint/issues) for feedback and bug reports, or join QQ group **730870205** (Chinese).

For enterprise deployment or custom development, contact the developer: [QQ Mail](mailto:811978297@qq.com) · [Gmail](mailto:th811978297@gmail.com).
