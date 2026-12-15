import { readFileSync, writeFileSync } from "fs";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { join, dirname } from "path";

export interface MotionVector {
  /** Horizontal displacement in pixels (positive = rightward) */
  dx: number;
  /** Vertical displacement in pixels (positive = downward) */
  dy: number;
  /** Motion angle in degrees (0=right, 90=down, 180=left, 270=up) */
  angle: number;
  /** Motion magnitude in pixels */
  magnitude: number;
  /** Human-readable direction description, e.g. "← leftward" */
  direction: string;
}

export interface DiffResult {
  /** Number of pixels that differ */
  changedPixels: number;
  /** Percentage of image that changed (0-100) */
  changePercent: number;
  /** Path to the diff image highlighting changes */
  diffImagePath: string;
  /** Width of compared images */
  width: number;
  /** Height of compared images */
  height: number;
  /** Computed motion direction between the two frames */
  motion: MotionVector;
}

/**
 * Describe a motion angle as a human-readable direction string.
 * Uses 8 cardinal/intercardinal directions in screen coordinates
 * (y-axis points downward).
 */
function describeDirection(angle: number, magnitude: number): string {
  if (magnitude < 2) return "stationary";
  const labels = ["→", "↘", "↓", "↙", "←", "↖", "↑", "↗"];
  const names = [
    "rightward", "lower-right", "downward", "lower-left",
    "leftward", "upper-left", "upward", "upper-right",
  ];
  const i = Math.round(angle / 45) % 8;
  return `${labels[i]} ${names[i]}`;
}

/**
 * Compute motion direction between two frames by analyzing luminance
 * shifts of changed pixels.
 *
 * For each pixel that changed significantly:
 * - If luminance decreased → content "left" this position (source region)
 * - If luminance increased → content "arrived" here (destination region)
 *
 * The vector from source centroid to destination centroid approximates
 * the dominant motion direction. Works for any angle, not just 4 directions.
 */
export function computeMotion(
  data1: Buffer,
  data2: Buffer,
  width: number,
  height: number,
  threshold: number = 0.1
): MotionVector {
  const tv = threshold * 255;
  let srcX = 0, srcY = 0, srcN = 0;
  let dstX = 0, dstY = 0, dstN = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;

      // Check if pixel changed significantly (any channel)
      const dr = Math.abs(data2[i]! - data1[i]!);
      const dg = Math.abs(data2[i + 1]! - data1[i + 1]!);
      const db = Math.abs(data2[i + 2]! - data1[i + 2]!);
      if (dr < tv && dg < tv && db < tv) continue;

      // Compute luminance for both frames
      const l1 = data1[i]! * 0.299 + data1[i + 1]! * 0.587 + data1[i + 2]! * 0.114;
      const l2 = data2[i]! * 0.299 + data2[i + 1]! * 0.587 + data2[i + 2]! * 0.114;
      const ld = l2 - l1;
      if (Math.abs(ld) < 10) continue; // noise floor

      if (ld < 0) {
        // Pixel got darker → content left this position
        srcX += x; srcY += y; srcN++;
      } else {
        // Pixel got brighter → content arrived here
        dstX += x; dstY += y; dstN++;
      }
    }
  }

  if (srcN === 0 || dstN === 0) {
    const desc = srcN === 0 && dstN === 0
      ? "no motion detected"
      : "indeterminate (fade/appear)";
    return { dx: 0, dy: 0, angle: 0, magnitude: 0, direction: desc };
  }

  const dx = dstX / dstN - srcX / srcN;
  const dy = dstY / dstN - srcY / srcN;
  const magnitude = Math.sqrt(dx * dx + dy * dy);
  let angle = Math.atan2(dy, dx) * (180 / Math.PI);
  if (angle < 0) angle += 360;

  return { dx, dy, angle, magnitude, direction: describeDirection(angle, magnitude) };
}

/**
 * Compare two PNG images pixel-by-pixel and generate a diff image.
 * Also computes the motion direction between frames.
 */
export function diffFrames(
  framePath1: string,
  framePath2: string,
  outputPath?: string,
  threshold: number = 0.1
): DiffResult {
  const img1 = PNG.sync.read(readFileSync(framePath1));
  const img2 = PNG.sync.read(readFileSync(framePath2));

  // Images must be the same size
  const width = Math.min(img1.width, img2.width);
  const height = Math.min(img1.height, img2.height);

  const diff = new PNG({ width, height });
  const totalPixels = width * height;

  const changedPixels = pixelmatch(
    img1.data,
    img2.data,
    diff.data,
    width,
    height,
    { threshold }
  );

  const changePercent = (changedPixels / totalPixels) * 100;

  const diffImagePath =
    outputPath || join(dirname(framePath1), `diff_${Date.now()}.png`);
  writeFileSync(diffImagePath, PNG.sync.write(diff));

  // Compute motion direction
  const motion = computeMotion(img1.data, img2.data, width, height, threshold);

  return {
    changedPixels,
    changePercent,
    diffImagePath,
    width,
    height,
    motion,
  };
}

/**
 * Analyze a sequence of frames and detect significant changes.
 * Returns pairs of (before, after) frames where changes exceed the threshold.
 */
