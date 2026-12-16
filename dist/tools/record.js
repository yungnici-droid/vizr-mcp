import { platform } from "os";
import { recordMacOS } from "../capture/macos.js";
import { recordWindows } from "../capture/windows.js";
import { diagnoseRecordedVideo } from "../analysis/videoQuality.js";
import { loadConfig } from "../config.js";
import { getStorageSummary } from "./cleanup.js";
import { appendResultJson } from "./result.js";
import { normalizeUserContext } from "../analysis/diagnostic.js";
function buildRecordingMessage(filePath, userContext, markers = []) {
    const warnings = [];
    try {
        const diagnosis = diagnoseRecordedVideo(filePath);
        warnings.push(...diagnosis.warnings);
    }
    catch (error) {
        warnings.push(`Recording quality check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const warningBlock = warnings.length > 0
        ? `\n\nWarnings:\n${warnings.map((warning) => `- ${warning}`).join("\n")}`
        : "";
    const result = {
        kind: "record",
        success: true,
        filePath,
        warnings,
        userContext,
        markers, nextRecommendedTool: "video_inspect",
    };
    return {
        warnings,
        result,
        message: appendResultJson(`Recording saved to: ${filePath}${warningBlock}\n\n${getStorageSummary()}`, result),
    };
}
export async function handleRecord(params) {
    const config = loadConfig();
    const os = platform();
    if (os === "darwin") {
        const result = await recordMacOS(config.recordingDir, params.filename, params);
        if (result.error) {
            return { success: false, message: `Recording failed: ${result.error}` };
        }
        if (result.cancelled) {
            return { success: true, message: "User cancelled the recording. This is normal — no action needed." };
        }
        const recordingMessage = buildRecordingMessage(result.filePath, normalizeUserContext(params), result.markers);
        return {
            success: true,
            filePath: result.filePath,
            warnings: recordingMessage.warnings,
            result: recordingMessage.result,
            message: recordingMessage.message,
        };
    }
    if (os === "win32") {
        if (params.waitForTrigger || params.delaySeconds || params.reuseRegion)
            return { success: false, message: "Interactive controls require macOS." };
        const duration = params.duration || 10;
        const result = await recordWindows(config.recordingDir, duration, params.filename);
        if (result.error) {
            return { success: false, message: `Recording failed: ${result.error}` };
        }
        if (result.cancelled) {
            return { success: false, message: "Recording failed — no file produced." };
        }
        const recordingMessage = buildRecordingMessage(result.filePath, normalizeUserContext(params));
        return {
            success: true,
            filePath: result.filePath,
            warnings: recordingMessage.warnings,
            result: recordingMessage.result,
            message: recordingMessage.message,
        };
    }
    return {
        success: false,
        message: `Unsupported platform: ${os}. Vizr supports macOS and Windows.`,
    };
}
//# sourceMappingURL=record.js.map