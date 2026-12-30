# 开发依赖来源与机器清点（2026-11）

以下哈希只对应当时的构建，不能作为再分发批准。

- 2026-11-06 起，本地 `pnpm build:desktop` 在 `MEDIAGRAB_ALLOW_DEVELOPMENT_UPSCALE=1` 显式标记下，会将固定哈希模型暂存到被 Git 忽略的 `resources/inpainting/lama.onnx` 并放入测试安装包，便于用户离线体验；这不代表模型已获批准再分发。正式 `build:desktop:release` 在发现该暂存模型时会失败，发行仍须先完成权利与第三方声明审查。
- 安装核心只保留当前目标平台/架构的 ONNX Runtime 原生文件；本机隔离核心观测 212.2 MiB，随包模型另约 198.4 MiB。512×512 合成图通过随包精简 FFmpeg 完成真实推理；处理耗时与 RSS 需继续按真实图片和完整任务记录。

- 当前本地支持视频和单张 PNG/JPG/JPEG 图片；图片输出为 PNG。两种素材都复用 `realesr-animevideov3-x2`，它是动漫视频模型，图片支持代表处理链路可用，不代表对真实照片有通用摄影级增强效果。官方 Real-ESRGAN README 将 v0.2.5.0 macOS 可执行归档列为 portable executable，并说明包含所需二进制和模型；Anime Video Model 文档列出 `realesr-animevideov3` 模型及 x2 用法。当前 `.bin`/`.param` 来自该 macOS 归档的本机参考工程，但**本次没有保存原始 ZIP、原始归档 SHA-256 或下载证明**。官方源码许可证文本没有明确说明该预训练权重本身的再分发条款；在取得权利人许可或其它充分依据前，不能从 BSD-3-Clause 源码许可证推断权重可随包分发。来源页面：`https://github.com/xinntao/Real-ESRGAN#portable-executable-files-ncnn`、`https://github.com/xinntao/Real-ESRGAN/blob/master/docs/anime_video_model.md`。
- 本轮核对的是本机引擎/权重 SHA-256，而不是对原始上游归档或完整构建链的验证。完整文件哈希记录见验证记录和开发 manifest。
- 源码许可证不能单独证明某份预训练权重、私有视频、编译后的 ncnn/MoltenVK/FFmpeg 组合已获再分发审查。本轮未把工具、权重和私人视频提交到 Git；发行审查仍待完成。
- Homebrew 版仅用于早期开发验证，不作为发行运行时。本机独立 FFmpeg/FFprobe 来源归档及 SHA-256 为：FFmpeg 8.1 `b072aed6871998cce9b36e7774033105ca29e33632be5b6347f3206898e0756a`、x264 commit `b35605ace3ddf7c1a5d67a2eb553f034aef41d55` / 归档 `6eeb82934e69fd51e043bd8c5b0d152839638d1ce7aa4eea65a3fedcf83ff224`、pkgconf 2.5.1 `cd05c9589b9f86ecf044c10a2269822bc9eb001eced2582cfffd658b0a50c243`。源码及构建目录位于被忽略的 `.release-tools/upscale-source/` 和 `.release-tools/upscale-ffmpeg-ZBa6xs/`。2026-11-06 为图片处理重新构建了开发 FFmpeg/FFprobe，并启用 `image2`/`mjpeg`。实际 FFmpeg 配置启用 `--enable-gpl --enable-libx264`，生成配置声明 `GPL version 2 or later`；功能测试通过不代表 GPL/x264 的源码提供、通知和分发义务已经履行。动态依赖仅列出 macOS 系统库也不能证明静态链接依赖的许可齐全。发行前需针对随包二进制、精确配置和对应源码包完成审查。
- 未自动下载、更新模型或尝试解除 Gatekeeper；参考 README 中涉及的降低系统安全设置操作未采用。

## 本机开发资源清点

2026-11-06 本机开发 FFmpeg/FFprobe 已为图片输入重建并替换到当前开发资源目录；其哈希记录在被忽略的 `resources/media-tools/darwin-arm64/upscale/manifest.json`。该资源仍是开发资源，不代表生产资源已准备。2026-11-04 对 `.release-tools/upscale-offline-test/` 做过只读检查：

| 文件 | 字节数 | 架构 | SHA-256 |
| --- | ---: | --- | --- |
| `realesrgan-ncnn-vulkan` | 26,787,080 | universal：x86_64 + arm64 | `c1c35d92079085de96b9d547fd7e4464bc8a2e9ccf28d7b8c712d72ade91b7cc` |
| `ffmpeg` | 5,641,960 | arm64 | `0f656f44d26925910a9a2508cbb9c596d16a351f4d3a82bf99352ed1ff713834` |
| `ffprobe` | 5,432,152 | arm64 | `02ed658be89097b2cbc978c2de087af97fa67c5343438c7d6e2bc335dc2a9d12` |
| x2 `.bin` 权重 | 1,247,368 | 数据文件 | `548a36f9c3f4ab8da56cd3b13badf23968bee207b396dad14d04b830e5f2ab2d` |
| x2 `.param` | 3,173 | 数据文件 | `b88ff4f00ebf019a7fdac17fdd45a7fd3665d37509efc5baf2e4da2e24420a04` |

以上文件合计 39,111,733 字节（37.30 MiB，未计安装包容器/其它应用资源）。引擎 fat binary 的 `lipo -detailed_info` 显示 x86_64 slice 为 14,169,424 字节、arm64 slice 为 12,598,536 字节；因当前超分能力只开放 darwin-arm64，未来发行准备可评估生成仅 arm64 的签名副本，理论上可从未压缩引擎资源中去掉约 13.51 MiB。**当前准备脚本没有做该转换**；若采纳，需保留原始审查输入哈希、记录转换步骤、对转换后文件重新哈希/签名并运行实际推理回归，不能手工改写已审查来源文件。

`otool -L` 检查到引擎动态链接 Apple 系统框架（含 Metal/AppKit 等），没有列出 MoltenVK 独立动态库；但二进制 `strings` 可见 MoltenVK/Vulkan 符号与源码路径。动态库列表不能枚举静态链接组件，因此仍须从准确构建来源产出完整 SBOM/许可证清单，不能据此把依赖审查标为完成。
