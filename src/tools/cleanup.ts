import { basename, extname, join } from "path";
import { existsSync, readdirSync, statSync, rmSync } from "fs";
import { loadConfig, getDirStats } from "../config.js";

export interface CleanupParams {
  action: "status" | "clean";
  /** Target to clean: screenshots, recordings, analysis, or all */
  target?: "screenshots" | "recordings" | "analysis" | "all";
  /** Cleanup mode */
  mode?: "before_date" | "keep_days" | "keep_size";
  /** Value for the mode: date string (2026-01-01), days (7), or size in MB (500) */
  value?: string;
  /** Preview only, don't delete. Default: true */
  dryRun?: boolean;
  /** Internal safety guard: never delete these exact paths */
  protectedPaths?: string[];
}

export interface CleanupResponse {
  success: boolean;
  message: string;
}

function formatMB(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function formatDate(d: Date | null): string {
  if (!d) return "N/A";
  return d.toISOString().slice(0, 10);
}

/** Get analysis artifact directories inside a root dir. */
function getAnalysisDirs(rootDir: string): string[] {
  if (!existsSync(rootDir)) return [];
  return readdirSync(rootDir)
    .filter((d) => d.endsWith("_frames") || d.endsWith("_analysis"))
    .map((d) => join(rootDir, d))
    .filter((d) => {
      try { return statSync(d).isDirectory(); } catch { return false; }
    });
}

function getAllAnalysisDirs(recordingDir: string, artifactDir: string): string[] {
  return [...new Set([
    ...getAnalysisDirs(artifactDir),
    ...getAnalysisDirs(recordingDir),
  ])];
}

/** Get files in a directory sorted by mtime (oldest first) */
function getFilesSorted(dir: string): Array<{ path: string; size: number; mtime: Date }> {
  if (!existsSync(dir)) return [];
  const files: Array<{ path: string; size: number; mtime: Date }> = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    try {
      const s = statSync(full);
      if (s.isFile()) {
        files.push({ path: full, size: s.size, mtime: s.mtime });
      }
    } catch { /* skip */ }
  }
  return files.sort((a, b) => a.mtime.getTime() - b.mtime.getTime());
}

function isManagedScreenshot(path: string): boolean {
  const name = basename(path);
  return name.startsWith("vizr-") && extname(name).toLowerCase() === ".png";
}

function isManagedRecording(path: string): boolean {
  const name = basename(path);
  const ext = extname(name).toLowerCase();
  return name.startsWith("vizr-rec-") && (ext === ".mov" || ext === ".mp4");
}

/** Get analysis dirs sorted by newest file mtime (oldest first) */
function getAnalysisDirsSorted(recordingDir: string, artifactDir: string): Array<{ path: string; size: number; mtime: Date }> {
  const dirs = getAllAnalysisDirs(recordingDir, artifactDir);
  return dirs.map((d) => {
    const stats = getDirStats(d, true);
    return {
      path: d,
      size: stats.totalBytes,
      mtime: stats.newestDate || new Date(0),
    };
  }).sort((a, b) => a.mtime.getTime() - b.mtime.getTime());
}

export function selectForDeletion(
  items: Array<{ path: string; size: number; mtime: Date }>,
  mode: string,
  value: string
): Array<{ path: string; size: number; mtime: Date }> {
  if (mode === "before_date") {
    const cutoff = new Date(value);
    return items.filter((f) => f.mtime < cutoff);
  }
  if (mode === "keep_days") {
    const days = parseInt(value, 10);
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    return items.filter((f) => f.mtime < cutoff);
  }
  if (mode === "keep_size") {
    const maxBytes = parseFloat(value) * 1024 * 1024;
    // Items are sorted oldest first. Keep removing oldest until total <= maxBytes
    let total = items.reduce((s, f) => s + f.size, 0);
    const toDelete: typeof items = [];
    for (const item of items) {
      if (total <= maxBytes) break;
      toDelete.push(item);
      total -= item.size;
    }
    return toDelete;
  }
  return [];
}

export async function runAutoCleanup(protectedPaths: string[] = []): Promise<string | null> {
  const config = loadConfig();
  if (!config.cleanup?.autoClean) return null;

  const retentionDays = config.cleanup.analysisRetentionDays || 7;
  const maxStorageMB = config.cleanup.maxStorageMB || 2048;
  const messages: string[] = [];

  const byAge = await handleCleanup({
    action: "clean",
    target: "analysis",
    mode: "keep_days",
    value: String(retentionDays),
    dryRun: false,
    protectedPaths,
  });
  messages.push(`age policy: ${byAge.message}`);

  const bySize = await handleCleanup({
    action: "clean",
    target: "analysis",
    mode: "keep_size",
    value: String(maxStorageMB),
    dryRun: false,
    protectedPaths,
  });
  messages.push(`size policy: ${bySize.message}`);

  return `Auto-clean completed (${messages.join("; ")})`;
}

