# 本地超分工作区与安全发布 Implementation Plan

> 2026-12-09 完成。以下是当时的任务拆分和验证路线。

**Goal:** 将桌面超分推理中间数据放入机器本地 `~/.mediagrab/` 工作区，同时保持跨卷环境下的无覆盖原子发布、失败重做和中断恢复。

**Architecture:** 推理快照与帧缓存写入按数据库隔离的本地工作区；输出成片先复制到输出卷上的任务专属发布暂存目录，校验尺寸/哈希后才在同卷硬链接到最终路径。任务快照持久化两个受所有权标记保护的临时目录，启动恢复、终态清理及旧版目录兼容都按目录归属执行。桌面安装版检查缓存卷和输出卷各自的空间；重做复用原任务记录并从头验证及处理。

**Tech Stack:** TypeScript、Node.js `fs/promises`、Fastify、Vitest、SQLite、现有 shared `UpscaleTask` API 与 Tauri 桌面核心环境变量。

**Spec:** `docs/archive/2026-12-09-upscale-local-workspace-design.md`

## Global Constraints

- 桌面缓存目录在本机 `os.homedir()` 下，根目录为 `.mediagrab/tasks/<database-key>/upscale/`；测试可通过 `MEDIAGRAB_TASK_DATA_DIR` 或构造选项隔离。
- 发布候选与最终输出必须位于同一卷，继续使用硬链接无覆盖提交；禁止以覆盖式 rename/copy 作为降级方案。
- 对缓存工作目录和输出卷分别做空间检查；只清理通过 UUID、规范路径和 `owner.json` 确认属于任务的临时目录。
- 成功、失败、取消和中断恢复后清理中间数据；不实现断点续算。
- 保持旧版本只含 `work` 的 SQLite 快照可解析，并允许安全清理输出目录旁的旧工作目录。

---

### Task 1: 分离推理卷与发布卷的空间预算

**Files:**
- Modify: `apps/server/src/upscale/pipeline.ts`
- Test: `apps/server/src/upscale/video-limits.test.ts` 或 `apps/server/src/upscale/pipeline.test.ts`（依现有测试布局选择已有最贴近文件）
- Modify/Test: `apps/server/src/upscale/service.ts`, `apps/server/src/upscale/service.test.ts`

**Interfaces:**
- Produces: `requiredPublishSpace(media: UpscaleMedia, sourceBytes: number): number` 和 `checkPublishSpace(directory, media, sourceBytes): Promise<void>`。
- 保持既有 `requiredSpace` / `checkSpace` 的推理缓存预算语义不变。

- [x] **Step 1: 写发布卷空间预算边界测试**：断言预算随时长/源大小上升，并且恰好达到需求可接受、少 1 字节时拒绝；让 `statfs` 通过真实临时目录或窄化依赖注入可测。
- [x] **Step 2: 运行该测试确认失败**：`pnpm --filter @mediagrab/server exec vitest run src/upscale/pipeline.test.ts -t 'publish space'`。
- [x] **Step 3: 实现最小独立预算函数**：候选文件估算采用现有源尺寸/时长上界，不把帧缓存预算重复计入输出卷；空间不足继续返回带 `ENOSPC` 的错误。
- [x] **Step 4: 在授权/重做准入检查缓存卷和输出卷**：缓存工作区检查沿用 `checkSpace`；输出目录使用 `checkPublishSpace`。
- [x] **Step 5: 运行空间预算与路径/重做测试**：`pnpm --filter @mediagrab/server exec vitest run src/upscale/pipeline.test.ts src/paths.test.ts src/upscale/service.test.ts -t 'publish space|task artifact|redo terminal'`。

### Task 2: 添加可校验、可归属的同卷发布暂存

**Files:**
- Create: `apps/server/src/upscale/publish.ts`
- Create: `apps/server/src/upscale/publish.test.ts`
- Modify: `apps/server/src/upscale/record.ts`
- Test: `apps/server/src/upscale/service.test.ts`

**Interfaces:**
- `createPublishWork(outputDirectory: string, taskId: string): Promise<string>` 创建专属隐藏目录和 `owner.json`。
- `copyCandidateForPublish(source: string, workDir: string, taskId: string, expected: { bytes: number; sha256: string }, extension: '.mp4' | '.png'): Promise<string>` 以排他方式复制、同步并验证候选文件。
- `ownsPublishWork(outputDirectory: string, taskId: string, workDir: string): Promise<boolean>` 仅当父目录、随机目录前缀、目录类型/规范路径与归属文件全部匹配时返回 true。
- `removePublishWork(outputDirectory: string, taskId: string, workDir: string): Promise<boolean>` 只删除经 `ownsPublishWork` 确认的目录。
- SQLite 记录增加可选 `publishWork`；兼容旧记录；`pendingOutput.path` 仅可位于合法的 `work` 或 `publishWork` 中。

