import { execFileSync } from "child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { PNG } from "pngjs";

export interface CaptureQuality {
  avgLuminance: number;
  darkPixelPercent: number;
  lowContrast: boolean;
  warnings: string[];
}

export interface RecordedVideoDiagnosis {
  duration: number;
  sampledFrames: number;
  quality?: CaptureQuality;
  warnings: string[];
}

export interface ImageDiagnosis {
  quality: CaptureQuality;
  warnings: string[];
}

export function inspectFrameQuality(framePath: string): {
  avgLuminance: number;
  darkPixelPercent: number;
  contrast: number;
} {
  return measurePixels(PNG.sync.read(readFileSync(framePath)));
}

export function measurePixels(image: {width:number;height:number;data:Buffer}) {
  let totalLuminance = 0;
  let totalSquared = 0;
  let darkPixels = 0;
  const pixelCount = image.width * image.height;

  for (let i = 0; i < image.data.length; i += 4) {
    const r = image.data[i]!;
    const g = image.data[i + 1]!;
    const b = image.data[i + 2]!;
    const luminance = r * 0.299 + g * 0.587 + b * 0.114;
    totalLuminance += luminance;
    totalSquared += luminance * luminance;
    if (luminance < 12) darkPixels++;
  }

  const avgLuminance = totalLuminance / pixelCount;
  const variance = totalSquared / pixelCount - avgLuminance * avgLuminance;
  return {
    avgLuminance,
    darkPixelPercent: (darkPixels / pixelCount) * 100,
    contrast: Math.sqrt(Math.max(0, variance)),
  };
}

export function detectCaptureQuality(
  frameFiles: string[],
  changesDetected: number,
  totalFrames: number
): CaptureQuality {
  if (frameFiles.length === 0) {
    return {
      avgLuminance: 0,
      darkPixelPercent: 0,
      lowContrast: true,
      warnings: ["No extracted frames were available for capture quality checks."],
    };
  }

  const sampleIndices = evenlySpacedIndices(frameFiles.length, Math.min(5, frameFiles.length));
  const samples = sampleIndices.map((i) => inspectFrameQuality(frameFiles[i]!));
  const avgLuminance = samples.reduce((sum, sample) => sum + sample.avgLuminance, 0) / samples.length;
  const darkPixelPercent = samples.reduce((sum, sample) => sum + sample.darkPixelPercent, 0) / samples.length;
  const avgContrast = samples.reduce((sum, sample) => sum + sample.contrast, 0) / samples.length;
  const warnings: string[] = [];

  if (avgLuminance < 8 && darkPixelPercent > 98) {
    warnings.push("The recording appears almost entirely black. On macOS this often means Screen Recording permission is missing for the terminal or MCP host app.");
  } else if (avgLuminance < 18 && darkPixelPercent > 90 && avgContrast < 12) {
    warnings.push("The recording is very dark and low contrast. If this was not expected, check Screen Recording permission and the selected capture region.");
  }

  if (changesDetected === 0 && totalFrames >= 3) {
    warnings.push("No significant visual changes were detected. This may be normal for a static screen, or it may indicate the wrong region was recorded.");
  }

  return {
    avgLuminance,
    darkPixelPercent,
    lowContrast: avgContrast < 12,
    warnings,
  };
}

export function diagnoseImageFile(imagePath: string): ImageDiagnosis {
  return diagnosePixels(inspectFrameQuality(imagePath));
}

export function diagnosePixels(frameQuality: ReturnType<typeof measurePixels>): ImageDiagnosis {
  const warnings: string[] = [];

  if (frameQuality.avgLuminance < 8 && frameQuality.darkPixelPercent > 98) {
    warnings.push("The captured image appears almost entirely black. This can happen when screen capture permission is missing or the selected region is blank.");
  } else if (
    frameQuality.avgLuminance < 18 &&
    frameQuality.darkPixelPercent > 90 &&
    frameQuality.contrast < 12
  ) {
    warnings.push("The captured image is very dark and low contrast. If this was not expected, check capture permission and the selected region.");
  }

  return {
    quality: {
      avgLuminance: frameQuality.avgLuminance,
      darkPixelPercent: frameQuality.darkPixelPercent,
      lowContrast: frameQuality.contrast < 12,
      warnings,
    },
    warnings,
  };
}

export function getVideoDuration(videoPath: string): number {
  try {
    const result = execFileSync(
      "ffprobe",
      ["-protocol_whitelist", "file", "-v", "quiet", "-show_entries", "format=duration", "-of", "csv=p=0", videoPath],
      { encoding: "utf-8" }
    ).trim();
    return Number.parseFloat(result);
  } catch {
    return 0;
  }
}

export function diagnoseRecordedVideo(videoPath: string): RecordedVideoDiagnosis {
  const duration = getVideoDuration(videoPath);
  const warnings: string[] = [];
  if (!Number.isFinite(duration) || duration <= 0) {
    return {
      duration: 0,
      sampledFrames: 0,
      warnings: ["Could not determine recording duration. The video may be invalid or incomplete."],
    };
  }

  const tempDir = mkdtempSync(join(tmpdir(), "vizr-record-check-"));
  try {
    const sampleTimes = duration < 0.5
      ? [0]
      : [0, duration / 2, Math.max(0, duration - 0.1)];
    for (let i = 0; i < sampleTimes.length; i++) {
      execFileSync(
        "ffmpeg",
        [
          "-protocol_whitelist", "file",
          "-ss",
          sampleTimes[i]!.toFixed(3),
          "-i",
          videoPath,
          "-frames:v",
          "1",
          join(tempDir, `sample_${String(i + 1).padStart(2, "0")}.png`),
          "-y",
        ],
        { stdio: "pipe" }
      );
    }

    const frameFiles = readdirSync(tempDir)
      .filter((file) => file.endsWith(".png"))
      .sort()
      .map((file) => join(tempDir, file));
    const quality = detectCaptureQuality(frameFiles, 1, frameFiles.length);
    return {
      duration,
      sampledFrames: frameFiles.length,
      quality,
      warnings: quality.warnings.filter((warning) => !warning.startsWith("No significant visual changes")),
    };
  } catch (error) {
    warnings.push(`Recording quality check failed: ${error instanceof Error ? error.message : String(error)}`);
    return { duration, sampledFrames: 0, warnings };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function evenlySpacedIndices(totalFrames: number, targetCount: number): number[] {
  if (totalFrames <= 0 || targetCount <= 0) return [];
  if (totalFrames <= targetCount) {
    return Array.from({ length: totalFrames }, (_, i) => i);
  }
  if (targetCount === 1) return [0];

  const last = totalFrames - 1;
  const indices = new Set<number>();
  for (let i = 0; i < targetCount; i++) {
    indices.add(Math.round((i * last) / (targetCount - 1)));
  }
  return [...indices].sort((a, b) => a - b);
}
