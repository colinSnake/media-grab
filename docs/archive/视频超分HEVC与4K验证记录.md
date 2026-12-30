# HEVC / 4K 超分修复与验证（2026-11-29）

## 报告素材与根因

- 原片：`样片A.mp4`，5278774 字节。
- HEVC Main，8-bit `yuv420p`、BT.709 SDR、3840×2160、60/1 fps、1202 帧、20.033333 秒，无音轨。
- 原片 SHA-256：`593c513e4606576989ea5dbb3687c609ad73dcfcae521e637d202bdd36b7ab98`。
- 原实现仅允许 H.264 / 1080p；内置精简 FFmpeg 未启用 HEVC 解码器/解析器，单独放宽编码名称不足以修复。
- 放宽格式后真实原片还复现 `DTS 时间线不匹配`：`-show_frames` 是显示顺序，带 B 帧的帧关联 DTS 会重复或缺失；原片 1202 个视频包的 DTS 在解码顺序中全部严格递增，所有显示 PTS 均符合 60 fps 网格。

## 修复范围

- 输入允许 8-bit H.264 / HEVC 4:2:0 SDR、64×64 至 3840×2160 偶数尺寸；不放宽 HDR、10-bit、VFR、旋转、多轨、时长和帧数限制。
- 原分辨率逐帧推理，仍输出 H.264、精确 2× 尺寸（4K 输入对应 7680×4320）、SAR 1:1，不暗中缩小源片。
- 依赖构建启用 HEVC decoder/parser；分别检查 FFmpeg 与独立 FFprobe 的解码能力，防止新旧混装误报就绪，对旧 H.264-only 依赖提示更新。
- 保持原 12 个 1080p 帧的批处理像素预算，4K 批次为 3 帧；空间估算和实际 flush 使用同一策略。
- 持久化记录接受 4K 视频，避免重启时丢弃任务历史；同步更新页面支持提示和 README。
- 输入按解码后的显示帧校验逐帧 PTS；另扫描压缩视频包校验包数及严格递增 DTS，不重复解码。输出保留 PTS=DTS、严格递增、完整帧数检查。
- 不写入源视频、不覆盖已有输出，不改动安装应用、下载历史或用户数据库。

## 实际执行的验证

先补失败测试，观察到 HEVC 准入、8K 成片检查、旧依赖误报就绪、4K 批次空间估算、4K 记录持久化五个失败，再实施修复。真实原片的 B 帧 DTS 问题另补五个失败用例，随后修复输入 DTS 检查。

最终执行：

- `pnpm test`：shared 99、server 484、web 29、构建/开发脚本 16，均通过。
- `pnpm typecheck`：通过。
- `git diff --check`：通过。
- `pnpm build:upscale-ffmpeg`：以仓库固定 SHA-256 源码离线构建 FFmpeg/FFprobe，通过 arm64 与系统动态库依赖检查。
- `pnpm test:upscale:hevc:real`：使用真实 FFmpeg/Real-ESRGAN、隔离数据库和测试目录，通过。

真实回归报告：`artifacts/upscale-validation/hevc-5RgyTu/report.json`，`passed: true`。

| 测试 | 结果 | 实测耗时 |
| --- | --- | --- |
| HEVC 128×72、26 帧、24 fps、AAC | 成功输出 256×144；AAC 压缩数据哈希一致 | 2.417 秒 |
| 取自原片的 4 帧 4K / 60 fps HEVC 样本 | 成功输出 7680×4320；实际批次 3+1；成片全解码/时间线检查通过 | 46.556 秒 |
| 完整原片准入及真实运行后取消 | 识别 1202 帧；实际推理/编码 3 帧后取消；无输出或工作目录遗留 | 37.030 秒（任务创建后） |

每例同时验证源文件 SHA-256 不变、封面 PNG 可读取、任务状态可在服务重启后读取。

## 最终测试安装包验收

- 补齐独立 FFprobe 解码能力检查后，重新执行 `MEDIAGRAB_ALLOW_DEVELOPMENT_UPSCALE=1 pnpm build:desktop`，退出码 0。构建前仅将上一轮 DMG 移入废纸篓，保留 Rust/Tauri 编译缓存和运行资源。
- 新包：`apps/desktop/src-tauri/target/release/bundle/dmg/MediaGrab_0.1.1_aarch64_upscale-test.dmg`，304199980 字节。
- DMG SHA-256：`7bf3bc4f99c3768a2f84d4692114d41acaaabd08bf6952408b067b8bede669ba`。在构建脚本完成镜像最终修改后再次执行 `hdiutil verify`，结果 VALID。
- 对新包执行 `verify-upscale-tools.mjs --app`，资源哈希、工具版本和能力检查通过；报告标明 `developmentOnly: true`。
- 直接使用包内 Node、core、FFmpeg/FFprobe 和模型，在隔离目录中执行原片授权、任务创建、立即取消、服务重启后读取历史。使用桌面入口相同的 `MEDIA_TOOLS_DIR` 与 `MEDIAGRAB_INPAINT_MODEL`，清除 `MEDIAGRAB_UPSCALE_DIR`、`NODE_PATH`、`NODE_OPTIONS`，限制 PATH 为系统目录，不借用开发机工具。
- 包内引擎返回 `available: true`；识别原片 3840×2160、60/1 fps、1202 帧；任务取消成功，无成片或临时工作目录遗留，重启历史保留，源文件哈希不变。随包图片修补模型和原生运行时的能力检查也返回可用。
- 包内验收报告：`artifacts/upscale-validation/bundle-hevc-sa8RIY/report.json`，`passed: true`。本项验证任务创建后立即取消，不代表整片推理完成；真实首批推理与四帧完整成片的证据见前述真实回归报告。
- 没有安装、启动或覆盖 `/Applications/MediaGrab.app`，没有使用用户数据库。独立复核确认 FFmpeg/FFprobe 混装问题已修复，未报告新增阻塞。

## 重现方式

设置绝对路径 `MEDIAGRAB_UPSCALE_DIR`、`UPSCALER_FIXTURE_FFMPEG`，可选 `UPSCALER_REFERENCE_VIDEO` 指向用户原片，运行 `pnpm test:upscale:hevc:real`。本次使用 `.release-tools/upscale-hevc-20261129` 中的固定哈希依赖，夹具生成使用 `/opt/homebrew/bin/ffmpeg`。

夹具生成可使用开发机 FFmpeg，但素材检查、实际推理与成片校验均使用经过 manifest 哈希检查的本地精简依赖；不以系统 FFmpeg 掩盖打包依赖缺失。

## 验证边界

- **没有把 1202 帧原片完整超分结束**；已验证整片准入、真实首批处理，以及四帧 4K→8K 的完整提交链路。
- 4K→8K 的计算量显著增加；本次不承诺全长耗时、所有机器的 8K 播放兼容性或峰值内存指标。
- 测试资源仍为 development-only，不能当作签名、公证、再发行审查已完成的正式发布包。
