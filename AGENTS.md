# 仓库协作

续做查[交接](docs/project-status.md)，跨模块按[任务索引](docs/index.md)定位。历史只作证据。

- 仅处理授权内容，不绕过权限。平台、凭据、文件和发行变更先看[风险边界](docs/RISK-CONTROL.md)。不泄密，不覆盖文件。
- 禁止清理 `data/`、`download/`、`apps/server/download/`、凭据、数据库及 Tauri `resources/{core,media-tools,inpainting}/` 运行输入。
- 大型构建和打包前查[本地构建](docs/local-build.md)。保留编译缓存，旧包先核对再移出。清理限确认无用的目标，可能影响用户产物先说明，优先废纸篓。
- 提交如 `fix(core): 修复启动失败`，中文祈使标题，正文中文，一次一事。如实报告验证结果和未验范围。
