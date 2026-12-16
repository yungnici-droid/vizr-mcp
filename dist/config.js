import { homedir } from "os";
import { join } from "path";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "fs";
const CONFIG_DIR = join(homedir(), ".config", "vizr");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");
const DEFAULT_CONFIG = {
    screenshotDir: join(homedir(), "Pictures", "Vizr"),
    recordingDir: join(homedir(), "Movies", "Vizr"),
    artifactDir: join(homedir(), "Movies", "Vizr", "Artifacts"),
    sampleInterval: 100,
    cleanup: {
        autoClean: false,
        analysisRetentionDays: 7,
        maxStorageMB: 2048,
    },
};
export function expandHomePath(path) {
    if (path === "~")
        return homedir();
    if (path.startsWith("~/"))
        return join(homedir(), path.slice(2));
    return path;
}
function deepMerge(base, override) {
    const result = { ...base };
    for (const key of Object.keys(override)) {
        const baseVal = result[key];
        const overVal = override[key];
        if (baseVal && overVal &&
            typeof baseVal === "object" && !Array.isArray(baseVal) &&
            typeof overVal === "object" && !Array.isArray(overVal)) {
            result[key] = deepMerge(baseVal, overVal);
        }
        else {
            result[key] = overVal;
        }
    }
    return result;
}
export function loadConfig() {
    let config;
    if (!existsSync(CONFIG_FILE)) {
        config = { ...DEFAULT_CONFIG };
    }
    else {
        try {
            const raw = readFileSync(CONFIG_FILE, "utf-8");
            config = deepMerge(DEFAULT_CONFIG, JSON.parse(raw, (key, value) => key === "ai" ? undefined : value));
        }
        catch {
            config = { ...DEFAULT_CONFIG };
        }
    }
    return {
        ...config,
        screenshotDir: expandHomePath(process.env.VIZR_SCREENSHOT_DIR || config.screenshotDir),
        recordingDir: expandHomePath(process.env.VIZR_RECORDING_DIR || config.recordingDir),
        artifactDir: expandHomePath(process.env.VIZR_ARTIFACT_DIR || config.artifactDir),
    };
}
export function saveConfig(config) {
    if (!existsSync(CONFIG_DIR)) {
        mkdirSync(CONFIG_DIR, { recursive: true });
    }
    writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
}
export function ensureDir(dir) {
    const expanded = expandHomePath(dir);
    if (!existsSync(expanded)) {
        mkdirSync(expanded, { recursive: true });
    }
}
export function getConfigPath() {
    return CONFIG_FILE;
}
/**
 * Get storage statistics for a directory (non-recursive by default,
 * recursive into subdirs when recursive=true).
 */
export function getDirStats(dir, recursive = false) {
    const stats = { fileCount: 0, totalBytes: 0, totalMB: 0, oldestDate: null, newestDate: null };
    if (!existsSync(dir))
        return stats;
    const walk = (d) => {
        let entries;
        try {
            entries = readdirSync(d);
        }
        catch {
            return;
        }
        for (const entry of entries) {
            const full = join(d, entry);
            try {
                const s = statSync(full);
                if (s.isDirectory() && recursive) {
                    walk(full);
                }
                else if (s.isFile()) {
                    stats.fileCount++;
                    stats.totalBytes += s.size;
                    if (!stats.oldestDate || s.mtime < stats.oldestDate)
                        stats.oldestDate = s.mtime;
                    if (!stats.newestDate || s.mtime > stats.newestDate)
                        stats.newestDate = s.mtime;
                }
            }
            catch { /* skip inaccessible */ }
        }
    };
    walk(dir);
    stats.totalMB = Math.round(stats.totalBytes / 1024 / 1024 * 10) / 10;
    return stats;
}
//# sourceMappingURL=config.js.map