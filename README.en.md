[简体中文](README.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png" />
    <img src="assets/appicon-light.png" width="88" alt="EasyMint" />
  </picture>
</p>

<h1 align="center">EasyMint · MiBo</h1>

<p align="center"><strong>An open-source AI coding workspace and a personal agent you can self-host.</strong></p>

<p align="center">
  <a href="https://tianemon.github.io/EasyMint/#tour"><strong>Try the interactive demo</strong></a> ·
  <a href="https://github.com/tianemon/EasyMint/releases/latest">Download EasyMint</a> ·
  <a href="https://github.com/tianemon/EasyMintMobile/releases/tag/v0.3.0">Download for Android</a> ·
  <a href="#deploy-mibo">Deploy MiBo</a>
</p>

## What you can do

### Personal use

- **Build a project of your own.** Describe your idea in EasyMint, try a clickable prototype, and have Mint implement it. You can also open an existing project, run tests, and review the changes from each turn.
- **Give MiBo work to do in the background.** Ask it to pick up a task at a scheduled time or check a project on an authorized Windows device. Keep chatting while it works, then read the result in the conversation or revisit the task thread.
- **Use your own server and model.** If hosted assistants such as Dots or Muse are unavailable to you, or you prefer not to pay for another assistant subscription, run MiBo on a small cloud server and use a pay-as-you-go API such as DeepSeek. Hosting is billed separately.

### Enterprise use

- **Deploy in your own environment.** Run MiBo on your network or server, connect the models your team uses, and grant project access per device.
- **Adapt it to your workflow.** Use MiBo as an open-source Super Agent foundation and connect internal tools and workflows. For example, schedule regular project checks and have MiBo report the results in chat. For custom work, [contact the developer](#contact).

## Interactive demo

[Open the interactive workspace](https://tianemon.github.io/EasyMint/#tour). No install, sign-in or API key is needed. Try creating a project, pairing and assigning a task in MiBo, reviewing a file diff, or queuing a message. The demo uses sample data and does not access your files or devices.

### Product demo

https://github.com/user-attachments/assets/6f5104ec-d870-46e1-942b-42a9b10dbe99

1:41 · MiBo deployment, background tasks, and the EasyMint workspace. [Watch on the website](https://tianemon.github.io/EasyMint/#demo-video)

## MiBo on Android

Pair your phone with a desktop or self-hosted MiBo host to chat, receive files, and manage to-dos

<p align="center">
  <a href="https://github.com/tianemon/EasyMintMobile/releases/tag/v0.3.0">
    <img src="docs/assets/readme/mibo-android.png" width="320" alt="MiBo Android chat preview with sample data in a phone frame" />
  </a>
  <br />
  <sub>Interface preview with sample data</sub><br />
  <a href="https://github.com/tianemon/EasyMintMobile/releases/tag/v0.3.0"><strong>Download for Android · GitHub Releases</strong></a>
</p>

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

MiBo has a separate model configuration. EasyMint and MiBo are open source and do not require an app subscription. Model providers, hosting and other third-party services bill separately. See the [server guide](resources/mibo/README.md) (Chinese).

## Data and permissions

Development files and sessions stay on your computer by default; MiBo conversations are stored on the host you choose. Model requests send the relevant content to the selected provider. Development sessions offer read-only, standard and full-access modes. Full access does not use the OS sandbox. [Privacy and data handling](PRIVACY.md) · [Environment and permissions](guides/workspace.en.md#environment-and-permissions)

## Documentation

- [Workspace guide](guides/workspace.en.md): models, search, voice, Skills / MCP, mobile access, permissions and setup
- [MiBo server guide](resources/mibo/README.md): manual deployment, pairing, storage and migration (Chinese)
- [Changelog](CHANGELOG.md) · [Local development](guides/workspace.en.md#local-development) · [MIT license](LICENSE)

## Contact

[Open an issue](https://github.com/tianemon/EasyMint/issues) for feedback and bug reports, or join QQ group **730870205** (Chinese).

Teams can use MiBo as an open-source, self-hosted Super Agent foundation and connect their own tools and workflows. For custom deployments or development, contact the developer: [QQ Mail](mailto:811978297@qq.com) · [Gmail](mailto:th811978297@gmail.com).
