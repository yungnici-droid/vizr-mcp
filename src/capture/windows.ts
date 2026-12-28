import { execFile } from "child_process";
import { join } from "path";
import { existsSync } from "fs";
import { ensureDir } from "../config.js";

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23);
}

export interface ScreenshotResult {
  filePath: string;
  cancelled: boolean;
  error?: string;
}

/**
 * Full-screen screenshot on Windows using PowerShell + System.Drawing.
 * Note: Windows does not have a built-in interactive region selection CLI.
 * This captures the full primary screen; region selection can be added later
 * via a helper tool or Snipping Tool integration.
 */
export function screenshotWindows(
  saveDir: string,
  filename?: string
): Promise<ScreenshotResult> {
  ensureDir(saveDir);
  const name = filename || `vizr-${timestamp()}`;
  const filePath = join(saveDir, `${name}.png`);
  if (existsSync(filePath)) {
    return Promise.resolve({filePath:"",cancelled:false,error:"Filename already exists"});
  }

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$screen = [System.Windows.Forms.Screen]::PrimaryScreen
$bounds = $screen.Bounds
$bitmap = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$stream = [System.IO.File]::Open('${filePath.replace(/'/g, "''")}', [System.IO.FileMode]::CreateNew)
try { $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png) }
finally { $stream.Dispose() }
$graphics.Dispose()
$bitmap.Dispose()
`;

  return new Promise((resolve) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { timeout: 15000 },
      (error) => {
        if (error) {
          resolve({ filePath: "", cancelled: false, error: error.message });
          return;
        }
        if (!existsSync(filePath)) {
          resolve({ filePath: "", cancelled: true });
          return;
        }
        resolve({ filePath, cancelled: false });
      }
    );
  });
}

export interface RecordResult {
  filePath: string;
  cancelled: boolean;
  error?: string;
}

/**
 * Screen recording on Windows using ffmpeg (gdigrab).
 * Requires ffmpeg to be installed and in PATH.
 * Records for the specified duration.
 */
export function recordWindows(
  saveDir: string,
  duration: number = 10,
  filename?: string
): Promise<RecordResult> {
  ensureDir(saveDir);
  const name = filename || `vizr-rec-${timestamp()}`;
  const filePath = join(saveDir, `${name}.mp4`);
  if (existsSync(filePath)) {
    return Promise.resolve({filePath:"",cancelled:false,error:"Filename already exists"});
  }

  return new Promise((resolve) => {
    execFile(
      "ffmpeg",
      [
        "-f", "gdigrab",
        "-framerate", "30",
        "-t", String(duration),
        "-i", "desktop",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-n",
        filePath,
      ],
      { timeout: (duration + 10) * 1000 },
      (error) => {
        if (error) {
          resolve({ filePath: "", cancelled: false, error: error.message });
          return;
        }
        if (!existsSync(filePath)) {
          resolve({ filePath: "", cancelled: true });
          return;
        }
        resolve({ filePath, cancelled: false });
      }
    );
  });
}
