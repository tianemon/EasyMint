[简体中文](README.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png?v=m-quarter" />
    <img src="assets/appicon-light.png?v=m-quarter" width="72" alt="EasyMint" />
  </picture>
</p>

<h1 align="center">EasyMint</h1>

<p align="center"><strong>Build an app with AI on your computer. Send feedback and receive the next build on your phone.</strong></p>
<p align="center">EasyMint is an open-source AI coding workspace with MiBo, an enterprise-grade Personal Agent platform you can self-host.</p>

<p align="center">
  <a href="https://github.com/tianemon/EasyMint/releases/latest"><img src="https://img.shields.io/github/v/release/tianemon/EasyMint?label=EasyMint%20Desktop&amp;style=for-the-badge&amp;logo=github&amp;logoColor=white&amp;color=1F6FEB" alt="EasyMint desktop release" /></a>
  <a href="https://github.com/tianemon/EasyMintMobile/releases/latest"><img src="https://img.shields.io/github/v/release/tianemon/EasyMintMobile?label=Android&amp;style=for-the-badge&amp;logo=android&amp;logoColor=white&amp;color=237A53" alt="EasyMint Android release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748B?style=flat&amp;logo=opensourceinitiative&amp;logoColor=white" alt="MIT license" /></a>
</p>

<p align="center"><a href="https://tianemon.github.io/EasyMint/#tour">Try the demo</a> · <a href="https://github.com/tianemon/EasyMint/releases/latest">Download desktop</a> · <a href="https://github.com/tianemon/EasyMintMobile/releases/latest">Get Android</a> · <a href="#deploy-mibo">Deploy MiBo</a></p>

[![What can you do with EasyMint? Watch the demo · 1:28](docs/assets/readme/walkthrough.jpg)](https://tianemon.github.io/EasyMint/#demo-video)

**[Watch the demo · 1:28](https://tianemon.github.io/EasyMint/#demo-video)**　In the GuFa demo, the first Android build cuts off the scores. Send MiBo a screenshot, then open the revised build on the same phone to check the fix.

[Try the interactive workspace](https://tianemon.github.io/EasyMint/#tour) with sample data. No installation, sign-in or API key required.

## From idea to delivery

Open a project in **EasyMint** and build it with **Mint**, the project assistant. Away from your desk, ask **MiBo** to delegate changes to Mint on an authorized computer. Progress and files come back to the same conversation.

| Describe your idea | Review the changes |
| --- | --- |
| ![GuFa analysis home page](docs/assets/readme/project.jpg) | ![File changes from Mint](docs/assets/readme/review.jpg) |
| Describe the app and try the prototype in the built-in browser before refining it. | Open the change card, review each file’s diff, then keep or undo the edits. |

| Send a screenshot | Host your own assistant |
| --- | --- |
| ![Screenshot and request in MiBo](docs/assets/readme/phone.jpg) | ![MiBo setup options](docs/assets/readme/mibo.jpg) |
| Show MiBo what broke on your phone. Press and hold the returned file card to save the new build. | Ask Mint to set up MiBo locally or on a server. Server tasks can run independently. Access to a computer’s projects requires that computer to be online and authorized. |

## Features at a glance

| Area | What you can do |
| --- | --- |
| Development | Create or open projects, compare designs, preview pages and inspect diffs |
| Collaboration | Queue messages, steer active tasks, pin reports and check off acceptance criteria |
| Devices | Resume sessions, retrieve files from authorized folders, schedule checks and delegate work |
| Messaging | Continue private chats on [Weixin, QQ, Feishu and more](resources/prompts/mibo-handbook/channels.md). Set separate histories and roles for [groups](resources/prompts/mibo-handbook/groups.md) (Chinese) |
| Voice and characters | Interrupt [full-duplex calls](PRIVACY.md#28-mibo-语音通话可选) and install [custom desktop animations](docs/mibo-pet-packs.md) |
| Extensions | Choose providers, search the web, use Skills and MCP, manage memory and permissions |

## Quick start

1. Download EasyMint from [GitHub Releases](https://github.com/tianemon/EasyMint/releases/latest).
2. Follow the setup guide to connect a model provider using the account authorization or API key it supports.
3. Create a project or open a folder, then describe what you want to build. For UI work, preview the prototype first if needed.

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

<p>
  <a href="resources/mibo/README.md"><img src="https://img.shields.io/badge/MiBo%20Host-0.2.1-8250DF?style=for-the-badge" alt="MiBo Host 0.2.1" /></a>
  <a href="https://github.com/earendil-works/pi/releases/tag/v1.10.0"><img src="https://img.shields.io/badge/Pi%20SDK-1.10.0-AC5A27?style=flat" alt="Pi SDK 1.10.0" /></a>
  <a href="https://github.com/electron/electron/releases/tag/v43.8.10"><img src="https://img.shields.io/badge/Electron-43.8.10-214267?style=flat&amp;logo=electron&amp;logoColor=9FEAF9" alt="Electron 43.8.10" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19.3.0-147E9A?style=flat&amp;logo=react&amp;logoColor=61DAFB" alt="React 19.3.0" /></a>
</p>
