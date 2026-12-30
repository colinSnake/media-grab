# Desktop media tools

## Decision

The desktop release bundles one pinned `ffmpeg` binary and one pinned `yt-dlp`
binary for each supported target. The app does not download executables at
runtime and does not ask users to install Python, FFmpeg, or yt-dlp separately.

The binaries are Tauri resources rather than Tauri sidecars. The Node/Fastify
core owns media-tool process execution, and Tauri starts that core from the
parallel `resources/core` bundle while passing `MEDIA_TOOLS_DIR`.

## Size budget

The main size lever is the FFmpeg build: the download workflow uses remuxing and
audio conversion, so the release should use an LGPL-compatible, stripped build
with no unnecessary encoders, filters, documentation, or shared-library tree.

Only override the [runtime size limits](../scripts/verify-desktop-runtime.mjs) for a documented target-specific reason. Tauri may lose pnpm symlinks when collecting resources. Test the deployed runtime outside the workspace.

## Staging

Stage binaries for the current host with:

```bash
MEDIA_TOOLS_SOURCE_DIR=/path/to/ffmpeg-and-ytdlp pnpm stage:desktop-tools
```

The source directory may contain the two canonical names directly or a nested
`<platform>-<arch>` directory. The staging script normalizes Windows `.exe`
names and sets executable bits on Unix systems.

## Distribution

Use the pinned sources from `scripts/ci-media-tools.json`. Keep the macOS directory build of yt-dlp together with its verified `_internal` tree. Use a fresh staging directory when changing distributions. Cold launch time can materially exceed warm measurements.

Keep FFmpeg’s build configuration, corresponding source and relinking materials for each distributed binary. Base download tools and optional upscale codecs have separate approval paths.

## Supplying other tool builds

Configure base tools from the repository root. Replace each placeholder with the pinned value.

```bash
YT_DLP_BIN=/path/to/yt-dlp \
YT_DLP_VERSION='pinned-version' \
YT_DLP_SHA256='64-character-sha256' \
YT_DLP_LICENSE_FILE=/path/to/yt-dlp-license.txt \
FFMPEG_BIN=/path/to/ffmpeg \
FFMPEG_VERSION='pinned-version' \
FFMPEG_SHA256='64-character-sha256' \
FFMPEG_LICENSE_FILE=/path/to/ffmpeg-license.txt \
LAME_LICENSE_FILE=/path/to/lame-license.txt \
YT_DLP_THIRD_PARTY_LICENSE_FILE=/path/to/yt-dlp-third-party-licenses.txt \
pnpm prepare:release-tools
```

Do not commit large binaries to the application repository. The release
workflow injects them into `resources/media-tools` before `tauri build`.

For distribution keep notices, source archives and relinking material with the matching build. See [desktop releases](./desktop-ci.md) and [upscale approval](./视频超分测试指南.md#7-安装包构建前门禁).
