import { homedir } from "os";
import { join } from "path";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "fs";

export interface VizrConfig {
  /** Directory to save screenshots */
  screenshotDir: string;
  /** Directory to save recordings */
  recordingDir: string;
  /** Default sample interval for frame extraction (ms) */
  sampleInterval: number;
  /** Directory to save generated analysis artifacts */
  artifactDir: string;
  /** Cleanup settings */
  cleanup?: {
    /** Auto-clean old analysis artifacts after each analyze run */
    autoClean: boolean;
    /** Days to keep analysis artifacts (default: 7) */
    analysisRetentionDays: number;
    /** Max total storage in MB (default: 2048) */
    maxStorageMB: number;
  };

}

const CONFIG_DIR = join(homedir(), ".config", "vizr");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

const DEFAULT_CONFIG: VizrConfig = {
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

export function expandHomePath(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

function deepMerge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const result = { ...base };
  for (const key of Object.keys(override)) {
    const baseVal = result[key];
    const overVal = override[key];
    if (
      baseVal && overVal &&
      typeof baseVal === "object" && !Array.isArray(baseVal) &&
      typeof overVal === "object" && !Array.isArray(overVal)
    ) {
      result[key] = deepMerge(
        baseVal as Record<string, unknown>,
        overVal as Record<string, unknown>
      );
    } else {
      result[key] = overVal;
    }
  }
  return result;
}

export function loadConfig(): VizrConfig {
  let config: VizrConfig;
  if (!existsSync(CONFIG_FILE)) {
    config = { ...DEFAULT_CONFIG };
  } else {
    try {
      const raw = readFileSync(CONFIG_FILE, "utf-8");
      config = deepMerge(
        DEFAULT_CONFIG as unknown as Record<string, unknown>,
        JSON.parse(raw, (key, value) => key === "ai" ? undefined : value)
      ) as unknown as VizrConfig;
    } catch {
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

export function saveConfig(config: VizrConfig): void {
  if (!existsSync(CONFIG_DIR)) {
    mkdirSync(CONFIG_DIR, { recursive: true });
  }
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
}

export function ensureDir(dir: string): void {
  const expanded = expandHomePath(dir);
  if (!existsSync(expanded)) {
    mkdirSync(expanded, { recursive: true });
  }
}

export function getConfigPath(): string {
  return CONFIG_FILE;
}

export interface DirStats {
  fileCount: number;
  totalBytes: number;
  totalMB: number;
  oldestDate: Date | null;
  newestDate: Date | null;
}

/**
 * Get storage statistics for a directory (non-recursive by default,
 * recursive into subdirs when recursive=true).
 */
export function getDirStats(dir: string, recursive = false): DirStats {
  const stats: DirStats = { fileCount: 0, totalBytes: 0, totalMB: 0, oldestDate: null, newestDate: null };
  if (!existsSync(dir)) return stats;

  const walk = (d: string) => {
    let entries: string[];
    try { entries = readdirSync(d); } catch { return; }
    for (const entry of entries) {
      const full = join(d, entry);
      try {
        const s = statSync(full);
        if (s.isDirectory() && recursive) {
          walk(full);
        } else if (s.isFile()) {
          stats.fileCount++;
          stats.totalBytes += s.size;
          if (!stats.oldestDate || s.mtime < stats.oldestDate) stats.oldestDate = s.mtime;
          if (!stats.newestDate || s.mtime > stats.newestDate) stats.newestDate = s.mtime;
        }
      } catch { /* skip inaccessible */ }
    }
  };

  walk(dir);
  stats.totalMB = Math.round(stats.totalBytes / 1024 / 1024 * 10) / 10;
  return stats;
}
