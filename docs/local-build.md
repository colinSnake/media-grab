# 本地构建与清理

大型构建先运行 `pnpm check:storage`，逐项核对超过 30 天且确实不再使用的缓存。时间仅供排查，保留近期和仍需的内容。安装包命令会在写入前检查旧产物。遇到旧包先说明影响并确认保留需求，再移出 `apps/desktop/src-tauri/target/release/bundle/`，可丢弃的优先移入废纸篓。不要跟随符号链接或清空整个 target。运行输入、用户目录和发布证据不作缓存处理。

- 日常开发使用 `pnpm dev:desktop`。它可能关闭识别为本项目的旧开发进程。隔离验收使用 `pnpm verify:upscale-dev` 后手动启动 `pnpm dev:desktop:upscale`，不清理占用端口。
- 本机测试包仅用于 macOS Apple Silicon。先备齐固定版本媒体工具、超分依赖和本地 LaMa 测试模型，再运行 `MEDIAGRAB_ALLOW_DEVELOPMENT_UPSCALE=1 pnpm build:desktop`。
- `pnpm build:desktop:release` 使用独立发行环境。测试资源禁止混入。Apple Silicon 需要经审查、签名的超分资源。工具验签、整包签名、公证、实际离线验收分别记录。
- 四目标基础包走独立的 [CI 工作流](./desktop-ci.md)。不要用直接调用 Tauri 代替本地构建检查。
