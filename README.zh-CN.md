# Vizr MCP

通过 MCP 给编程助手提供截图、录屏和逐帧对比。适合排查弹窗动画、输入框跳动、菜单状态和短暂闪烁。Vizr 在本机处理视频，无需独立视觉模型或 API Key。图片会交给宿主客户端，可能由其发送给模型，请避开敏感区域。

## 第一次点名，之后自然说

连接后直接对 AI 说话即可。**无需输入斜杠、@ 或固定前缀。** 同时安装了多个截图工具时，第一次说“用 Vizr”更明确。大小写和标点都随意。

| 同一段对话 | 预期操作 |
| --- | --- |
| Vizr，截个图，看看按钮有没有对齐。 | 截图并检查布局 |
| 同一区域再截一张。 | macOS 复用选区 |
| 录一下，等我切到模拟器再开始。 | macOS 框选后等待 Control + Option + V，录完再按一次 |
| 看看刚才的录屏，输入框有没有跳动？ | 回看已有录屏，无需重新录制 |
| 放大底部，只看最后半秒。 | 继续检查同一段视频的局部连续帧 |
| 这次用 Playwright 截图。 | 尊重本次指定的工具 |

这是给宿主 AI 的选择指引。Vizr 无法拦截聊天输入，最终由客户端和模型决定调用哪个工具。新对话建议重新点名。单独提到 Vizr 或询问用法不会要求采集。

技术细节：`video_inspect` 和 `analyze` 省略 `videoPath` 时会使用当前服务连接最近一次成功的录屏。取消录制不会覆盖它。连接可能被多个对话复用，已知路径时优先传路径。重启、删除文件或切换连接后，请提供原视频路径。服务不会扫描历史目录。

## 让 AI 安装

将下面这句话发给能联网、能修改 MCP 配置的本地编程助手。

> 请从 https://github.com/yungnici-droid/vizr-mcp 安装 Vizr MCP。读取仓库根目录的 .mcp.json，将 vizr 合并到当前客户端的配置，保留其他服务。连接后运行 doctor 检查环境，暂时不要截图或录屏。

也可以在本机执行下面对应客户端的一条命令。推荐 Node.js 22 和 npx。视频功能需 FFmpeg 和 ffprobe，macOS 需 Xcode Command Line Tools。首次运行会下载依赖，首次运行 doctor 或框选时会在本机编译选区工具。

**Codex**

```sh
codex mcp add vizr -- npx -y --package=https://codeload.github.com/yungnici-droid/vizr-mcp/tar.gz/1d08e8089099f8d29c17ea9397fdeaa6f4000658 vizr-mcp
```

**Claude Code**

```sh
claude mcp add --scope user --transport stdio vizr -- npx -y --package=https://codeload.github.com/yungnici-droid/vizr-mcp/tar.gz/1d08e8089099f8d29c17ea9397fdeaa6f4000658 vizr-mcp
```

Cursor 和 VS Code 用户可以分别合并 [.cursor/mcp.json](.cursor/mcp.json) 和 [.vscode/mcp.json](.vscode/mcp.json) 中的 vizr 配置。Claude Code 也可读取项目根目录的 [.mcp.json](.mcp.json)。同一客户端选择一种安装方式即可。

重新连接并授权后，请 AI 调用 Vizr 的 doctor。使用截图前需要授予 macOS 屏幕录制权限。配置固定到 GitHub 上的特定版本，升级需更新地址。官方目录和 npm 发布仍待确认。

## 从源码安装（可选）

准备 Node.js 18 以上版本、FFmpeg 和 ffprobe，推荐 FFmpeg 6 以上。macOS 还需要 Xcode Command Line Tools 和终端或宿主的屏幕录制权限。

```sh
npm ci
npm run build
```

按 [MCP 配置示例](README.md#mcp-configuration) 填入 dist/index.js 的绝对路径。重启宿主后可以调用 doctor 检查依赖。

## 采集

可以直接告诉编程助手「用 Vizr 录制这块区域，等我切换到模拟器后再开始。请重点看键盘弹出时输入框有没有反向移动。」

在 macOS 上调用 record 或 screenshot，设置 waitForTrigger 为 true。框选完即可切换应用。以下快捷键均需同时按住 **Control 和 Option**。

| 按键 | 操作 |
| --- | --- |
| V | 触发截图、开始或停止录制 |
| P | 暂停或继续 |
| M | 标记此刻，返回近似秒数 |
| Escape | 取消 |

框选时单按 Escape 即可取消。录制时也可以点击红色浮窗停止，空间不足时使用菜单栏。录制最长 10 分钟，含准备和暂停共 800 秒超时。截图等待上限约 170 秒。部分系统快捷键可能冲突。

- delaySeconds 支持延时 0 到 30 秒。配合等待触发时，从触发后开始计时。
- reuseRegion 复用当前服务进程内上次成功框选的区域。切换应用后请确认相同位置没有敏感内容。
- screenshot 的 count 支持同一区域连拍 1 到 6 张，每次重复触发或延时。window 为 true 时单次选窗口截图。
- 当前以 macOS 主屏为主。Windows 仅支持主屏截图和定时桌面录制，尚未实机验证。

## 逐帧分析

1. 调用 video_inspect，传入 videoPath。overview 逐帧扫描缩略图，返回变化区间和短暂恢复候选。
2. 对重点时刻用 frames 模式，start 和 end 以首帧为零点，单位为秒。省略 end 查看单帧。结果有 nextStart 时用它翻页。
3. 用 region 指定局部区域，坐标从画面左上角起算，单位为原图像素。compare 模式只查看开始和结束两帧。
4. 核对图片、时间戳、中心颜色、变化边界和整体位移。变化边界相对于返回图片。结合设备缩放比例换算设计尺寸。像素变化无法单独证明应用掉帧。

[完整参数示例](README.md#inspect-a-recording) · [MIT 许可证](LICENSE)
