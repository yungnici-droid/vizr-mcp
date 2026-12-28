# Vizr MCP

[中文使用指南](README.zh-CN.md) · MIT · Pre-alpha

**Select a region, switch apps, then capture when you're ready.** Vizr gives MCP coding agents screenshots, ordered video frames and pixel measurements for UI debugging.

**Privacy** · Captures are saved locally. Your MCP client receives images, video frames and paths and may send them to a remote model. Check the capture scope and client settings before working with sensitive data. [Security and privacy](https://github.com/yungnici-droid/vizr-mcp/blob/main/SECURITY.md)

## Let the agent verify a UI fix

> Reproduce the layout shift when the dropdown opens. Choose the tools yourself, fix it, and compare the same viewport before and after.

The host agent chooses among connected tools. Prefer Playwright for DOM, computed styles and element screenshots, or simulator tools for mobile UI trees and images. Use a test script or Computer Use to drive interactions when needed. Vizr can capture a Mac window without a picker, shortcut or focus change.

- Call `capture_window` with just the authorized app’s `bundleId` to check up to five windows across Spaces, preferring visible windows and skipping transparent overlays. For a specific document, use `list_windows` and pass its `windowId` to prevent fallback. Uniform images return an error. Pass equal-size local screenshots from any tool to `compare_captures` for a diff mask, changed bounds and pixel count.
- For motion, call `start_recording` with a window target, perform the interaction, check `recording_status` and call `stop_recording` with the returned ID on the same connection. Review with `video_inspect`. Auto-stop defaults to 30 seconds, maximum 600. During recording, call `adjust_recording` with the same `recordingId` and exactly one of `totalSeconds` (from start) or `addSeconds` (added to the existing limit). The new deadline must be in the future. The stream and file stay the same. Ask `recording_status` for `elapsedSeconds` and `remainingSeconds`. Finished files cannot be extended.
- For cross-app tasks use `list_displays` and `capture_region` in logical points from the selected display's top left. Reserve `capture_screen` for explicitly authorized full displays.

Automatic screenshots require macOS 14+, recordings macOS 15+, and first compilation requires Command Line Tools with the macOS 15 SDK or newer. System permissions and capture indicators remain active. Images go to the host agent. In the server environment, set `VIZR_ALLOWED_APPS` to comma-separated bundle IDs to restrict automatic capture to those apps' windows, or `VIZR_AGENT_CAPTURE=off` to disable automatic desktop capture. Reconnect after changes. Manual tools remain available.

### Watch the recording timer

In another terminal under the same Mac user, run `node dist/index.js status --watch` from a local build or `vizr-mcp status --watch` after installing this version. It follows the newest active Agent recording or waits for the next one. Elapsed, total and remaining time update when the duration changes. The watcher exits after saving. Ctrl+C ends only the watcher. Omit `--watch` for a snapshot. Interactive recordings are excluded.

Clients that subscribe to MCP progress can pass `watchSeconds` (1–30) to `recording_status` for updates during that request. Display depends on the client.

## Cross-app capture on macOS

> Vizr, wait while I switch to the browser. I'll open the dropdown and trigger the screenshot.

> Vizr, record this area while I switch between apps. Check whether the floating tooltip stays on top.

| When | What to do |
| --- | --- |
| Before a screenshot | Ask Vizr to wait. Select a region, switch apps with **Command + Tab**, open the menu or hover over a control, then press **Control + Option + V** to capture. |
| Before recording | Ask Vizr to wait. Select a region, switch to the starting app, then press **Control + Option + V** to start. |
| During recording | Switch freely between apps. Vizr keeps recording the same area. Press **Control + Option + V** again to stop. |

The selection stays at fixed screen coordinates. Anything that enters the area can appear in the recording. To wait after selection, use `waitForTrigger: true` with `screenshot` or `record` in region mode. By default, capture starts as soon as you finish selecting.

Vizr runs locally. It has no model integration or API keys. Images and metadata go to your MCP client, which may send them to its own model. Use a trusted client and keep private information out of the selected area.

## Say Vizr once, then follow up naturally

Once connected, ask in English or Chinese. **No slash command, @ mention or prefix is required.** If several capture tools are available, name Vizr first. Capitalization and punctuation are optional.

| In one conversation | Intended action |
| --- | --- |
| Vizr, take a screenshot and check button alignment. | Capture the UI |
| Take another in the same region. | Reuse the selection on macOS |
| Record this interaction. Wait while I switch apps. | On macOS, select the area and press Control + Option + V to start and again to stop |
| Check that recording for a jump in the input bar. | Inspect the recorded video without capturing again |
| Zoom in on the bottom half for the last half second. | Inspect consecutive crops of the same video |
| Use Playwright for this screenshot instead. | Honor the explicit tool choice |

These are routing hints for the host AI. The client and model choose the tool. Name Vizr again in a new chat if needed. Discussing Vizr alone does not request capture.

When `videoPath` is omitted, `video_inspect` and `analyze` use the last successful recording on this server connection. Cancellation preserves it. A client may share a connection across chats, so prefer a known path. After restart, deletion or reconnection, supply the video path. Vizr never searches the recording directory for a fallback.

## Install in a coding agent

Ask your agent to **install Vizr MCP from https://github.com/yungnici-droid/vizr-mcp using the pinned configuration and run doctor without capturing the screen**. An agent with setup permissions can read [the machine-readable configuration](.mcp.json). Review the command before approving it.

Run one command on the computer whose screen you want to inspect. Requires Node.js 20.9.0+ (22 recommended) with npx, FFmpeg and ffprobe for video, and Xcode Command Line Tools on macOS. No checkout or TypeScript build needed. The first start downloads dependencies. Doctor or the first region capture builds the macOS selector locally.

**Codex**

```sh
codex mcp add vizr -- npx -y vizr-mcp@0.2.0
```

**Claude Code**

```sh
claude mcp add --scope user --transport stdio vizr -- npx -y vizr-mcp@0.2.0
```

**Cursor and VS Code**

Merge the vizr entry into your workspace [Cursor configuration](.cursor/mcp.json) or [VS Code configuration](.vscode/mcp.json). Claude Code can use the project [.mcp.json](.mcp.json). Preserve other servers and avoid duplicate user and workspace registrations.

Restart or reconnect the client, approve the server and ask it to run `vizr.doctor`. Allow Screen Recording on macOS before capture. If first startup times out, retry after the download finishes. The examples pin [vizr-mcp@0.2.0](https://www.npmjs.com/package/vizr-mcp/v/0.2.0). Update the version to upgrade.

The [MCP Registry manifest](server.json) identifies the npm package and stdio transport.

## Try it

Ask your agent to record a region, wait while you switch apps, and inspect the input bar just before and after the keyboard appears. Use the same recording to compare two timestamps or zoom into a smaller area.

On macOS, select a region first. Set `waitForTrigger: true` to switch apps and prepare the interaction. Hold **Control + Option** with each key below.

| Key | Action |
| --- | --- |
| V | Trigger a waiting screenshot or recording, or stop a recording |
| P | Pause or resume recording |
| M | Mark an approximate recording time in seconds |
| Escape | Cancel after selection |

Escape alone cancels selection. Click the red badge to stop recording. When there is no room for a badge, use the menu bar item. A full-screen selection can include menu bar pixels. Shortcuts apply while the capture helper runs and may conflict with system shortcuts.

Use `delaySeconds` (0–30) for a delay after selection or trigger, `reuseRegion` for the last completed selection in the same server process, and screenshot `count` (1–6) for repeated shots. Each shot repeats the trigger or delay. On macOS, “screenshot”, “viz截图” and “Vizr screenshot” default to fresh crosshair selection. For the camera pointer, explicitly ask to capture a whole window. Integrations using `screenshot({window: true})` should switch to `screenshot_window` with the explicit request in `windowRequest`. Windows capture is experimental and uses the primary screen for screenshots and a timed desktop recording.

## Inspect a recording

Call `video_inspect` with a local video path. The default overview scans every decoded frame at up to 480 pixels on the long edge. It groups changes separated by at most 150 ms and flags one-frame returns to a similar image. The result includes ordered preview images, activity intervals and timestamps. A candidate can be an intentional UI effect. Small changes can disappear at preview resolution.

Use the original video again for a closer look. This request follows a keyboard animation in a cropped region.

```json
{
  "videoPath": "/absolute/path/to/demo.mov",
  "mode": "frames",
  "start": 2.1,
  "end": 2.6,
  "region": { "x": 0, "y": 580, "width": 390, "height": 240 },
  "limit": 12
}
```

- Times are seconds from the first displayed frame. The frame at or immediately before each time is included. Follow `nextStart` for the next page. Omit `end` for one frame. Use `compare` for two distinct frames.
- Regions use displayed source pixels from the top left. The delta box is relative to the returned image. Add the crop origin to map detail coordinates back to source pixels. Device points and CSS pixels require an independent scale.
- Frames include center RGB, changed pixel count and bounds versus the previous returned image. A channel difference of 24 or more counts as changed. For detail images at least 32 × 32, alignment estimates overall translation. It cannot identify an individual component or prove a dropped render frame.
- Each response allows up to 30 images and 6 MiB of PNG data. Crop or request fewer frames for large recordings. Each call decodes the source again. Marker times use elapsed capture time and may drift during encoder startup or after pauses.

## Requirements

- Node.js 20.9.0 or newer.
- FFmpeg 6+ recommended, with ffmpeg and ffprobe in `PATH` for recording and analysis.
- macOS: Xcode Command Line Tools for building the region selector helper.
- macOS: Screen Recording permission for the terminal or MCP host that launches Vizr.

## Build from source (optional)

```bash
npm ci
npm run build
```

On macOS, `npm run build` also compiles `src/helpers/region-select.swift` to `dist/vizr-region-select`.

## Run

```bash
node dist/index.js
```

Most users should run Vizr through an MCP client instead of starting it manually.

## MCP Configuration

For contributors using a local build, replace the absolute path below with your own.

```json
{
  "mcpServers": {
    "vizr": {
      "command": "node",
      "args": ["/absolute/path/to/vizr-mcp/dist/index.js"]
    }
  }
}
```

## Tools

| Tool | Purpose |
| --- | --- |
| `screenshot` | Select a region on macOS or capture the primary screen on Windows. |
| `screenshot_window` | Select one whole window with the macOS camera pointer when explicitly requested. |
| `record` | Records the screen and returns the saved video path. |
| `video_inspect` | Scan all frames, extract consecutive crops or compare timestamps inline. |
| `refine_analysis` | Update a saved report with more context. |
| `annotate_semantics` | Save labels supplied by the host for selected regions. |
| `analyze` | Extracts frames from a video, detects visual changes, and writes analysis artifacts. |
| `record_and_analyze` | Records a screen region and automatically analyzes the resulting video in one workflow. |
| `configure` | Reads or updates Vizr configuration. |
| `cleanup` | Shows storage usage or deletes old generated files after a dry-run preview. |
| `doctor` | Checks platform support, Node.js, ffmpeg, ffprobe, output directories, and capture helpers. |

## Analysis Output

The `analyze` tool writes one artifact directory per analysis run. The most useful files are:

- `summary.md`: short human-readable summary, warnings, process phases, and recommended reading order.
- `metadata.json`: machine-readable index of the source video, generated files, warnings, counts, timing, and analysis parameters.
- `preview.mp4`: short clip around the most relevant visual activity.
- `storyboard_mosaic*.png`: continuous timeline pages for understanding what happened.
- `key_changes_mosaic*.png`: compressed view of the biggest visual changes.
- `comparisons/change_*.png`: before/after/diff strips for detailed inspection.
- `analysis.md`: full report with frame lists and computed motion details.

By default, new analysis artifacts are written under `~/Movies/Vizr/Artifacts/<video>_<timestamp>_analysis/`. You can change this with:

```text
configure action=set key=artifactDir value=/path/to/vizr-artifacts
```

Legacy `*_frames/` folders next to recordings are still recognized by `cleanup`.

Cleanup is intentionally conservative. Screenshot cleanup only selects default `vizr-*.png` files, recording cleanup only selects default `vizr-rec-*.(mov|mp4)` files, and analysis cleanup selects `*_analysis` / legacy `*_frames` directories.

Tools that produce files also return machine-readable data in two forms:

- MCP `structuredContent` for clients that support structured tool results.
- A `Result JSON` block at the end of the text response for clients that only read text.

For the simplest end-to-end workflow, use `record_and_analyze`. It returns the recording path plus `summary.md`, `metadata.json`, `preview.mp4`, storyboard paths, key-change paths, warnings, and the artifact directory.

## Limits

The macOS selector targets the main screen and the recorder uses Capture screen 0. Test your display arrangement first. Recording is limited to 10 minutes of active capture. The helper times out after 800 seconds including preparation and pauses, or 170 seconds for a screenshot. The report workflow samples every 100 ms by default. Use video_inspect for native timestamps. Automated tests use generated video and do not exercise desktop permissions or interactive capture.

## Development

```bash
npm run typecheck
npm run build
npm test
```

After setup, ask your MCP client to run the `doctor` tool if capture or analysis fails. It reports missing dependencies and platform-specific setup warnings.

Before opening an issue, include the operating system, Node.js version, ffmpeg version, the command or MCP tool used, and the relevant Vizr output path if it does not contain private information.

## License

MIT