export function detectChanges(
  framePaths: string[],
  diffOutputDir: string,
  changeThresholdPercent: number = 0.5,
  pixelThreshold: number = 0.1
): Array<{
  index: number;
  timestamp: number;
  beforeFrame: string;
  afterFrame: string;
  diff: DiffResult;
}> {
  const changes: Array<{
    index: number;
    timestamp: number;
    beforeFrame: string;
    afterFrame: string;
    diff: DiffResult;
  }> = [];

  for (let i = 1; i < framePaths.length; i++) {
    const diffPath = join(diffOutputDir, `diff_${String(i).padStart(5, "0")}.png`);
    const result = diffFrames(
      framePaths[i - 1]!,
      framePaths[i]!,
      diffPath,
      pixelThreshold
    );

    if (result.changePercent >= changeThresholdPercent) {
      changes.push({
        index: i,
        timestamp: i, // Will be multiplied by interval externally
        beforeFrame: framePaths[i - 1]!,
        afterFrame: framePaths[i]!,
        diff: result,
      });
    }
  }

  return changes;
}

// --- Frontend Visual Behavior Analysis ---

export interface AnimationSegment {
  startTime: number;
  endTime: number;
  duration: number;
  avgSpeed: number;
  direction: string;
  frameCount: number;
}

export interface JankEvent {
  time: number;
  changePercent: number;
  avgChangePercent: number;
  severity: "mild" | "moderate" | "severe";
}

export interface LayoutShift {
  time: number;
  changePercent: number;
}

export interface VisualBehaviorReport {
  animationSegments: AnimationSegment[];

  janks: JankEvent[];
  layoutShifts: LayoutShift[];
  hasFlicker: boolean;
}

/**
 * Analyze visual behavior from detected changes — focused on frontend concerns:
 * animation smoothness, jank detection, layout shifts, flicker.
 */
export function analyzeVisualBehavior(
  changes: Array<{ index: number; diff: DiffResult }>,
  totalFrames: number,
  sampleIntervalMs: number
): VisualBehaviorReport {
  const intervalSec = sampleIntervalMs / 1000;

  // 1. Identify animation segments (consecutive changes with gap < 3 frames)
  const segments: AnimationSegment[] = [];
  if (changes.length > 0) {
    let segStart = changes[0]!;
    let segChanges = [changes[0]!];

    for (let i = 1; i < changes.length; i++) {
      const gap = changes[i]!.index - changes[i - 1]!.index;
      if (gap <= 3) {
        segChanges.push(changes[i]!);
      } else {
        // Flush segment
        if (segChanges.length >= 2) {
          pushSegment(segments, segStart, segChanges, intervalSec);
        }
        segStart = changes[i]!;
        segChanges = [changes[i]!];
      }
    }
    if (segChanges.length >= 2) {
      pushSegment(segments, segStart, segChanges, intervalSec);
    }
  }

  // 3. Jank detection: frames where changePercent > 2x average
  const janks: JankEvent[] = [];
  if (changes.length >= 3) {
    const percents = changes.map((c) => c.diff.changePercent);
    const mean = percents.reduce((s, v) => s + v, 0) / percents.length;
    for (const c of changes) {
      const ratio = c.diff.changePercent / mean;
      if (ratio >= 2) {
        janks.push({
          time: c.index * intervalSec,
          changePercent: c.diff.changePercent,
          avgChangePercent: mean,
          severity: ratio >= 5 ? "severe" : ratio >= 3 ? "moderate" : "mild",
        });
      }
    }
  }

  // 4. Layout shifts: changes that occur after a quiet period (>= 5 frames of no change)
  const layoutShifts: LayoutShift[] = [];
  const changeIndices = new Set(changes.map((c) => c.index));
  for (const c of changes) {
    // Check if there was a quiet period before this change
    let quietFrames = 0;
    for (let j = c.index - 1; j >= Math.max(0, c.index - 10); j--) {
      if (!changeIndices.has(j)) quietFrames++;
      else break;
    }
    if (quietFrames >= 5) {
      layoutShifts.push({
        time: c.index * intervalSec,
        changePercent: c.diff.changePercent,
      });
    }
  }

  // 5. Flicker: small changes after the last animation segment ends
  let hasFlicker = false;
  if (segments.length > 0) {
    const lastSegEnd = segments[segments.length - 1]!.endTime;
    const flickerWindow = lastSegEnd + 0.5; // 0.5s after animation ends
    const postAnimChanges = changes.filter((c) => {
      const t = c.index * intervalSec;
      return t > lastSegEnd && t <= flickerWindow && c.diff.changePercent < 2;
    });
    hasFlicker = postAnimChanges.length >= 2;
  }

  return { animationSegments: segments, janks, layoutShifts, hasFlicker };
}

function pushSegment(
  segments: AnimationSegment[],
  segStart: { index: number; diff: DiffResult },
  segChanges: Array<{ index: number; diff: DiffResult }>,
  intervalSec: number
) {
  const last = segChanges[segChanges.length - 1]!;
  const startTime = segStart.index * intervalSec;
  const endTime = last.index * intervalSec;
  const totalMag = segChanges.reduce((s, c) => s + c.diff.motion.magnitude, 0);
  const avgSpeed = (totalMag / segChanges.length) / intervalSec;

  // Determine dominant direction
  const dirCounts = new Map<string, number>();
  for (const c of segChanges) {
    const d = c.diff.motion.direction;
    dirCounts.set(d, (dirCounts.get(d) || 0) + 1);
  }
  const direction = [...dirCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "mixed";

  segments.push({
    startTime,
    endTime,
    duration: Math.round((endTime - startTime) * 100) / 100,
    avgSpeed: Math.round(avgSpeed),
    direction,
    frameCount: segChanges.length,
  });
}
