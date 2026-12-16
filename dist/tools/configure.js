import { loadConfig, saveConfig, getConfigPath } from "../config.js";
const SETTABLE_KEYS = [
    "screenshotDir",
    "recordingDir",
    "artifactDir",
    "sampleInterval",
    "cleanup.autoClean",
    "cleanup.analysisRetentionDays",
    "cleanup.maxStorageMB",
];
function setNestedValue(obj, path, value) {
    const keys = path.split(".");
    let current = obj;
    for (let i = 0; i < keys.length - 1; i++) {
        const key = keys[i];
        if (!(key in current) || typeof current[key] !== "object" || current[key] === null) {
            current[key] = {};
        }
        current = current[key];
    }
    current[keys[keys.length - 1]] = value;
}
export async function handleConfigure(params) {
    const config = loadConfig();
    if (params.action === "get") {
        const displayConfig = config;
        return {
            success: true,
            message: `Config file: ${getConfigPath()}\n\n${JSON.stringify(displayConfig, null, 2)}`,
            config,
        };
    }
    if (params.action === "set") {
        if (!params.key || params.value === undefined) {
            return {
                success: false,
                message: `Missing key or value. Settable keys: ${SETTABLE_KEYS.join(", ")}`,
            };
        }
        if (!SETTABLE_KEYS.includes(params.key)) {
            return {
                success: false,
                message: `Unknown config key: ${params.key}. Settable keys: ${SETTABLE_KEYS.join(", ")}`,
            };
        }
        let parsedValue = params.value;
        if (params.key === "sampleInterval") {
            parsedValue = parseInt(params.value, 10);
            if (isNaN(parsedValue) || parsedValue < 1) {
                return { success: false, message: "sampleInterval must be a positive integer (ms)." };
            }
        }
        if (params.key === "cleanup.autoClean") {
            if (params.value !== "true" && params.value !== "false") {
                return { success: false, message: `${params.key} must be "true" or "false".` };
            }
            parsedValue = params.value === "true";
        }
        if (params.key === "cleanup.analysisRetentionDays" || params.key === "cleanup.maxStorageMB") {
            parsedValue = parseInt(params.value, 10);
            if (isNaN(parsedValue) || parsedValue < 1) {
                return { success: false, message: `${params.key} must be a positive integer.` };
            }
        }
        setNestedValue(config, params.key, parsedValue);
        saveConfig(config);
        return {
            success: true,
            message: `Set ${params.key} = ${params.value}`,
            config,
        };
    }
    return { success: false, message: `Unknown action: ${params.action}. Use "get" or "set".` };
}
//# sourceMappingURL=configure.js.map