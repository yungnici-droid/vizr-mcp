# Security and privacy

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/yungnici-droid/vizr-mcp/security/advisories/new) if enabled. If the form is unavailable, open an issue asking for a private contact channel. Keep vulnerability details, screenshots, recordings, logs and account information out of public issues. Include the Vizr, Node.js, FFmpeg and OS versions and a minimal example using synthetic content in the private report.

## What leaves the machine

Vizr runs over local stdio. It saves recordings and screenshots locally and does not upload them to a Vizr service. The MCP client receives tool results, which can include window titles, local paths, screenshots, frames, annotations and reports. The client may forward them to a remote model or retain them in logs. Review the client's data policy before capturing sensitive content. Use a local output folder outside cloud sync if needed.

## Limiting access

- Keep operating system permissions and client approvals enabled. Prefer a single window over a display. A selected region can capture other apps when switching contexts.
- Use the server environment variable `VIZR_ALLOWED_APPS` to limit automatic desktop capture to macOS bundle IDs separated by commas. Use `VIZR_AGENT_CAPTURE=off` to disable automatic desktop capture. Reconnect after changes.
- These controls apply to automatic capture. Manual tools, analysis of existing files and access by other applications are separate. Use the host's tool allowlist to restrict further.
- Tool annotations describe effects. A read-only query can still reveal sensitive content. The configuration and cleanup tools can change existing files. Report generation may remove old artifacts when automatic cleanup is enabled.
- Use trusted local media and dedicated directories. Keep FFmpeg, Node.js and dependencies updated. Remove unused artifacts with `cleanup` after reviewing the dry run. Copies in chat history and backups are managed separately.

## 安全反馈

如发现安全问题，请优先使用上方 GitHub 私密报告入口。如果入口未开放，请先在公开 Issue 里询问私下联系方式。请勿在公开页面粘贴漏洞细节、真实截图、录屏、日志或账号信息。私下报告时请提供系统、Vizr、Node.js、FFmpeg 版本，以及用模拟数据复现的步骤。

## 隐私与权限

Vizr 在本机保存截图和录屏。MCP 客户端可以收到窗口标题、文件路径、图片、视频帧和分析内容，并可能将这些数据发给云端模型或写入日志。敏感内容请先脱敏，并检查保存目录是否开启了云同步。

优先限定单个窗口。固定区域会录到切换后的其他应用。自动采集可用 `VIZR_ALLOWED_APPS` 限制应用，或用 `VIZR_AGENT_CAPTURE=off` 关闭。两项设置均不限制手动采集和已有文件分析。工具的权限提示不能替代系统授权和客户端审批。启用自动清理后，生成报告时可能移除旧文件。建议使用专用目录，清理前先预览。聊天记录和备份中的副本需要单独管理。
