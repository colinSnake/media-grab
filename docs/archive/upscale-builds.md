# 2026 年 11 月开发包与资源测量

## 1. 当前完成边界

| 部分 | 状态与证据 |
| --- | --- |
| 集成位置 | 现有 MediaGrab 左侧「媒体工具 → 媒体超分」，独立页面/队列，不另建 App |
| 本地引擎 | 已有真实 NCNN/Vulkan 动漫 2× 推理，单任务按需运行，支持进度、取消、清理和中断识别 |
| 输出安全 | 源片保护、无覆盖提交、尺寸/帧数/时间线/完整解码/AAC 压缩数据校验已有自动化与真实样本证据；最新跨卷暂存流程通过服务端单元测试，真实跨设备卷验收未做 |
| 本地中间数据 | 桌面任务使用 `~/.mediagrab/tasks/<数据库隔离键>/upscale/work/`，终态和启动恢复后按任务所有权清理；测试/冒烟运行保持数据隔离 |
| 失败任务重做 | 失败、取消及中断任务可沿用原记录重新检查并从头处理；同 ID 重做与清理由服务端生命周期测试覆盖 |
| 开发测试入口 | 已实现依赖/端口预检、隔离数据库与设置、临时身份令牌；预检不会启动桌面应用 |
| 离线资源定位 | 已将超分核心模块、内置 Node、工具与模型复制到独立 App 资源布局，限制 PATH，完成真实带音频短片回归；不是完整 App/签名包验证 |
| 桌面短片验收 | 隔离 macOS 桌面素材处理成功；用户确认提交后左侧表单清空且右侧队列保留，并确认更新后的取消提示与打开成片流程正常。导航/下载交互和肉眼画质未验收 |
| 真实长样片 | 14.08 秒 / 338 帧 / 1080p→4K 全长真实推理已通过，耗时约 7 分 47 秒；不代表 10 分钟上限已通过 |
| 边界自动化 | 恰好 600 秒/36,000 帧可准入、超 1 帧拒绝；磁盘预算临界值与少 1 字节拒绝均有单元测试。另有 600 秒低分辨率合成片回归，未实际填满磁盘或完成高分辨率长片验收 |
| 待验收 | 接近 10 分钟的真实负载/空间压力、正式依赖审查与签名安装包离线验收、下载/导航交互 |

详细证据见同目录《视频超分验证记录.md》。脚本测试中的模拟工具仅用于故障/竞态测试，不代表画质验收。

2026-11-06 本机 macOS arm64 图片修补测试包已构建：`apps/desktop/src-tauri/target/release/bundle/dmg/MediaGrab_0.1.1_aarch64_upscale-test.dmg`。稳定性更新包 SHA-256 为 `d427b57064c772f6be641ece2a13798ba8ed58b96ed88b04b632cf3b54a00d6f`，DMG 校验通过。此包仅供本机功能测试，不是发行构建；模型权利链仍未审查批准。模型约 198.4 MiB，`.app` 约 501.6 MiB，DMG 约 301 MiB。修补遮罩限制最多 1,600 万候选像素操作，ONNX CPU 推理使用 2 个计算线程；超复杂笔画会返回提示，而不是无限计算。尚未对 8MP 输入在低内存机器上的完整修补+超分流程做压力验收。

最终测试包复验可将 `MEDIAGRAB_IMAGE_RUNTIME`、`MEDIAGRAB_UPSCALE_DIR`、`MEDIAGRAB_INPAINT_MODEL` 指向 `.app/Contents/Resources/resources/` 中的实际资源，并用包内 `resources/core/node` 运行 `scripts/test-upscale-image.mjs`。本机 2026-11-09 最终包已完成五轮推理中取消/清理/重启及 2/4/8MP 合成 RGBA 用例，见 `artifacts/upscale-image-regression/report-2026-11-09T05-40-30-007Z.json`。五轮不是小时级或低内存耐久测试。

此模式依次运行既有 26 帧静音/AAC 回归和 600 秒片。2026-11-09 源码和最终包均成功处理全部 600 帧；报告分别为 `artifacts/upscale-validation/run-JyJnfI/report.json` 和 `run-EUycQy/report.json`。该测试确认时长边界与单任务管线能够完成，不代表 1080p 长片速度、热稳定或真实素材质量。

### 历史测试包（2026-11-09）

- 路径：`apps/desktop/src-tauri/target/release/bundle/dmg/MediaGrab_0.1.1_aarch64_upscale-test.dmg`。
- 本轮复核构建 DMG 为 305,299,548 bytes（约 291.15 MiB）；包内 `.app` Tauri 报告 465.41 MiB。
- SHA-256：`9748cb8e2ee6ef12b1133239c9a2b8ddcfb20c1bd6e8babbd0a1a7b7d3766bae`。
- 最终化后 `hdiutil verify` 通过。使用该 `.app` 内 Node、server runtime、超分依赖和 LaMa 模型复跑真实测试通过；报告 `artifacts/upscale-image-regression/report-2026-11-09T04-00-18-392Z.json` 明确记录测试子进程在成功状态写入前收到 `SIGKILL`，重启后核对 PNG 尺寸/摘要并恢复 `succeeded`。该报告只覆盖小图恢复。同日后续包内五轮取消/重启、2/4/8MP 补测另见[路线图](./milestones.md)末尾的追加测试。
- 未自动替换 `/Applications/MediaGrab.app`，也未进行 GUI 交互验收。先完全退出旧版（含托盘进程），再手动安装新包。重点手测预览取消、选区锁定、繁忙提示、过期授权重新预览，以及普通图片/视频超分回归。模型仍约 198.4 MiB，继续只用于本机测试。
