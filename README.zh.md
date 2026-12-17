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

我们的长期愿景是：做一款跨 macOS、Windows、Linux 的可靠桌面工具，让能力边界说清楚、任务状态可追踪、数据留在本机，并提供不要求用户手动安装 Node 的桌面版本；FFmpeg/yt-dlp 则根据体积、许可和平台支持选择随包提供或按需准备。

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
| 本地服务 | Node.js 22 + Fastify | 负责解析、任务编排、本机 API 和数据访问，也是 Web 与桌面共用的业务核心。 |
| 共享数据约定 | TypeScript + Zod | 让界面与服务对“数据长什么样、输入是否合法”有共同约定。 |
| 本地存储 | SQLite | 保存设置和任务记录；媒体文件仍作为普通文件存放。 |
| 媒体工具 | FFmpeg、yt-dlp | 分别参与媒体处理，以及部分平台的格式提取流程。 |

更完整的选型理由、优缺点和当前/目标架构见[项目技术选型](./docs/technology-selection.md)。

## 平台 Cookie

在「应用设置」的 B站、抖音、小红书或 YouTube 标签下，可以粘贴自己账号的 Cookie；抖音、小红书和 YouTube 支持 Cookie 请求头或 Netscape Cookie 文件内容。YouTube Cookie 会交给 yt-dlp 用于解析需要登录的资源，**不保证获得更高码率**；目前尚未使用真实 YouTube Cookie 验收完整下载链路。

Cookie 使用 AES-256-GCM 加密保存在本机，不写入任务记录。粘贴后即显示完整 JWE 格式密文，不把原文写入输入框 DOM；待保存内容由浏览器临时不可导出的密钥加密用于展示。保存时使用本地凭据库密钥加密有效 Cookie，并清除前端暂存原文；保存后及重启后显示已保存的完整密文。状态接口只返回配置状态及密文，不返回 Cookie 原文或解密密钥。密文比原文长，在框内换行滚动，不撑高弹窗。旧凭据首次展示时会使用新 IV 迁移，可通过清除按钮主动删除已保存凭据。B站验证明确返回未登录时会删除该凭据并清空输入框；其他平台的一次解析失败可能由限流、内容受限等原因引起，**不会自动判定 Cookie 过期并清除**。B站账号管理列表不在设置弹窗中展示。

设置弹窗左侧的下载目录、yt-dlp 路径和默认输出在编辑后失焦时分别自动保存；右侧各平台的「保存 / 清空」只管理该平台 Cookie，不代替左侧参数保存。

## 手动构建桌面版

请在目标系统本机打开仓库根目录，运行对应命令。三种系统使用同一组 pnpm 命令：

| 目标系统 | 命令 |
| --- | --- |
| macOS | `pnpm install`，然后 `pnpm build:desktop` |
| Linux | `pnpm install`，然后 `pnpm build:desktop` |
| Windows（PowerShell） | `pnpm install`，然后 `pnpm build:desktop` |

当前 Tauri 配置会请求构建主机支持的全部安装包格式。常见产物如下，实际格式取决于系统及已安装的打包工具：

| 构建系统 | 常见产物 |
| --- | --- |
| macOS | `.app`、`.dmg` |
| Windows | `.msi`、`.exe`（NSIS） |
| Linux | `.deb`、`.rpm`、`.AppImage` |

产物通常位于 `apps/desktop/src-tauri/target/release/bundle/`。在一台系统上执行命令不会自动生成另外两种系统的原生安装包；要可靠发布，请分别在对应系统或相应 CI runner 上构建。

最新推送的提交信息包含 `build-ci-cd` 时会自动构建；也可以使用仓库的 **Actions → Desktop builds → Run workflow** 手动一次构建 macOS（Apple 芯片和 Intel）、Windows x64、Linux x64 安装包。CI 会自动准备随包 Node、FFmpeg 和 yt-dlp，详细触发方式和产物下载说明见 [GitHub Actions 桌面构建](./docs/desktop-ci.md)。

如果只想生成指定格式，可以直接调用 Tauri CLI。例如在 macOS 只构建 `.app` 和 `.dmg`：

```bash
pnpm --filter @mediagrab/desktop exec tauri build --bundles app,dmg
```

### 构建前准备

