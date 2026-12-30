<p align="center">
  <img src="./apps/web/src/assets/mediagrab-wordmark.svg" width="390" valign="middle" alt="MediaGrab" />
</p>

<div style="height: 25px"></div>

> **A local-first media workspace for your desktop.**
>
> Turn a link into a clear, trackable download task, then keep the result on your own device.

[简体中文](./README.zh.md) · [Technical design](./docs/TECH-DESIGN.md) · [Technology choices](./docs/technology-selection.md)

MediaGrab brings link parsing, media selection, downloads, and task history into one focused desktop workspace. The project began as an effort to make saving authorized media less scattered and more understandable: one place to see what a link contains, what can actually be downloaded, and what happened to each task.

## Version scope

The downloads below are for **v0.1.0 pre-release**. Feature and build instructions describe the **0.1.1 development source**. Use **Start** on a queued task to begin downloading. Select the task to view details and use the separate **Cancel** button to stop it. The current source preserves existing files by numbering new outputs and requires a download directory that supports hard links. If a selected quality becomes unavailable, parse the link again.

[Project status and acceptance gaps (Chinese)](./docs/project-status.md)

## Download v0.1.0

[Download MediaGrab v0.1.0](https://github.com/colinSnake/media-grab/releases/tag/v0.1.0) — the first desktop **pre-release**, published on October 29, 2026. It brings link parsing, video/audio selection, download tracking, and task history into one local workspace. Installers include Node.js, FFmpeg, and yt-dlp, so these tools do not need to be installed separately.

Choose the installer for your system from the release page's **Assets**:

| System | Installer |
| --- | --- |
| macOS Apple Silicon (M series) | `MediaGrab_0.1.0_aarch64.dmg` |
| macOS Intel | `MediaGrab_0.1.0_x64.dmg` |
| Windows x64 (64-bit Intel/AMD) | `MediaGrab_0.1.0_x64-setup.exe` |
| Linux x64 | `MediaGrab_0.1.0_amd64.AppImage` |

All four build targets passed CI builds and installed-package smoke tests. This is an early preview: installers are unsigned and have not been notarized by Apple, and real-device testing is ongoing. SHA-256 digests are shown with each release asset.

The **Source code** archives shown on the release page are GitHub-generated source snapshots, not installers.

## Why MediaGrab

Media workflows are often split between browser tabs, command-line tools, format guesswork, and files with unclear names. MediaGrab aims to make that process feel like a dependable local tool instead: paste a link, inspect the available media, choose an output, and follow the task through to a file on your computer.

The project is evolving from a Bilibili-focused prototype into a platform-adapter-based workspace. Bilibili, Douyin, and Xiaohongshu paths are present in the codebase; platform behavior and access can vary, so support is not a promise that every link or quality is available. The longer-term direction is a reliable cross-platform desktop app with honest capability reporting, recoverable tasks, and a self-contained runtime.

## Product principles

- **Local first:** Tasks, settings, account data, and downloaded files belong on your device.
- **One workflow, many sources:** Platform-specific details stay behind adapters and a shared media model.
- **Show what is actually available:** Login requirements, quality limits, expired links, missing tools, and platform errors should be understandable rather than silently hidden.
- **Keep the core replaceable:** The interface, desktop shell, and media engine have separate responsibilities, so the current runtime can evolve without rewriting the product experience.
- **Respect access and ownership:** Use only content you are authorized to access and save. MediaGrab is not designed to bypass DRM, paywalls, or platform restrictions.

## How it fits together

| Layer | Technology | In plain terms |
| --- | --- | --- |
| Desktop shell | Tauri 2 + Rust | Creates the native app window and platform-specific bundles. |
| Interface | React 19 + TypeScript + Vite | The workspace for links, media choices, tasks, and settings. |
| Local service | Node.js + Fastify | Shared business core for parsing, task orchestration, local APIs, and persistence. |
| Shared contracts | TypeScript + Zod | Keeps the interface and service aligned on data shapes and validation. |
| Local storage | SQLite | Stores settings and task records; media files remain ordinary files. |
| Media tools | FFmpeg and yt-dlp | Handle media processing and selected platform extraction workflows. |

The current repository is a working desktop application whose business core is Node.js/Fastify. Tauri provides the desktop shell and Rust-native integration. Release tooling now prepares the Node core and stages checksum-verified FFmpeg/yt-dlp resources; see [Build for desktop](#build-for-desktop) and the [media tools release plan](./docs/media-tools.md).

## Platform Cookies

Under **App Settings**, you can paste your own Bilibili, Douyin, Xiaohongshu, or YouTube Cookie. Douyin, Xiaohongshu, and YouTube accept a Cookie header or a Netscape-format export. YouTube Cookies are passed to yt-dlp when extracting resources that require sign-in; they do **not** guarantee higher-bitrate formats. The end-to-end YouTube download flow has not yet been verified with a real account Cookie.

The local vault encrypts your Cookies. You can inspect the ciphertext or clear the saved credential. Bilibili rechecks a signed-out response for an established session. For other platforms, a saved Cookie does not confirm sign-in. See [account decisions](./docs/account-authentication.md).

In App Settings, the download directory, yt-dlp path, and default output each save automatically when their field loses focus. The per-platform **Save / Clear** buttons manage only that platform's Cookie.

## Local media upscaling (macOS Apple Silicon development builds)

Choose **Media tools → Media upscale**, select a local MP4 or a single PNG/JPEG and an output directory, then confirm processing. The separate queue runs 2× enhancement on demand. Retrying starts over. Removing a record keeps the source and output files.

Only process authorized material. Image repair is off by default and needs a separate local test model. Base installers omit these development resources. Video input supports SDR up to 4K. Larger outputs require hardware HEVC. Start with a short clip to estimate time and disk space.

[Supported inputs and testing](./docs/视频超分测试指南.md#3-首次验收建议) · [Developer setup](./docs/视频超分测试指南.md#2-手动启动开发版)

## Build for desktop

Run `pnpm install --frozen-lockfile` at the repository root. Choose the workflow that matches your goal.

| Goal | Workflow |
| --- | --- |
| Validate the source | `pnpm typecheck`, `pnpm test`, and `pnpm build` cover shared, server and web builds. |
| Base desktop packages | Use [Desktop builds](./docs/desktop-ci.md) for macOS arm64/x64 DMG, Windows NSIS, Linux deb and AppImage. |
| Local upscale test DMG | On macOS Apple Silicon with staged tools and the pinned LaMa model, follow the [test guide](./docs/视频超分测试指南.md) and run `MEDIAGRAB_ALLOW_DEVELOPMENT_UPSCALE=1 pnpm build:desktop`. This package is for local tests only. |
| Local release build | `pnpm build:desktop:release` requires pinned target tools and notices, and rejects the test model. On macOS arm64 it also requires reviewed, signed upscale resources. Development resources fail this check. |

[Storage and environment checks for local builds](./docs/local-build.md)

For hosted builds, add `build-ci-cd` to the latest pushed commit message or open **Actions → Desktop builds → Run workflow**. The workflow builds macOS arm64/x64, Windows x64, and Linux x64 installers, including the Node runtime, FFmpeg, and yt-dlp. Branch builds upload Actions artifacts. Version tags run the same checks and create a draft GitHub Release; the **Publish existing desktop build** workflow can also create a draft from a previously successful build. See [Desktop CI](./docs/desktop-ci.md) for triggers, downloads, and tool version updates.

### Build prerequisites

- **All platforms:** Node.js `>=22.5`, pnpm, Rust stable via rustup, and the platform's native build tools.
- **macOS:** Xcode Command Line Tools (`xcode-select --install`).
- **Windows:** Microsoft C++ Build Tools with “Desktop development with C++”, the MSVC Rust toolchain, and WebView2 Runtime. MSI packaging may also require the Windows Script Host optional feature (VBScript).
- **Linux (Debian/Ubuntu):** Tauri's GTK/WebKit development libraries and a C/C++ toolchain. Consult the official [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for the package list for your distribution.

Local test disk images are written to `apps/desktop/src-tauri/target/release/bundle/dmg/`.

For development on macOS/Linux, `pnpm run dev` (alias: `pnpm dev:desktop`) starts the Tauri window, Vite frontend, and local Node service. The port cleanup script currently rejects Windows. Use separate `pnpm dev:server` and `pnpm dev:web` sessions for browser development there after building shared. See [project structure and development conventions](./docs/project-structure-and-conventions.md) for more workflows.

## Documentation

[Task index](./docs/index.md) · [Upscale decisions and evidence](./docs/视频超分集成实施方案.md)

## Responsible use

Use MediaGrab only for content you have the right to access, download, and retain. Follow applicable laws and each platform's terms. The project does not aim to defeat DRM, bypass paid or regional restrictions, remove watermarks, or use shared credentials.

## License

MediaGrab is licensed under the [MIT License](./LICENSE).

Third-party dependencies and bundled tools, including FFmpeg, LAME, and yt-dlp, retain their respective licenses. See the license notices included with those components.
