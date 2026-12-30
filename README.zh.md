<p align="center">
  <img src="./apps/web/src/assets/mediagrab-wordmark.svg" width="390" valign="middle" alt="MediaGrab" />
</p>

<div style="height: 25px"></div>

> **把多平台媒体整理，变成一件清楚、可追踪的本地工作。**
>
> 粘贴链接，查看可用内容，创建下载任务，把文件留在自己的设备上。

[English](./README.md) · [技术设计](./docs/TECH-DESIGN.md) · [项目技术选型](./docs/technology-selection.md)

MediaGrab 是一款面向个人用户的本地媒体工作台，目标是把链接解析、视频/音频选择、下载进度和任务历史放到同一个桌面应用里。项目从解决“工具分散、资源看不懂、下载过程难追踪”开始：让用户知道链接里有什么、当前账号实际能获取什么，以及每个任务最后发生了什么。

## 版本与使用范围

以下下载表对应 **v0.1.0 预发布**。后面的功能说明对应 **0.1.1 开发源码**。先加入队列，再点「开始」下载。点任务主体查看详情，点「取消」停止任务。当前源码遇到同名文件会自动加序号，需要下载目录支持硬链接。所选画质失效时会提示重新解析。

[当前进度与验收缺口](./docs/project-status.md)

## 下载 v0.1.0

