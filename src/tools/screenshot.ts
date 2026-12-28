import { platform } from "os";
import { screenshotMacOS } from "../capture/macos.js";
import { screenshotWindows } from "../capture/windows.js";
import sharp from "sharp";
import { diagnosePixels, measurePixels } from "../analysis/videoQuality.js";
import { loadConfig } from "../config.js";
import { appendResultJson } from "./result.js";
import {
  normalizeUserContext,
  type UserContext,
} from "../analysis/diagnostic.js";

export interface ScreenshotParams {
  filename?: string;
  window?: boolean;
  delaySeconds?: number;
  waitForTrigger?: boolean;
  reuseRegion?: boolean;
  /** Optional user goal or suspected issue for the host model's image review */
  context?: string;
  expectedBehavior?: string;
  suspectedIssue?: string;
  focusArea?: string;
  conversationSummary?: string;
}

export interface ScreenshotResponse {
  success: boolean;
  preview?: Buffer;
  filePath?: string;
  warnings?: string[];
  result?: Record<string, unknown>;
  message: string;
}

async function buildScreenshotMessage(
  filePath: string,
  userContext: UserContext,
  size: number,
  start: number,
  selectionMs?: number,
  firstDrawAtMs?: number,
) {
  const captured = performance.now();
  // One decode for quality checks and preview. Never modify the source PNG.
  const { data, info } = await sharp(filePath)
    .resize({
      width: size,
      height: size,
      fit: "inside",
      withoutEnlargement: true,
    })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { warnings } = diagnosePixels(
    measurePixels({ width: info.width, height: info.height, data }),
  );
  const preview = await sharp(data, { raw: info }).png().toBuffer();
  const timingMs = {
    captureIncludingSelection: Math.round(captured - start),
    selection: selectionMs,
    firstDraw: firstDrawAtMs
      ? Math.max(0, firstDrawAtMs - Math.round(performance.timeOrigin + start))
      : undefined,
    processing: Math.round(performance.now() - captured),
  };

  const warningBlock =
    warnings.length > 0
      ? `\n\nWarnings:\n${warnings.map((warning) => `- ${warning}`).join("\n")}`
      : "";
  const result = {
    kind: "screenshot",
    success: true,
    filePath,
    warnings,
    userContext,
    timingMs,
    receivedAtMs: Math.round(performance.timeOrigin + start),
    respondedAtMs: Date.now(),
  };

  return {
    success: true,
    filePath,
    preview,
    warnings,
    result,
    message: appendResultJson(
      `Screenshot saved to: ${filePath}${warningBlock}`,
      result,
    ),
  };
}

export async function handleScreenshot(
  params: ScreenshotParams,
  size = 1600,
): Promise<ScreenshotResponse> {
  const start = performance.now();
  const config = loadConfig();
  const os = platform();

  if (os === "darwin") {
    const result = await screenshotMacOS(
      config.screenshotDir,
      params.filename,
      params,
    );
    if (result.error) {
      return { success: false, message: `Screenshot failed: ${result.error}` };
    }
    if (result.cancelled) {
      const receivedAtMs = Math.round(performance.timeOrigin + start);
      return {
        success: true,
        result: {
          receivedAtMs,
          respondedAtMs: Date.now(),
          timingMs: {
            firstDraw: result.firstDrawAtMs ? Math.max(0, result.firstDrawAtMs - receivedAtMs) : undefined,
            selection: result.selectionMs,
          },
        },
        message:
          "User cancelled the screenshot. This is normal — no action needed.",
      };
    }
    return buildScreenshotMessage(
      result.filePath,
      normalizeUserContext(params),
      size,
      start,
      result.selectionMs,
      result.firstDrawAtMs,
    );
  }

  if (os === "win32") {
    if (params.waitForTrigger || params.delaySeconds || params.reuseRegion)
      return { success: false, message: "Interactive controls require macOS." };
    const result = await screenshotWindows(
      config.screenshotDir,
      params.filename,
    );
    if (result.error) {
      return { success: false, message: `Screenshot failed: ${result.error}` };
    }
    if (result.cancelled) {
      return {
        success: false,
        message: "Screenshot failed — no file produced.",
      };
    }
    return buildScreenshotMessage(
      result.filePath,
      normalizeUserContext(params),
      size,
      start,
    );
  }

  return {
    success: false,
    message: `Unsupported platform: ${os}. Vizr supports macOS and Windows.`,
  };
}
