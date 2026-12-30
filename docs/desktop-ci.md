# GitHub Actions 桌面构建

## 构建

在 Actions 的 Desktop builds 手动选择分支，或让推送的分支末次提交信息包含 `build-ci-cd`。普通推送跳过桌面作业。推送匹配版本的 `v*` 标签会在构建与启动验证后创建发布草稿。

[工作流](../.github/workflows/desktop-build.yml)负责目标矩阵、缓存和产物。更新工具时修改 `scripts/ci-media-tools.json` 的来源、版本和摘要。更新应用版本时运行 `node scripts/ci-release-tools.mjs check-version`。

每份安装包 artifact 还包含 `SHA256SUMS`、`build-info.json`、工具版本清单及许可证。对应的 `MediaGrab-<系统架构>-tool-sources` artifact 包含 FFmpeg/LAME 源码、构建日志和重新链接所需的构建目录。对外分发安装包时，同时保留并提供对应的工具源码和构建记录。

成功产物保留 30 天；失败诊断保留 7 天。需要长期保存时，请下载留存，或者在后续发行流程中上传到正式 Release。各平台互不取消，一组失败时其余组仍会继续。

## 发布既有成功构建

已有成功构建时，打开 **Actions → Publish existing desktop build → Run workflow**，选择 `main`，填写 `build_run_id` 和 `tag_name`。版本标签必须先存在，且指向该次构建的完整提交 SHA。

回填发布工作流只向用户提供两个 macOS DMG、Windows EXE 和 Linux AppImage。deb、依赖源码和构建记录需另行留存。先核对源提交、版本和校验和，再人工审核草稿和附件。已公开版本不覆盖。

## 构建与验收

[构建工作流](../.github/workflows/desktop-build.yml)在干净检出中构建基础包，不运行本地测试包脚本，不包含开发超分资源或 LaMa 测试模型。将可选模型引入分发前，必须完成第三方审查、工具签名和包内离线验证。

安装烟测覆盖 macOS DMG、Windows NSIS、Linux deb 与 AppImage 的随包核心启动。AppImage 使用 extract-and-run，未覆盖 FUSE。模拟下载和自动回收进程不能证明真实站点、原生操作、正常退出或卸载。

## 当前范围

目前生成未经发行证书签名、未经 Apple 公证的测试安装包。macOS 或 Windows 可能显示系统安全提示；正式公开发行需要另外接入证书签名和公证。

当前包含 Windows/Linux x64 和 macOS 两种架构，不包含 Windows/Linux ARM64。Linux 产物以 Ubuntu 22.04 的构建环境为基线，仍需在计划支持的发行版上验证安装和运行。各系统的真实下载与安装验收需要在对应系统完成。
