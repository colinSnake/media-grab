# 工作台设计

让来源、可用资源、任务状态和下一步操作容易辨认。紫蓝渐变突出主要操作，平台色用于身份识别。状态须有文字或图形线索。深浅主题共享[语义颜色](../apps/web/src/styles.css)，正文不用整体透明度区分层级。

## 人工复核

- 圆角按面板、控件、图标递减。悬停、选中和聚焦不能引起位移或裁切焦点环。
- 检查长标题、双文件、权限错误和 2× 显示。键盘用户应能区分打开详情和取消任务，聚焦时能看清操作目标。
- 检查减少动态效果、禁用态、遮罩及渐变上的可读性。自动抽查覆盖历史页的代表性文字和可见按钮，其他页面仍需复核。

在有任务的历史页使用 Playwright CLI 的 `run-code --filename apps/web/scripts/check-accessibility.js`。

## 参考

- Apple Human Interface Guidelines, [Color](https://developer.apple.com/design/human-interface-guidelines/color)：克制并一致地使用颜色，为浅色、深色和辅助功能情境检查自定义颜色，避免只靠颜色表达信息。
- Apple Human Interface Guidelines, [Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons)：通过样式、内容和角色表达按钮用途，限制突出按钮数量，并保持同组按钮的尺寸与形状一致。
- Apple Human Interface Guidelines, [Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)：关注文本和背景对比度，确保信息不只通过颜色传达。