- **所有系统**：Node.js `>=22.5`、pnpm、通过 rustup 安装的稳定版 Rust，以及对应系统的原生编译工具。
- **macOS**：安装 Xcode Command Line Tools：`xcode-select --install`。
- **Windows**：安装 Microsoft C++ Build Tools，并勾选“使用 C++ 的桌面开发”；使用 MSVC Rust 工具链，并确保 WebView2 Runtime 可用。构建 MSI 报 `light.exe` 错误时，检查 Windows 可选功能中的 VBScript。
- **Linux（Debian/Ubuntu）**：安装 GTK/WebKitGTK 开发库及 C/C++ 编译工具链。其他发行版的依赖包名称不同，请查看 [Tauri 官方前置要求](https://v2.tauri.app/zh-cn/start/prerequisites/)。

### 当前发行限制

发行构建会准备随包提供的 Node.js/Fastify 核心，并对 FFmpeg/yt-dlp 的输入和版本进行校验。macOS arm64/x64、Windows x64、Linux x64 均已通过 CI 构建和安装后烟测，v0.1.0 预发布已公开；签名、Apple 公证和更完整的实机验收仍待完成。Rust 负责 Tauri 桌面外壳和原生系统集成，不替换现有 Node 业务核心。

## 开发

```bash
pnpm install
pnpm run dev
```

`pnpm run dev`（别名：`pnpm dev:desktop`）会启动 Tauri 窗口、Vite 界面和本地 Node 服务。单独运行检查时可用：`pnpm typecheck`、`pnpm test`、`pnpm build`。

## 视频超分（macOS Apple Silicon，本地首版）

左侧 **媒体工具 → 视频超分** 提供独立任务页面：原生选择 MP4 和输出目录 → 自动检查素材 → 发起超分 → 校验成片 → 打开结果。单作业按需加载 `realesr-animevideov3-x2`，支持排队、帧进度、取消、中断识别和删除记录，不改变下载任务语义，也不自动处理下载内容。

应用右上角的芯片图标在新建任务、下载队列、历史记录和视频超分页均常驻；点击查看超分引擎状态与模型，通过状态右侧的刷新图标重新检查。切换页面共用同一状态；本地服务断开时不再显示旧的就绪状态，重连后自动重新检查。只有发起任务才执行超分，不因显示图标自动推理。

选择地址后支持复制完整路径；提交成功后左侧表单清空，右侧保留任务。任务卡片展示源视频首帧、输出/源文件名、分辨率和媒体参数，支持状态筛选；删除仅移除任务记录，不删除源片或成片，处理中任务须先取消。

- 支持 SDR、恒定 1–60 fps、8-bit H.264 / 4:2:0 MP4；输入 64×64 至 1920×1080、偶数尺寸，最长 10 分钟 / 36000 帧。支持无音轨或单/双声道单 AAC 轨，复制音频并核对压缩数据哈希。
- 不补帧，不上传，不覆盖源视频或已有输出；HDR、VFR、旋转、隔行、非方形像素、字幕、章节、多轨和未知时长提前拒绝。SDR 经 RGB 推理后统一编码为 BT.709，不承诺保留原自定义 ICC/描述性元数据。
- 工具与模型不自动下载，也不提交到 Git。当前源码已通过真实模型处理验证，但**发行依赖尚未完整准备，不能据此认为现有安装包已支持超分**。缺工具、模型或平台支持时右上角状态入口会明确报告不可用。
- 开发依赖须显式准备：`UPSCALER_SOURCE_DIR` 指向已审核的引擎与 `models/`，`UPSCALER_FFMPEG` / `UPSCALER_FFPROBE` 指向绝对路径，再运行 `pnpm prepare:upscale-tools --development`。将输出目录设置为 `MEDIAGRAB_UPSCALE_DIR`；正常桌面开发入口会共享临时身份令牌，纯浏览器模式不开放本地处理 API。该命令不启动应用。

详见 [实施与验证记录](docs/视频超分验证记录.md)，含资源实测、依赖来源、离线发行检查和待人工验收项；可重复回归命令与安装包构建前门禁见[测试与构建前检查指南](docs/视频超分测试指南.md)。真实模型回归在先执行 `pnpm build` 后，可显式运行 `pnpm test:upscale:real`；该测试使用隔离数据库与本地子进程，不启动桌面应用。

可按 [开发版手工验收指南](docs/视频超分测试指南.md) 使用 `pnpm verify:upscale-dev` 做只读预检，再由测试者手动运行 `pnpm dev:desktop:upscale`。入口拒绝占用端口且使用独立测试数据库。已有隔离 macOS 桌面短片处理与用户确认的取消/打开成片验收记录；10 分钟真实负载、完整导航/下载交互及正式超分安装包离线验收仍待完成。

## 文档

- [产品需求](./docs/PRD.md)
- [技术设计](./docs/TECH-DESIGN.md)
- [项目技术选型（通俗版）](./docs/technology-selection.md)
- [项目路线图](./docs/ROADMAP.md)
- [风险与合规边界](./docs/RISK-CONTROL.md)
- [项目结构与开发规范](./docs/project-structure-and-conventions.md)
- [视频超分使用、测试与构建前检查](./docs/视频超分测试指南.md)
- [视频超分实施与验证记录](./docs/视频超分验证记录.md)

## 合规使用

请仅使用 MediaGrab 处理你有权访问、下载和保存的内容，并遵守适用法律及平台服务条款。本项目不以破解 DRM、绕过付费或区域限制、去水印或共享账号凭据为目标。

## 许可证

MediaGrab 采用 [MIT 许可证](./LICENSE)。

第三方依赖和随包工具（包括 FFmpeg、LAME 和 yt-dlp）仍遵循各自的许可证，详见对应组件附带的许可证说明。
