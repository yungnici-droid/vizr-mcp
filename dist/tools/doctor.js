import { execFileSync } from "child_process";
import { accessSync, constants, existsSync, statSync } from "fs";
import { dirname } from "path";
import { platform, release } from "os";
import { regionHelper } from "../capture/helper.js";
import { loadConfig } from "../config.js";
function runVersion(command, args) {
    try {
        const output = execFileSync(command, args, {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
        });
        return output.split("\n")[0]?.trim() || "installed";
    }
    catch {
        return null;
    }
}
function commandExists(command) {
    const lookupCommand = platform() === "win32" ? "where" : "which";
    try {
        execFileSync(lookupCommand, [command], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
        });
        return true;
    }
    catch {
        return false;
    }
}
function isWritablePath(path) {
    try {
        accessSync(path, constants.W_OK);
        return true;
    }
    catch {
        return false;
    }
}
function nearestExistingParent(path) {
    let current = path;
    for (;;) {
        if (existsSync(current))
            return current;
        const parent = dirname(current);
        if (parent === current)
            return null;
        current = parent;
    }
}
function checkDirectory(label, path) {
    if (existsSync(path)) {
        try {
            const stat = statSync(path);
            if (!stat.isDirectory()) {
                return {
                    name: label,
                    status: "fail",
                    message: `${path} exists but is not a directory.`,
                };
            }
            if (!isWritablePath(path)) {
                return {
                    name: label,
                    status: "fail",
                    message: `${path} is not writable.`,
                };
            }
            return { name: label, status: "ok", message: `${path} exists and is writable.` };
        }
        catch (error) {
            return {
                name: label,
                status: "fail",
                message: `Could not inspect ${path}.`,
                detail: error instanceof Error ? error.message : String(error),
            };
        }
    }
    const parent = nearestExistingParent(path);
    if (!parent) {
        return {
            name: label,
            status: "fail",
            message: `No existing parent directory found for ${path}.`,
        };
    }
    if (!isWritablePath(parent)) {
        return {
            name: label,
            status: "fail",
            message: `${path} does not exist and parent ${parent} is not writable.`,
        };
    }
    return {
        name: label,
        status: "warn",
        message: `${path} does not exist yet, but Vizr can create it under writable parent ${parent}.`,
    };
}
function checkMacOSHelper() {
    const name = "macOS region selector";
    try {
        const binary = regionHelper();
        accessSync(binary, constants.X_OK);
        return { name, status: "ok", message: "Executable selector: " + binary };
    }
    catch (error) {
        return { name, status: "fail", message: String(error) };
    }
}
function formatCheck(check) {
    const label = {
        ok: "OK",
        warn: "WARN",
        fail: "FAIL",
        manual: "MANUAL",
    }[check.status];
    const detail = check.detail ? `\n    ${check.detail}` : "";
    return `[${label}] ${check.name}: ${check.message}${detail}`;
}
export async function handleDoctor(params = {}) {
    const os = platform();
    const config = loadConfig();
    const checks = [];
    checks.push({
        name: "Platform",
        status: os === "darwin" || os === "win32" ? "ok" : "fail",
        message: `${os} ${release()}${os === "darwin" || os === "win32" ? " is supported." : " is not supported. Vizr currently supports macOS and Windows."}`,
    });
    const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] || "0", 10);
    checks.push({
        name: "Node.js",
        status: nodeMajor >= 18 ? "ok" : "fail",
        message: `Node.js ${process.versions.node}${nodeMajor >= 18 ? " satisfies >=18." : " is below the required >=18."}`,
    });
    const ffmpegVersion = runVersion("ffmpeg", ["-version"]);
    checks.push({
        name: "ffmpeg",
        status: ffmpegVersion ? "ok" : "fail",
        message: ffmpegVersion || "ffmpeg was not found in PATH.",
        detail: ffmpegVersion ? undefined : "Install ffmpeg and make sure both ffmpeg and ffprobe are available in PATH.",
    });
    const ffprobeVersion = runVersion("ffprobe", ["-version"]);
    checks.push({
        name: "ffprobe",
        status: ffprobeVersion ? "ok" : "fail",
        message: ffprobeVersion || "ffprobe was not found in PATH.",
    });
    checks.push(checkDirectory("Screenshot directory", config.screenshotDir));
    checks.push(checkDirectory("Recording directory", config.recordingDir));
    checks.push(checkDirectory("Artifact directory", config.artifactDir));
    if (os === "darwin") {
        const hasScreencapture = commandExists("screencapture");
        checks.push({
            name: "screencapture",
            status: hasScreencapture ? "ok" : "fail",
            message: hasScreencapture ? "macOS screencapture command is available." : "macOS screencapture command was not found.",
        });
        checks.push(checkMacOSHelper());
        checks.push({
            name: "Screen Recording permission",
            status: "manual",
            message: "macOS permission cannot be verified without attempting capture.",
            detail: "If recording produces black video, grant Screen Recording permission to the terminal or MCP host app in System Settings > Privacy & Security > Screen Recording.",
        });
    }
    if (os === "win32") {
        const powershellVersion = runVersion("powershell", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"]);
        checks.push({
            name: "PowerShell",
            status: powershellVersion ? "ok" : "fail",
            message: powershellVersion ? `PowerShell ${powershellVersion} is available.` : "PowerShell was not found.",
        });
        checks.push({
            name: "Windows capture parity",
            status: "warn",
            message: "Windows currently captures the primary/full desktop instead of interactive regions.",
        });
    }
    const failures = checks.filter((check) => check.status === "fail");
    const warnings = checks.filter((check) => check.status === "warn");
    const manual = checks.filter((check) => check.status === "manual");
    const lines = [
        "Vizr Doctor",
        "",
        ...checks
            .filter((check) => params.verbose || check.status !== "ok")
            .map(formatCheck),
        "",
        failures.length === 0
            ? `Result: ready with ${warnings.length} warning(s) and ${manual.length} manual check(s).`
            : `Result: not ready. Fix ${failures.length} failing check(s) first.`,
    ];
    return {
        success: failures.length === 0,
        message: lines.join("\n"),
    };
}
//# sourceMappingURL=doctor.js.map