- [x] **Step 1: 写发布目录与副本行为测试**：验证候选复制后 SHA-256/大小正确、同目录创建、已有路径不覆盖、摘要不符拒绝、错误 owner/符号链接不清理。
- [x] **Step 2: 运行测试确认失败**：`pnpm --filter @mediagrab/server exec vitest run src/upscale/publish.test.ts`。
- [x] **Step 3: 实现发布目录与副本 API**：使用任务 UUID 作为归属、目录 `0700`、候选文件 `0600`、排他创建；打开复制结果时拒绝符号链接，`sync()` 后核对大小和 SHA-256。
- [x] **Step 4: 扩展任务记录 schema**：新增可选 `publishWork` 并校验任务目录命名与 `pendingOutput` 路径归属，不拒绝旧版快照。
- [x] **Step 5: 运行发布和记录恢复测试**：`pnpm --filter @mediagrab/server exec vitest run src/upscale/publish.test.ts src/upscale/service.test.ts -t 'recovery|published candidate|temporary|workspace'`。

### Task 3: 接入本机缓存工作区、发布线性化与重做/恢复清理

**Files:**
- Modify: `apps/server/src/paths.ts`
- Test: `apps/server/src/paths.test.ts`
- Modify: `apps/server/src/upscale/service.ts`
- Test: `apps/server/src/upscale/service.test.ts`
- Modify: `apps/server/src/upscale/record.ts`

**Interfaces:**
- 推理工作根为 `resolveTaskDataDir(db.file)/upscale/work/`；无持久化 DB 的测试和非桌面模式保留兼容行为。
- `Record.work` 表示推理目录，`Record.publishWork` 表示输出卷暂存目录。
- 恢复只接受候选文件位于当前任务拥有的发布目录，或旧版本任务拥有的 `work` 内；最终输出必须与候选同 inode 且摘要、媒体验证全部匹配。

- [x] **Step 1: 写服务端工作区、复制发布和回收测试**：活跃源快照位于注入工作区；发布暂存位于输出目录；输出字节等于候选；取消/失败后两目录均清理；现存输出、复制错误或所有权不符时不覆盖。
- [x] **Step 2: 写新版崩溃恢复与旧版兼容测试**：发布硬链接完成但状态未落库时，重启仅从匹配 `publishWork` 恢复成功；仅有旧 `work` 的快照仍能按旧规则恢复/清理。
- [x] **Step 3: 运行服务测试确认新增断言失败**：`pnpm --filter @mediagrab/server exec vitest run src/upscale/service.test.ts -t 'workspace|publish|recovery'`。
- [x] **Step 4: 接入推理工作区**：在 `~/.mediagrab/tasks/<database-key>/upscale/work/` 创建带任务 UUID 前缀的工作目录；写 `owner.json` 后持久化 `work`；开发/内存 DB 模式维持安全隔离。
- [x] **Step 5: 改为复制候选后同卷硬链接提交**：处理结束前再检查两个卷空间；先创建/持久化 `publishWork`，将候选复制并验证；持久化 `pendingOutput` 指向发布候选，再硬链接到用户输出；只有硬链接成功才标记成功。
- [x] **Step 6: 扩展崩溃恢复和终态清理**：分别验证并清理两个目录；只有发布候选与输出为同 inode 才恢复成功；保留旧版输出旁工作目录识别规则；任何路径/owner 异常不递归删除。
- [x] **Step 7: 验证重做仍沿用同一任务从零开始**：源变化、输出已存在、队列满、服务关闭或空间不足均保持旧失败记录不变；成功重做清除旧错误/结果/封面并重新校验。
- [x] **Step 8: 运行服务/路由/路径测试**：`pnpm --filter @mediagrab/server exec vitest run src/upscale/service.test.ts src/routes/upscale.test.ts src/paths.test.ts src/upscale/publish.test.ts`。

### Task 4: 更新使用说明并做最终静态验证

**Files:**
- Modify: `docs/视频超分测试指南.md`
- Modify: `docs/archive/视频超分验证记录.md`（只补充新实现验证证据，不改写既有历史）
- Test: `apps/web/scripts/desktop-ui.test.mjs`（仅当既有重做入口断言缺失时）

- [x] **Step 1: 更新日常使用说明**：注明重做重新验证并从头处理、缓存目录用途/终态清理、用户输出卷需要的空间及不支持断点续算。
- [x] **Step 2: 跑针对性 UI 回归**：`node --test apps/web/scripts/desktop-ui.test.mjs`。
- [x] **Step 3: 跑超分相关完整测试与类型检查**：`pnpm test` 和 `pnpm typecheck`；桌面 UI 定向检查使用 `node --test apps/web/scripts/desktop-ui.test.mjs`。
- [x] **Step 4: 核对最终 diff 与验证记录**：`git diff --check`；只报告本轮实际执行的命令和观察到的测试结果，不声称完成未运行的真实媒体或桌面安装包验收。
