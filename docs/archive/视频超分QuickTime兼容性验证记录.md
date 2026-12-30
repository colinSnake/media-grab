# 视频超分帧率显示与 QuickTime 兼容性修复（2026-11-30）

## 问题与证据

- 原片：`样片A.mp4`，HEVC、3840×2160、60/1 fps、1202 帧、20.033333 秒。
- 用户成片：`样片A-anime-2x.mp4`，H.264 High、7680×4320、60/1 fps、1202 帧、20.033333 秒。
- 1202 是**总帧数**，不是每秒帧数。`1202 ÷ 60 = 20.033333…`；前端没有交换 `fps` 与 `frames` 字段，但「1202 帧」和进度计数的标注不够明确。
- 两段视频的 1202 个视频包时间戳均连续，每帧间隔约 1/60 秒；成片完整解码无报错。缩略帧运动变化相关性约 0.999685，不支持把此症状归因为新增丢帧。
- 原生 VideoToolbox 强制硬解会话：4K HEVC 原片成功；旧 8K H.264 成片失败，状态 `-12911`；8K HEVC 对照样本成功。不能只凭帧数、时间戳和软件解码通过，就认定系统播放器兼容。
- 诊断证据：`artifacts/upscale-validation/playback-20261130/diagnosis-report.json`。

## 修复

- 预检明确显示「帧率 60 fps · 时长 20.03 秒 · 总帧数 1202 帧」；任务卡区分「帧率」和「处理进度」。图片仍按张计数，不展示 fps。
- 保留原帧率和精确 2× 像素尺寸：输出宽高均不超过 3840×2160 时保留 H.264，超过任一边界时使用 `hevc_videotoolbox`，Main / 8-bit 4:2:0 / SDR / `hvc1`。
- 不默默降帧、不插帧、不缩小尺寸，也不在 HEVC 失败时回退到 8K H.264。音轨仍按原逻辑复制并核对压缩数据与时间线。
- 授权及任务执行时，在昂贵的 AI 推理前实际编码一帧到 null 输出，验证目标尺寸的硬件编码能力；加 `-flags:v +global_header` 覆盖正式 MP4 的 VideoToolbox 参数集初始化分支。失败会给出可操作提示，取消信号不被掩盖。
- 新成片校验要求实际编码与所选策略一致；HEVC 必须为 `hvc1`。完整帧数、PTS/DTS、时长、精确 2× 尺寸和音频校验不放宽。
- 已发布 H.264 / HEVC 成片恢复继续兼容。恢复只使用通过 manifest 哈希、版本和架构校验的 FFprobe，不依赖新版编码器、推理引擎或模型；图片的已发布提交恢复也使用这一校验路径。硬链接、所有权、成片哈希及媒体检查仍保留。
- 从仓库固定哈希源码重新离线构建 FFmpeg/FFprobe，启用 VideoToolbox HEVC 编码器。旧随包工具完整保留在 `.release-tools/upscale-before-quicktime-5c388a12`；不修改已安装应用或用户数据库。

## 测试证据

- 先观察 11 个编码策略 / 成片准入 / 依赖能力测试失败，修复后相应 84 项通过。
- 授权预检回归做了 mutation 检查：删除授权处预检会错误放行任务，测试失败；恢复预检后通过。
- 独立复核发现旧 H.264 提交恢复与 `global_header` 缺口；补测试观察 5 项失败，修复后对应 76 项通过。随后另补图片恢复回归，观察其失败再修复。
- 最终 `pnpm test`：shared 99、server 504、web 34、构建/开发脚本 16，**共 653 项通过**。
- 最终 `pnpm typecheck`、`git diff --check` 通过。
- 独立复核确认视频恢复和参数集预检两项已闭环，未报告新增阻塞；其独立目标测试 144 项通过（不包含随后新增的一项图片恢复测试）。

真实推理回归：`artifacts/upscale-validation/hevc-undsbF/report.json`，`passed: true`。

| 用例 | 实际结果 | 耗时 |
| --- | --- | --- |
| HEVC 128×72 / 24 fps / 26 帧 / AAC | H.264 256×144；音频压缩数据一致 | 2.782 秒 |
| 4 帧 4K / 60 fps 样本 | HEVC / hvc1、7680×4320、60/1 fps、4 帧；批次 3+1；完整成片校验通过 | 31.388 秒 |
| 原片真实首批后取消 | 处理 3 帧后取消；无成片或工作目录残留；历史与封面可恢复 | 27.375 秒 |

在最后的 `global_header` 修补后，另用最终服务端代码对完整原片执行实际单帧 8K HEVC 硬件预检，通过。