export async function handleCleanup(params: CleanupParams): Promise<CleanupResponse> {
  const config = loadConfig();
  const { screenshotDir, recordingDir, artifactDir } = config;

  if (params.action === "status") {
    const ssStats = getDirStats(screenshotDir);
    const recFiles = getFilesSorted(recordingDir);
    const recSize = recFiles.reduce((s, f) => s + f.size, 0);
    const recMB = Math.round(recSize / 1024 / 1024 * 10) / 10;
    const recOldest = recFiles.length > 0 ? recFiles[0]!.mtime : null;
    const recNewest = recFiles.length > 0 ? recFiles[recFiles.length - 1]!.mtime : null;

    const analysisDirs = getAllAnalysisDirs(recordingDir, artifactDir);
    let analysisFiles = 0, analysisBytes = 0;
    let analysisOldest: Date | null = null, analysisNewest: Date | null = null;
    for (const d of analysisDirs) {
      const s = getDirStats(d, true);
      analysisFiles += s.fileCount;
      analysisBytes += s.totalBytes;
      if (s.oldestDate && (!analysisOldest || s.oldestDate < analysisOldest)) analysisOldest = s.oldestDate;
      if (s.newestDate && (!analysisNewest || s.newestDate > analysisNewest)) analysisNewest = s.newestDate;
    }
    const analysisMB = Math.round(analysisBytes / 1024 / 1024 * 10) / 10;

    const totalMB = ssStats.totalMB + recMB + analysisMB;

    const lines = [
      `Vizr Storage Status:`,
      ``,
      `Screenshots: ${formatMB(ssStats.totalMB)} (${ssStats.fileCount} files, ${formatDate(ssStats.oldestDate)} ~ ${formatDate(ssStats.newestDate)})`,
      `  Directory: ${screenshotDir}`,
      ``,
      `Recordings: ${formatMB(recMB)} (${recFiles.length} files, ${formatDate(recOldest)} ~ ${formatDate(recNewest)})`,
      `  Directory: ${recordingDir}`,
      ``,
      `Analysis artifacts: ${formatMB(analysisMB)} (${analysisFiles} files in ${analysisDirs.length} analysis dirs, ${formatDate(analysisOldest)} ~ ${formatDate(analysisNewest)})`,
      `  Directory: ${artifactDir}`,
      `  Legacy location: ${recordingDir}/*_frames/`,
      ``,
      `Total: ${formatMB(totalMB)}`,
    ];

    return { success: true, message: lines.join("\n") };
  }

  if (params.action === "clean") {
    const target = params.target || "analysis";
    const mode = params.mode || "keep_days";
    const value = params.value || "7";
    const dryRun = params.dryRun !== false; // default true
    const protectedPaths = new Set(params.protectedPaths || []);

    let toDelete: Array<{ path: string; size: number; mtime: Date; isDir?: boolean }> = [];

    if (target === "screenshots" || target === "all") {
      const files = getFilesSorted(screenshotDir).filter((file) => isManagedScreenshot(file.path));
      toDelete.push(...selectForDeletion(files, mode, value));
    }

    if (target === "recordings" || target === "all") {
      const files = getFilesSorted(recordingDir).filter((file) => isManagedRecording(file.path));
      toDelete.push(...selectForDeletion(files, mode, value));
    }

    if (target === "analysis" || target === "all") {
      const dirs = getAnalysisDirsSorted(recordingDir, artifactDir);
      const selected = selectForDeletion(dirs, mode, value);
      toDelete.push(...selected.map((d) => ({ ...d, isDir: true })));
    }

    toDelete = toDelete.filter((item) => !protectedPaths.has(item.path));

    if (toDelete.length === 0) {
      return { success: true, message: "Nothing to clean up — no files match the criteria." };
    }

    const totalFreed = toDelete.reduce((s, f) => s + f.size, 0);
    const freedMB = Math.round(totalFreed / 1024 / 1024 * 10) / 10;

    if (dryRun) {
      const preview = toDelete.map((f) =>
        `  ${f.isDir ? "[DIR]" : "[FILE]"} ${f.path} (${formatMB(f.size / 1024 / 1024)}, ${formatDate(f.mtime)})`
      );
      return {
        success: true,
        message: [
          `Dry run — would delete ${toDelete.length} item(s), freeing ${formatMB(freedMB)}:`,
          `Cleanup only selects Vizr-managed files and artifact directories.`,
          ``,
          ...preview,
          ``,
          `To execute, call cleanup again with dryRun=false.`,
        ].join("\n"),
      };
    }

    // Actually delete
    let deleted = 0;
    for (const item of toDelete) {
      try {
        if (item.isDir) {
          rmSync(item.path, { recursive: true, force: true });
        } else {
          rmSync(item.path, { force: true });
        }
        deleted++;
      } catch { /* skip failures */ }
    }

    return {
      success: true,
      message: `Cleaned up ${deleted} item(s), freed ${formatMB(freedMB)}.`,
    };
  }

  return { success: false, message: `Unknown action: ${params.action}. Use "status" or "clean".` };
}

/**
 * Get a one-line storage summary for appending to tool responses.
 */
export function getStorageSummary(): string {
  const config = loadConfig();
  const ssStats = getDirStats(config.screenshotDir);
  const recFiles = getFilesSorted(config.recordingDir);
  const recMB = Math.round(recFiles.reduce((s, f) => s + f.size, 0) / 1024 / 1024 * 10) / 10;
  const analysisDirs = getAllAnalysisDirs(config.recordingDir, config.artifactDir);
  let analysisBytes = 0;
  for (const d of analysisDirs) {
    analysisBytes += getDirStats(d, true).totalBytes;
  }
  const analysisMB = Math.round(analysisBytes / 1024 / 1024 * 10) / 10;
  const totalMB = ssStats.totalMB + recMB + analysisMB;

  return `Vizr storage: screenshots ${formatMB(ssStats.totalMB)} (${ssStats.fileCount} files), recordings ${formatMB(recMB)} (${recFiles.length} files), analysis ${formatMB(analysisMB)}. Total: ${formatMB(totalMB)}. To free up space, just ask.`;
}
