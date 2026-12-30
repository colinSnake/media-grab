# 账号方案评估和原型验收

2026-11-05 初评，2026-12-18 更新 B 站策略。以下第三方能力结论限评估时版本。

## 是否改成账号密码

结论：不建议将四个平台统一改成应用内账号密码输入。当前项目没有平台账密登录适配，既有解析链路消费的是网站会话 Cookie；登录方式改变后仍需要把有效会话交给现有解析器。增加两个输入框不能替代获取、验证、更新会话的流程。

| 平台 | 现有链路与可行性 | 建议 |
| --- | --- | --- |
| B站 | 自有 HTTP 客户端与 Cookie 账号核验。账密登录需要单独实现登录流程及验证挑战处理，不能直接复用当前导入接口。 | 如要简化操作，优先调研扫码登录或浏览器登录后获取会话，继续复用保险箱和验证接口。 |
| 抖音 | 使用 yt-dlp 与公开页解析。评估时检查的上游 Douyin/TikTok 提取器没有平台账密登录实现。 | 优先评估用户明确授权的浏览器会话导入；普通账密自动登录另行验证可维护性。 |
| 小红书 | 使用 yt-dlp；评估时检查的上游提取器没有账密登录实现。 | 同上，先改善会话导入，不将“已保存”表示为“已认证”。 |
| YouTube | 上游提取器明确不支持密码登录；上游文档也明确说明 OAuth 登录目前不能用于 yt-dlp，推荐 Cookie。 | 保留 Cookie 会话链路；Google/YouTube API 授权不能直接替代当前下载解析器的登录会话。 |

建议下一步先评估“选择浏览器 → 用户授权 → 仅导入当前平台 Cookie → 加密保存”。yt-dlp 已提供浏览器 Cookie 导入能力，可以减少手动复制；是否能够读取目标浏览器的会话、是否需要系统密钥访问权限，仍需在支持的系统和浏览器上实际验证。不能默认读取所有网站的 Cookie，也不能保存包含其他网站凭据的原始导出文件。

若改为应用内登录，需单独评估官方授权范围、验证码/二次确认和登录页兼容性。当前保险箱为本地 AES-256-GCM 加密文件，并非已接入系统 Keychain；本次未引入账号密码采集或存储。

## 验收边界

- 使用隔离的 Chrome 临时配置及模拟 API 检查实际弹窗：后台失效清空、网络失败保留、导入失效清空、三个 Cookie 平台的状态刷新、延迟响应不能覆盖新保存信息。未使用真实平台账号或本机用户 Cookie。
- 已构建 macOS Apple Silicon 本地测试安装包，并在挂载的 DMG 内使用自带 Node 执行内存账号/凭据测试，确认 B站失效认证及到期 Cookie 清理通过；未执行真实账号登录/过期验收。该包包含 developmentOnly 超分资源，不是正式签名/公证发行包。

## 评估依据

以下上游内容于评估日期读取；外部平台和提取器行为可能变化。

- [yt-dlp FAQ：传入及导出浏览器 Cookie](https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp)
- [yt-dlp Extractors：YouTube 登录与 Cookie](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#logging-in-with-oauth)
- [YouTube 提取器：密码/OAuth 登录处理](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/youtube/_base.py)
- [Douyin/TikTok 提取器](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/tiktok.py)
- [小红书提取器](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/xiaohongshu.py)