真实旧工具恢复：`artifacts/upscale-validation/playback-20261130/old-tool-recovery-cb79vX/report.json`。旧 H.264-only 工具的普通处理能力被明确拒绝，但受信 FFprobe 可验证已发布 H.264 成片并恢复为 `succeeded`，原有输出保留、候选目录清理。

## 已有整段成片转换与原生解码

已另存：`样片A-anime-2x-hevc.mp4`。

- 不重新运行 AI，只把已有整段 8K H.264 成片转为硬件 HEVC / hvc1；会发生一次有损再编码，不宣称字节或像素无损。
- 保留 7680×4320、60/1 fps、1202 帧、20.033333 秒、SAR 1:1 和无音轨状态；严格时间线与完整软件解码通过。候选验证后通过硬链接原子发布，不覆盖同名文件。
- 输出 93266703 字节，SHA-256：`79794c9f155db43aaa81e44de5c96f45e4b25caf3c06b2cb6671ca437eb88c9f`。
- 原片 SHA-256 不变：`593c513e4606576989ea5dbb3687c609ad73dcfcae521e637d202bdd36b7ab98`。
- 旧 H.264 成片 SHA-256 不变：`08131f90aa72204bd3766a51bc4ed20d124e57d6c4f0f530be6a949d2a6e9b8d`。
- 转换及验证共 126.352 秒。报告：`artifacts/upscale-validation/playback-20261130/full-output-conversion-report.json`，`passed: true`。
- 原生强制硬解会话：新整段 HEVC 成功，`usingHardware: true`；旧 H.264 仍以 `-12911` 失败。报告：`native-final-output-hardware-report.jsonl`。
- 原生 AVAssetReader + VideoToolbox 异步硬解（最多 8 帧在途）：完整解出 1202 帧，0 错误，PTS 从 0 至 20.016666… 秒；6.470 秒，约 185.77 fps。4 个无媒体样本的空标记缓冲区未送入解码器。报告：`native-full-decode-report.json`，`passed: true`。
- 额外 FFmpeg 同步 VideoToolbox 全解码也无错误，但约 50 fps（0.83×）。这一路逐帧等待，与原生异步硬解吞吐不同；没有把该同步基准当作 QuickTime 实际播放帧率。
- 一次性转换及原生验证代码保存在同一诊断目录中，不进入应用运行时。原生验证代码使用兼容旧系统的 AVAssetReader 接口，当前 SDK 编译有弃用及 Swift 并发兼容警告，非应用源码类型检查结果。

## 验证边界

- **没有重新把原片全部 1202 帧跑完 AI 超分**；本轮完整转换的是用户已有超分成片。真实推理验证为四帧完整链路及原片首批后取消。
- 原生完整硬解通过，不等同于已完成 QuickTime 窗口渲染或所有设备/播放器的流畅性验收，仍需用户播放确认。
- 安装包使用 development-only 本地资源，不代表签名、公证或再发行审查已经完成；未自动安装或覆盖现有应用。

## 最终交付包验收

- 最终构建：`MEDIAGRAB_ALLOW_DEVELOPMENT_UPSCALE=1 pnpm build:desktop`，退出码 0；日志 `/tmp/mediagrab-playback-desktop-build-delivery.log`。构建前已将上一轮安装包移至独立废纸篓目录，保留 Rust/Tauri 编译缓存。
- 安装包：`apps/desktop/src-tauri/target/release/bundle/dmg/MediaGrab_0.1.1_aarch64_upscale-test.dmg`，304214121 字节。
- 在构建 finalizer 移除隐藏卷图标后重新执行 `hdiutil verify`，结果 VALID。
- 安装包 SHA-256：`d5adbb6512495e56f9e8c4cd8097df471d1d5218976165b46d4add2c5ca46a52`。
- 包内资源验证通过，标记为 `developmentOnly: true`。单独资源检查未传图片修补模型环境变量，故该检查的修补能力为 false；随后显式指向包内 LaMa 模型的隔离验收中，视频、图片超分与图片修补能力均为 true。
- 包内 Node/core 实际验收报告：`artifacts/upscale-validation/playback-20261130/bundle-hnANhx/report.json`，`passed: true`。service、tools、probe、pipeline、video-output 五个包内模块与最新仓库编译输出逐字节一致。
- 只使用包内工具完成原片授权及 8K HEVC 硬件预检，解析为 3840×2160、60/1 fps、1202 帧；任务立即取消后无成片或工作目录残留，重启后取消历史保留。数据库隔离于验收目录，不修改用户数据库。
- 包内 FFprobe 确认兼容版为 HEVC/hvc1、7680×4320、60/1 fps、1202 帧，并重新核对原片、旧成片与兼容版三者 SHA-256，均与上述记录一致。
