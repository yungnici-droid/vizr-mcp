import { execFile } from "child_process";
import { join } from "path";
import { existsSync } from "fs";
import { regionHelper } from "./helper.js";
import { ensureDir } from "../config.js";

interface Controls {
  window?: boolean;
  delaySeconds?: number;
  waitForTrigger?: boolean;
  reuseRegion?: boolean;
}
let region: string | undefined;
function controls(options: Controls) {
  if (options.reuseRegion && !region)
    throw Error("No region selected in this session");
  return [
    "--delay",
    String(options.delaySeconds ?? 0),
    ...(options.waitForTrigger ? ["--wait"] : []),
    ...(options.reuseRegion ? ["--region", region!] : []),
  ];
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
}

export interface ScreenshotResult {
  filePath: string;
  cancelled: boolean;
  error?: string;
  selectionMs?: number;
  firstDrawAtMs?: number;
}

/**
 * Interactive region screenshot using vizr-region-select + screencapture.
 * Opens the crosshair overlay — user selects a region.
 * Then captures that region with screencapture -R.
 * Pressing Escape cancels.
 */
export function screenshotMacOS(
  saveDir: string,
  filename?: string,
  options: Controls = {},
): Promise<ScreenshotResult> {
  ensureDir(saveDir);
  const name = filename || `vizr-${timestamp()}`;
  const filePath = join(saveDir, `${name}.png`);

  if (existsSync(filePath))
    return Promise.resolve({
      filePath: "",
      cancelled: false,
      error: "Filename already exists",
    });
  return new Promise((resolve) => {
    if (options.window) {
      execFile(
        "screencapture",
        ["-i", "-w", "-x", filePath],
        { timeout: 120000 },
        (err) => {
          if (err || !existsSync(filePath))
            resolve({ filePath: "", cancelled: true });
          else resolve({ filePath, cancelled: false });
        },
      );
      return;
    }
    const selectionStart = performance.now();
    // Step 1: get region coordinates via vizr-region-select
    execFile(
      regionHelper(),
      controls(options),
      { timeout: 180000 },
      (error, stdout, stderr) => {
        const selectionMs = Math.round(performance.now() - selectionStart);
        const firstDrawAtMs = Number(/VIZR_FIRST_DRAW=(\d+)/.exec(stderr ?? "")?.[1]) || undefined;
        if (error) {
          if ((error as any).code === 1) {
            resolve({ filePath: "", cancelled: true, selectionMs, firstDrawAtMs });
            return;
          }
          resolve({ filePath: "", cancelled: false, error: error.message });
          return;
        }
        const parts = stdout.trim().split(" ");
        if (parts.length !== 4) {
          resolve({
            filePath: "",
            cancelled: false,
            error: "Invalid region output",
          });
          return;
        }
        region = parts.join(",");
        const [x, y, w, h] = parts;

        // Step 2: capture that region
        execFile(
          "screencapture",
          [`-R${x},${y},${w},${h}`, "-x", filePath],
          { timeout: 10000 },
          (err) => {
            if (err) {
              resolve({ filePath: "", cancelled: false, error: err.message });
              return;
            }
            if (!existsSync(filePath)) {
              resolve({ filePath: "", cancelled: true });
              return;
            }
            resolve({ filePath, cancelled: false, selectionMs, firstDrawAtMs });
          },
        );
      },
    );
  });
}

export interface RecordResult {
  markers?: number[];
  filePath: string;
  cancelled: boolean;
  error?: string;
}

/**
 * Interactive region video recording on macOS.
 * Uses vizr-region-select which handles both region selection UI and ffmpeg recording.
 * Shows a red border + elapsed timer during recording. Click or press Control+Option+V to stop.
 */
export function recordMacOS(
  saveDir: string,
  filename?: string,
  options: Controls = {},
): Promise<RecordResult> {
  ensureDir(saveDir);
  const name = filename || `vizr-rec-${timestamp()}`;
  const filePath = join(saveDir, `${name}.mov`);

  if (existsSync(filePath))
    return Promise.resolve({
      filePath: "",
      cancelled: false,
      error: "Filename already exists",
    });
  return new Promise((resolve) => {
    execFile(
      regionHelper(),
      ["--output", filePath, ...controls(options)],
      { timeout: 810000 }, // includes selection, delay and pauses
      (error, stdout) => {
        if (error) {
          // Exit code 1 = user cancelled (Escape or dismissed)
          if ((error as any).code === 1) {
            resolve({ filePath: "", cancelled: true });
            return;
          }
          resolve({ filePath: "", cancelled: false, error: error.message });
          return;
        }
        region = stdout.trim().split(" ").slice(0, 4).join(",");
        if (!existsSync(filePath)) {
          resolve({ filePath: "", cancelled: true });
          return;
        }
        resolve({
          filePath,
          cancelled: false,
          markers: stdout.trim().split(" ").slice(4).map(Number),
        });
      },
    );
  });
}