[前往 Release 下载页面](https://github.com/colinSnake/media-grab/releases/tag/v0.1.0) — 首个桌面**预发布版本**，发布于 2026 年 10 月 29 日。提供链接解析、视频/音频选择、下载进度和任务历史等功能，安装包已内置 Node.js、FFmpeg 和 yt-dlp，无需另外安装这些工具。

在发布页面的 **Assets（附件）** 中选择对应系统的安装包：

| 系统 | 安装包 |
| --- | --- |
| macOS Apple Silicon（M 系列芯片） | `MediaGrab_0.1.0_aarch64.dmg` |
| macOS Intel | `MediaGrab_0.1.0_x64.dmg` |
| Windows x64（Intel/AMD 64 位） | `MediaGrab_0.1.0_x64-setup.exe` |
| Linux x64 | `MediaGrab_0.1.0_amd64.AppImage` |

四个构建目标均已通过 CI 构建和安装后烟测。当前仍是早期预览版：安装包尚未签名或完成 Apple 公证，实机验收仍在继续。每个安装包的 SHA-256 可在 Release 附件信息中查看。

Release 页面自动显示的 **Source code** 压缩包是 GitHub 提供的源码快照，不是安装包。

## 项目缘起与愿景

保存一段自己有权访问的媒体，常常要在浏览器、命令行、格式转换工具和一堆文件之间来回切换。MediaGrab 希望把这条流程变成一件可理解、可管理的本地工作：粘贴链接，检查资源，选择产物，跟踪任务，最后在电脑上找到文件。

仓库历史从 2026 年 10 月 16 日的初始提交开始，随后逐步加入 B 站解析与下载链路，再扩展到通用媒体模型、抖音/小红书适配、账号管理和任务工作区。现在它正从以 B 站为中心的原型，演进为基于平台适配器的多来源工作台。代码中已有多个平台的接入路径，但平台规则、登录状态和资源可用性会变化，因此“有适配器”不代表任意链接或清晰度都一定可用。

我们的长期愿景是：做一款跨 macOS、Windows、Linux 的可靠桌面工具，让能力边界说清楚、任务状态可追踪、数据留在本机，并提供内置 Node、FFmpeg 和 yt-dlp 的桌面版本。

## 项目原则

- **本地优先**：任务、设置、账号信息和下载文件由用户自己的设备保存。
- **多来源、同一套流程**：平台差异放在适配器内部，产品界面使用统一媒体模型。
- **能力如实呈现**：登录要求、画质限制、链接失效、工具缺失和平台错误都应该有明确反馈。
- **模块边界清楚**：界面、桌面窗口和媒体处理各司其职，让当前实现可以逐步演进。
- **尊重访问权限**：只处理用户有权访问和保存的内容，不以绕过 DRM、付费或平台限制为目标。

## 技术栈一览

| 部分 | 技术 | 通俗说明 |
| --- | --- | --- |
| 桌面外壳 | Tauri 2 + Rust | 创建原生应用窗口，并生成各系统的安装包。 |
| 用户界面 | React 19 + TypeScript + Vite | 链接输入、媒体选择、任务和设置所在的界面。 |
| 本地服务 | Node.js + Fastify | 负责解析、任务编排、本机 API 和数据访问，也是 Web 与桌面共用的业务核心。 |
| 共享数据约定 | TypeScript + Zod | 让界面与服务对“数据长什么样、输入是否合法”有共同约定。 |
| 本地存储 | SQLite | 保存设置和任务记录；媒体文件仍作为普通文件存放。 |
| 媒体工具 | FFmpeg、yt-dlp | 分别参与媒体处理，以及部分平台的格式提取流程。 |

更完整的选型理由、优缺点和当前/目标架构见[项目技术选型](./docs/technology-selection.md)。

## 平台 Cookie

在「应用设置」的 B站、抖音、小红书或 YouTube 标签下，可以粘贴自己账号的 Cookie；抖音、小红书和 YouTube 支持 Cookie 请求头或 Netscape Cookie 文件内容。YouTube Cookie 会交给 yt-dlp 用于解析需要登录的资源，**不保证获得更高码率**；目前尚未使用真实 YouTube Cookie 验收完整下载链路。

Cookie 在本地加密保管。保存后显示密文，用户可主动清除。B 站对已验证账号的未登录响应会复核，其他平台显示“已保存”不保证登录有效。详见[认证与过期处理](./docs/account-authentication.md)。

设置弹窗左侧的下载目录、yt-dlp 路径和默认输出在编辑后失焦时分别自动保存；右侧各平台的「保存 / 清空」只管理该平台 Cookie，不代替左侧参数保存。

## 手动构建桌面版

先在仓库根目录执行 `pnpm install --frozen-lockfile`。按用途选择入口。

| 用途 | 入口与前提 |
| --- | --- |
| 常规验证 | `pnpm typecheck`、`pnpm test`、`pnpm build`。常规构建生成 shared、服务端与 Web 产物。 |
| 四目标基础安装包 | 使用 [Desktop builds 工作流](./docs/desktop-ci.md)。CI 分别构建两种 macOS DMG、Windows NSIS、Linux deb 与 AppImage。 |
| 本机超分测试包 | 仅适用于已备齐本机工具、超分依赖和指定 LaMa 模型的 macOS Apple Silicon。按[测试指南](./docs/视频超分测试指南.md)检查后执行 `MEDIAGRAB_ALLOW_DEVELOPMENT_UPSCALE=1 pnpm build:desktop`，产物仅供本地测试。 |
| 本地发行构建 | `pnpm build:desktop:release` 需要目标平台的运行时、固定工具及声明，拒绝测试模型。macOS arm64 还要求已审核且签名的超分资源，本机开发资源无法通过该检查。 |

[打包前的存储与环境检查](./docs/local-build.md)

最新推送的提交信息包含 `build-ci-cd` 时会自动构建；也可以使用仓库的 **Actions → Desktop builds → Run workflow** 手动一次构建 macOS（Apple 芯片和 Intel）、Windows x64、Linux x64 安装包。CI 会自动准备随包 Node、FFmpeg 和 yt-dlp，详细触发方式和产物下载说明见 [GitHub Actions 桌面构建](./docs/desktop-ci.md)。

本地的测试 DMG 会写入 `apps/desktop/src-tauri/target/release/bundle/dmg/`。

### 构建前准备

- **所有系统**：Node.js `>=22.5`、pnpm、通过 rustup 安装的稳定版 Rust，以及对应系统的原生编译工具。
- **macOS**：安装 Xcode Command Line Tools：`xcode-select --install`。
- **Windows**：安装 Microsoft C++ Build Tools，并勾选“使用 C++ 的桌面开发”；使用 MSVC Rust 工具链，并确保 WebView2 Runtime 可用。构建 MSI 报 `light.exe` 错误时，检查 Windows 可选功能中的 VBScript。
- **Linux（Debian/Ubuntu）**：安装 GTK/WebKitGTK 开发库及 C/C++ 编译工具链。其他发行版的依赖包名称不同，请查看 [Tauri 官方前置要求](https://v2.tauri.app/zh-cn/start/prerequisites/)。

### 当前发行限制

发行构建会准备随包提供的 Node.js/Fastify 核心，并对 FFmpeg/yt-dlp 的输入和版本进行校验。macOS arm64/x64、Windows x64、Linux x64 均已通过 CI 构建和安装后烟测，v0.1.0 预发布已公开；签名、Apple 公证和更完整的实机验收仍待完成。Rust 负责 Tauri 桌面外壳和原生系统集成，不替换现有 Node 业务核心。

## 开发

下方桌面开发入口适用于 macOS/Linux，会先检查 9067 和 9070 并结束识别出的本项目旧开发进程。Windows 当前会在端口清理脚本中直接退出，浏览器开发可在 `pnpm build:shared` 后分别运行 `pnpm dev:server` 和 `pnpm dev:web`。

```bash
pnpm install
pnpm run dev
```

`pnpm run dev`（别名：`pnpm dev:desktop`）会启动 Tauri 窗口、Vite 界面和本地 Node 服务。单独运行检查时可用：`pnpm typecheck`、`pnpm test`、`pnpm build`。

## 媒体超分（macOS Apple Silicon，本地开发版）

在 **媒体工具 → 媒体超分** 中选择本地 MP4 或单张 PNG/JPEG、输出目录，再确认处理。超分独立排队，按需进行 2× 增强，不会自动处理下载内容。失败重做会重新检查并从头处理，删除记录保留源文件和结果。

仅供授权素材使用。图片区域修补默认关闭，需要单独的本机测试模型。基础安装包不提供这些开发资源。视频最高支持 4K SDR 输入，超过 4K 的输出依赖硬件 HEVC。先用短片评估耗时和空间。

[支持范围与手工验收](./docs/视频超分测试指南.md#3-首次验收建议) · [开发工具与模型准备](./docs/视频超分测试指南.md#2-手动启动开发版)

## 文档

[按任务查阅文档](./docs/index.md) · [媒体超分证据索引](./docs/视频超分集成实施方案.md)

## 合规使用

请仅使用 MediaGrab 处理你有权访问、下载和保存的内容，并遵守适用法律及平台服务条款。本项目不以破解 DRM、绕过付费或区域限制、去水印或共享账号凭据为目标。

## 许可证

MediaGrab 采用 [MIT 许可证](./LICENSE)。

第三方依赖和随包工具（包括 FFmpeg、LAME 和 yt-dlp）仍遵循各自的许可证，详见对应组件附带的许可证说明。
