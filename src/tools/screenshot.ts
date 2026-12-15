import { platform } from "os";
import { screenshotMacOS } from "../capture/macos.js";
import { screenshotWindows } from "../capture/windows.js";
import { diagnoseImageFile } from "../analysis/videoQuality.js";
import { loadConfig } from "../config.js";
import { getStorageSummary } from "./cleanup.js";
import { appendResultJson } from "./result.js";
import { normalizeUserContext, type UserContext } from "../analysis/diagnostic.js";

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
  filePath?: string;
  warnings?: string[];
  result?: Record<string, unknown>;
  message: string;
}

function buildScreenshotMessage(filePath: string, userContext: UserContext): { message: string; warnings: string[]; result: Record<string, unknown> } {
  const warnings: string[] = [];
  try {
    const diagnosis = diagnoseImageFile(filePath);
    warnings.push(...diagnosis.warnings);
  } catch (error) {
    warnings.push(`Screenshot quality check failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const warningBlock = warnings.length > 0
    ? `\n\nWarnings:\n${warnings.map((warning) => `- ${warning}`).join("\n")}`
    : "";
  const result = {
    kind: "screenshot",
    success: true,
    filePath,
    warnings,
    userContext,
  };

  return {
    warnings,
    result,
    message: appendResultJson(
      `Screenshot saved to: ${filePath}${warningBlock}\n\n${getStorageSummary()}`,
      result
    ),
  };
}

export async function handleScreenshot(
  params: ScreenshotParams
): Promise<ScreenshotResponse> {
  const config = loadConfig();
  const os = platform();

  if (os === "darwin") {
    const result = await screenshotMacOS(config.screenshotDir, params.filename, params);
    if (result.error) {
      return { success: false, message: `Screenshot failed: ${result.error}` };
    }
    if (result.cancelled) {
      return { success: true, message: "User cancelled the screenshot. This is normal — no action needed." };
    }
    const screenshotMessage = buildScreenshotMessage(result.filePath, normalizeUserContext(params));
    return {
      success: true,
      filePath: result.filePath,
      warnings: screenshotMessage.warnings,
      result: screenshotMessage.result,
      message: screenshotMessage.message,
    };
  }

  if (os === "win32") {
    if (params.waitForTrigger || params.delaySeconds || params.reuseRegion) return {success:false,message:"Interactive controls require macOS."};
    const result = await screenshotWindows(config.screenshotDir, params.filename);
    if (result.error) {
      return { success: false, message: `Screenshot failed: ${result.error}` };
    }
    if (result.cancelled) {
      return { success: false, message: "Screenshot failed — no file produced." };
    }
    const screenshotMessage = buildScreenshotMessage(result.filePath, normalizeUserContext(params));
    return {
      success: true,
      filePath: result.filePath,
      warnings: screenshotMessage.warnings,
      result: screenshotMessage.result,
      message: screenshotMessage.message,
    };
  }

  return {
    success: false,
    message: `Unsupported platform: ${os}. Vizr supports macOS and Windows.`,
  };
}
