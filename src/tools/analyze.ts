import { execFileSync } from "child_process";
import { join, basename } from "path";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "fs";
import { detectChanges, analyzeVisualBehavior } from "../analysis/diff.js";
import { createMosaic, createComparisonStrip } from "../analysis/mosaic.js";
import { detectCaptureQuality, getVideoDuration, type CaptureQuality } from "../analysis/videoQuality.js";
import {
  buildDiagnosticInterpretation,
  normalizeUserContext,
  type MotionPhaseSummary,
  type UserContext,
} from "../analysis/diagnostic.js";
import { buildSpatialDiagnostics, type SpatialDiagnostics } from "../analysis/spatial.js";
import { getDirStats, loadConfig } from "../config.js";
import { getStorageSummary, runAutoCleanup } from "./cleanup.js";
import { appendResultJson } from "./result.js";
import { writeDiagnosticHtmlReport } from "./reportHtml.js";
import { writeSemanticPrompt } from "./semanticPrompt.js";

export interface AnalyzeParams {
  /** Path to the video file to analyze */
  videoPath: string;
  /** User's natural-language goal, expected behavior, or suspected issue */
  context?: string;
  /** Expected correct behavior, if known */
  expectedBehavior?: string;
  /** Suspected problem, if known */
  suspectedIssue?: string;
  /** Area or moment the user wants the analysis to focus on */
  focusArea?: string;
  /** Summary extracted by the host AI from the current conversation */
  conversationSummary?: string;
  /** Frame sample interval in milliseconds (default: 100) */
  sampleInterval?: number;
  /** Pixel difference threshold 0-1 for detecting changes (default: 0.1) */
  diffThreshold?: number;
  /** Minimum change percentage to count as a "change" (default: 0.5) */
  changeThresholdPercent?: number;
  /** Maximum number of frames shown in the continuous storyboard timeline */
  maxStoryboardFrames?: number;
}

export interface AnalyzeResponse {
  success: boolean;
  message: string;
  /** Directory containing extracted frames */
  framesDir?: string;
  /** Paths to the timeline mosaic pages */
  mosaicPaths?: string[];
  /** Paths to the continuous storyboard mosaic pages */
  storyboardPaths?: string[];
  /** Paths to the key-change mosaic pages */
  keyChangeMosaicPaths?: string[];
  /** Paths to before/after/diff comparison strips */
  comparisonPaths?: string[];
  /** Paths to annotated spatial diagnostic images */
  spatialAnnotationPaths?: string[];
  /** Number of detected changes */
  changesDetected?: number;
  /** Warnings detected during analysis */
  warnings?: string[];
  /** Human-readable process phases inferred from visual changes */
  phaseSummary?: string[];
  /** Total frames extracted */
  totalFrames?: number;
  /** Video duration in seconds */
  duration?: number;
  /** Path to the analysis report */
  reportPath?: string;
  /** Path to the short human-readable summary */
  summaryPath?: string;
  /** Path to a short preview video around the most relevant visual activity */
  previewPath?: string;
  /** Path to the browser-openable visual diagnosis report */
  reportHtmlPath?: string;
  /** Path to the prompt that asks the host multimodal model to label semantic candidates */
  semanticPromptPath?: string;
  /** Path to machine-readable analysis metadata */
  metadataPath?: string;
  /** Stable session id for follow-up refinement */
  sessionId?: string;
  /** Whether more user goal/context is needed before final diagnosis */
  needsUserContext?: boolean;
  /** Spatial region, jump, and alignment measurements */
  spatialDiagnostics?: SpatialDiagnostics;
  /** Machine-readable result summary */
  result?: Record<string, unknown>;
}

export type DetectedChange = ReturnType<typeof detectChanges>[number];

export interface StoryboardFrame {
  index: number;
  timestamp: number;
  framePath: string;
}

export interface VisualPhase {
  startTime: number;
  endTime: number;
  label: string;
  detail: string;
}

function hasFFmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

function extractFrames(
  videoPath: string,
  outputDir: string,
  intervalMs: number
): number {
  const fps = 1000 / intervalMs;
  execFileSync(
    "ffmpeg",
    ["-protocol_whitelist", "file", "-i", videoPath, "-vf", `fps=${fps}`, join(outputDir, "frame_%05d.png"), "-y"],
    { stdio: "pipe" }
  );
  return readdirSync(outputDir).filter((f) => f.startsWith("frame_")).length;
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function safeName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "video";
}

export function evenlySpacedIndices(totalFrames: number, targetCount: number): number[] {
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

export function selectStoryboardFrames(
  frameFiles: string[],
  changes: DetectedChange[],
  sampleInterval: number,
  maxFrames: number
): StoryboardFrame[] {
  const totalFrames = frameFiles.length;
  if (totalFrames === 0) return [];

  const limit = Math.max(2, Math.min(maxFrames, totalFrames));
  const indices = new Set<number>();

  if (totalFrames <= limit) {
    for (let i = 0; i < totalFrames; i++) indices.add(i);
  } else {
    const contextBudget = Math.min(Math.floor(limit * 0.45), 36);
    const baseBudget = Math.max(2, limit - contextBudget);

    for (const i of evenlySpacedIndices(totalFrames, baseBudget)) {
      indices.add(i);
    }

    const topChanges = [...changes]
      .sort((a, b) => b.diff.changePercent - a.diff.changePercent)
      .slice(0, Math.max(1, Math.floor(contextBudget / 3)));

    for (const change of topChanges) {
      indices.add(Math.max(0, change.index - 1));
      indices.add(change.index);
      indices.add(Math.min(totalFrames - 1, change.index + 1));
    }

    if (indices.size < limit) {
      for (const i of evenlySpacedIndices(totalFrames, limit)) {
        indices.add(i);
      }
    }
  }

  if (indices.size > limit) {
    const sorted = [...indices].sort((a, b) => a - b);
    const reduced = evenlySpacedIndices(sorted.length, limit).map((i) => sorted[i]!);
    indices.clear();
    for (const i of reduced) indices.add(i);
  }

  return [...indices]
    .sort((a, b) => a - b)
    .map((index) => ({
      index,
      timestamp: (index * sampleInterval) / 1000,
      framePath: frameFiles[index]!,
    }));
}

function dominantDirection(changes: DetectedChange[]): string {
  const counts = new Map<string, number>();
  for (const change of changes) {
    const direction = change.diff.motion.direction;
    counts.set(direction, (counts.get(direction) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "mixed";
}

function describeIntensity(avgChangePercent: number): string {
  if (avgChangePercent >= 20) return "Large visual jump";
  if (avgChangePercent >= 5) return "Major transition";
  if (avgChangePercent >= 1) return "Visible movement";
  return "Subtle change";
}

export function buildVisualPhases(
  changes: DetectedChange[],
  totalFrames: number,
  sampleInterval: number,
  duration: number
): VisualPhase[] {
  if (totalFrames === 0) return [];
  const intervalSec = sampleInterval / 1000;

  if (changes.length === 0) {
    return [{
      startTime: 0,
      endTime: duration,
      label: "Stable scene",
      detail: "No significant frame-to-frame visual changes were detected.",
    }];
  }

  const segments: DetectedChange[][] = [];
  let current: DetectedChange[] = [changes[0]!];
  for (let i = 1; i < changes.length; i++) {
    const previous = changes[i - 1]!;
    const change = changes[i]!;
    if (change.index - previous.index <= 3) {
      current.push(change);
    } else {
      segments.push(current);
      current = [change];
    }
  }
  segments.push(current);

  const phases: VisualPhase[] = [];
  let cursorFrame = 0;

  for (const segment of segments) {
    const first = segment[0]!;
    const last = segment[segment.length - 1]!;
    const transitionStartFrame = Math.max(0, first.index - 1);
    const transitionEndFrame = last.index;

    if (transitionStartFrame > cursorFrame) {
      phases.push({
        startTime: cursorFrame * intervalSec,
        endTime: transitionStartFrame * intervalSec,
        label: "Stable scene",
        detail: "The captured region stays visually steady.",
      });
    }

    const avgChange = segment.reduce((sum, change) => sum + change.diff.changePercent, 0) / segment.length;
    const avgMagnitude = segment.reduce((sum, change) => sum + change.diff.motion.magnitude, 0) / segment.length;
    const avgSpeed = avgMagnitude / intervalSec;
    const direction = dominantDirection(segment);
    const label = describeIntensity(avgChange);

    phases.push({
      startTime: transitionStartFrame * intervalSec,
      endTime: transitionEndFrame * intervalSec,
      label,
      detail: `${segment.length} sampled change frame${segment.length === 1 ? "" : "s"}; dominant motion ${direction}; average changed area ${avgChange.toFixed(1)}%; estimated speed ${avgSpeed.toFixed(0)} px/s.`,
    });

    cursorFrame = transitionEndFrame + 1;
  }

  if (cursorFrame < totalFrames - 1) {
    phases.push({
      startTime: cursorFrame * intervalSec,
      endTime: Math.min(duration, (totalFrames - 1) * intervalSec),
      label: "Stable scene",
      detail: "The captured region settles with no further significant changes.",
    });
  }

  if (phases.length <= 16) return phases;

  return [
    ...phases.slice(0, 7),
    {
      startTime: phases[7]!.startTime,
      endTime: phases[phases.length - 8]!.endTime,
      label: "Additional activity",
      detail: `${phases.length - 14} intermediate phases were omitted from the summary; inspect the storyboard for the full sequence.`,
    },
    ...phases.slice(-7),
  ];
}

function formatPhase(phase: VisualPhase): string {
  return `- ${phase.startTime.toFixed(1)}-${phase.endTime.toFixed(1)}s: ${phase.label}. ${phase.detail}`;
}

function buildPreviewWindow(
  changes: DetectedChange[],
  duration: number,
  sampleInterval: number
): { start: number; duration: number } {
  if (duration <= 0) return { start: 0, duration: 0 };
  if (changes.length === 0) {
    return { start: 0, duration: Math.min(3, duration) };
  }

  const intervalSec = sampleInterval / 1000;
  const firstTime = changes[0]!.index * intervalSec;
  const lastTime = changes[changes.length - 1]!.index * intervalSec;
  const span = lastTime - firstTime;

  if (span <= 4) {
    const start = Math.max(0, firstTime - 0.5);
    const end = Math.min(duration, lastTime + 0.75);
    return { start, duration: Math.max(0.5, end - start) };
  }

  const topChange = [...changes].sort((a, b) => b.diff.changePercent - a.diff.changePercent)[0]!;
  const center = topChange.index * intervalSec;
  const start = Math.max(0, center - 1);
  const end = Math.min(duration, center + 2);
  return { start, duration: Math.max(0.5, end - start) };
}

function createPreviewVideo(
  videoPath: string,
  outputPath: string,
  changes: DetectedChange[],
  duration: number,
  sampleInterval: number
): string | null {
  const window = buildPreviewWindow(changes, duration, sampleInterval);
  if (window.duration <= 0) return null;

  execFileSync(
    "ffmpeg",
    [
      "-protocol_whitelist", "file",
      "-ss",
      window.start.toFixed(3),
      "-i",
      videoPath,
      "-t",
      window.duration.toFixed(3),
      "-vf",
      "scale='min(960,iw)':-2",
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      outputPath,
      "-y",
    ],
    { stdio: "pipe" }
  );

  return outputPath;
}

function buildRecommendationLines(
  warnings: string[],
  changesDetected: number,
  previewPath: string | null
): string[] {
  const lines: string[] = [];
  if (warnings.length > 0) {
    lines.push("Review warnings first; they may explain bad or low-information capture output.");
  }
  lines.push("Read the continuous storyboard before inspecting individual diffs.");
  if (previewPath) {
    lines.push("Watch the preview video for motion timing; use mosaics for spatial details.");
  }
  if (changesDetected > 0) {
    lines.push("Use key-change mosaics and comparison strips to inspect the largest visual changes.");
  }
  return lines;
}

function buildFrontendDiagnosisLines(
  visualBehavior: ReturnType<typeof analyzeVisualBehavior>,
  warnings: string[],
  changesDetected: number
): string[] {
  const lines: string[] = [];

  if (warnings.length > 0) {
    lines.push("Capture warnings are present; validate the recording quality before diagnosing frontend behavior.");
  }
  if (changesDetected === 0) {
    lines.push("The captured region appears static at the selected sampling rate.");
  }
  if (visualBehavior.animationSegments.length > 0) {
    const longest = [...visualBehavior.animationSegments].sort((a, b) => b.duration - a.duration)[0]!;
    lines.push(`Primary animation segment: ${longest.startTime.toFixed(1)}-${longest.endTime.toFixed(1)}s, ${longest.direction}, ${longest.avgSpeed} px/s.`);
  } else {
    lines.push("No continuous animation segment was detected; any changes are isolated or below the continuity threshold.");
  }
  if (visualBehavior.layoutShifts.length > 0) {
    lines.push(`${visualBehavior.layoutShifts.length} layout-shift-like event(s) were detected after quiet periods.`);
  }
  if (visualBehavior.janks.length > 0) {
    lines.push(`${visualBehavior.janks.length} pixel-change spike(s) were detected; compare the surrounding frames in the storyboard and diff strips.`);
  }
  if (visualBehavior.hasFlicker) {
    lines.push("Post-animation flicker candidate; inspect the last animation segment and any residual changes afterward.");
  }

  return lines;
}

export async function handleAnalyze(
  params: AnalyzeParams
): Promise<AnalyzeResponse> {
  const {
    videoPath,
    context,
    expectedBehavior,
    suspectedIssue,
    focusArea,
    conversationSummary,
    sampleInterval = loadConfig().sampleInterval,
    diffThreshold = 0.1,
    changeThresholdPercent = 0.5,
    maxStoryboardFrames = 72,
  } = params;
  const userContext: UserContext = normalizeUserContext({
    context,
    expectedBehavior,
    suspectedIssue,
    focusArea,
    conversationSummary,
  });

  if (!Number.isFinite(sampleInterval) || sampleInterval < 16 || sampleInterval > 10000) {
    return {
      success: false,
      message: "sampleInterval must be between 16 and 10000 milliseconds.",
    };
  }
  if (!Number.isFinite(diffThreshold) || diffThreshold < 0 || diffThreshold > 1) {
    return {
      success: false,
      message: "diffThreshold must be between 0 and 1.",
    };
  }
  if (
    !Number.isFinite(changeThresholdPercent) ||
    changeThresholdPercent < 0 ||
    changeThresholdPercent > 100
  ) {
    return {
      success: false,
      message: "changeThresholdPercent must be between 0 and 100.",
    };
  }
  if (!Number.isFinite(maxStoryboardFrames) || maxStoryboardFrames < 2 || maxStoryboardFrames > 300) {
    return {
      success: false,
      message: "maxStoryboardFrames must be between 2 and 300.",
    };
  }

  if (!existsSync(videoPath)) {
    return { success: false, message: `Video file not found: ${videoPath}` };
  }

  if (!hasFFmpeg()) {
    return {
      success: false,
      message:
        "ffmpeg is required for video analysis but was not found. Please install ffmpeg: https://ffmpeg.org/download.html",
    };
  }

  // Create output directories
  const config = loadConfig();
  const videoName = safeName(basename(videoPath).replace(/\.[^.]+$/, ""));
  const artifactRoot = config.artifactDir;
  const framesDir = join(artifactRoot, `${videoName}_${timestamp()}_analysis`);
  const sessionId = basename(framesDir);
  const diffDir = join(framesDir, "diffs");
  const comparisonsDir = join(framesDir, "comparisons");
  const spatialDir = join(framesDir, "spatial");

  mkdirSync(artifactRoot, { recursive: true });
  mkdirSync(framesDir, { recursive: true });
  mkdirSync(diffDir, { recursive: true });
  mkdirSync(comparisonsDir, { recursive: true });
  mkdirSync(spatialDir, { recursive: true });

  // Get video info
  const duration = getVideoDuration(videoPath);
  if (duration === 0) {
    return {
      success: false,
      message: "Could not determine video duration. Is this a valid video file?",
    };
  }

  // Extract frames
  const totalFrames = extractFrames(videoPath, framesDir, sampleInterval);
  if (totalFrames === 0) {
    return { success: false, message: "No frames extracted from video." };
  }

  const frameFiles = readdirSync(framesDir)
    .filter((f) => f.startsWith("frame_") && f.endsWith(".png"))
    .sort()
    .map((f) => join(framesDir, f));

  // Detect pixel-level changes between frames
  const changes = detectChanges(
    frameFiles,
    diffDir,
    changeThresholdPercent,
    diffThreshold
  );
  const captureQuality = detectCaptureQuality(frameFiles, changes.length, totalFrames);
  const warnings = [...captureQuality.warnings];

  const storyboardFrames = selectStoryboardFrames(
    frameFiles,
    changes,
    sampleInterval,
    Math.floor(maxStoryboardFrames)
  );
  const storyboardPaths = (
    await createMosaic(
      storyboardFrames.map((f) => f.framePath),
      join(framesDir, "storyboard_mosaic.png"),
      {
        timestamps: storyboardFrames.map((f) => f.timestamp),
        thumbWidth: 480,
        columns: 4,
        maxRows: 5,
      }
    )
  ).paths;

  // Create before/after/diff comparison strips for each change
  const comparisonPaths: string[] = [];
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]!;
    const stripPath = join(
      comparisonsDir,
      `change_${String(i + 1).padStart(3, "0")}.png`
    );
    await createComparisonStrip(
      change.beforeFrame,
      change.afterFrame,
      change.diff.diffImagePath,
      stripPath
    );
    comparisonPaths.push(stripPath);
  }
  const spatialDiagnostics = await buildSpatialDiagnostics(
    changes,
    spatialDir,
    sampleInterval,
    { pixelThreshold: diffThreshold }
  );

  // Select key frames for mosaic: first frame + each change's after frame + last frame
  const keyFrameSet = new Set<number>();
  keyFrameSet.add(0); // first frame
  keyFrameSet.add(frameFiles.length - 1); // last frame
  for (const c of changes) {
    keyFrameSet.add(c.index); // after frame of each change
  }
  const keyFrameIndices = [...keyFrameSet].sort((a, b) => a - b);
  const keyFramePaths = keyFrameIndices.map((i) => frameFiles[i]!);
  const keyFrameTimestamps = keyFrameIndices.map((i) => (i * sampleInterval) / 1000);

  // Create timeline mosaic from key frames (auto-paginates if needed)
  const keyChangeMosaicBasePath = join(framesDir, "key_changes_mosaic.png");
  const keyChangeMosaicResult = await createMosaic(keyFramePaths, keyChangeMosaicBasePath, {
    timestamps: keyFrameTimestamps,
  });
  const keyChangeMosaicPaths = keyChangeMosaicResult.paths;
  const visualPhases = buildVisualPhases(changes, totalFrames, sampleInterval, duration);
  const phaseSummary = visualPhases.map(formatPhase);
  const previewOutputPath = join(framesDir, "preview.mp4");
  let previewPath: string | null = null;
  try {
    previewPath = createPreviewVideo(
      videoPath,
      previewOutputPath,
      changes,
      duration,
      sampleInterval
    );
  } catch (error) {
    warnings.push(`Preview video could not be generated: ${error instanceof Error ? error.message : String(error)}`);
  }
  const summaryPath = join(framesDir, "summary.md");
  const reportHtmlPath = join(framesDir, "report.html");
  const semanticPromptPath = join(framesDir, "semantic_prompt.md");

  // Generate analysis report
  const report = [
    `# Vizr Frame Analysis Report`,
    ``,
    `| Property | Value |`,
    `|----------|-------|`,
    `| Video | ${videoPath} |`,
    `| Duration | ${duration.toFixed(2)}s |`,
    `| Sample interval | ${sampleInterval}ms |`,
    `| Frames extracted | ${totalFrames} |`,
    `| Storyboard frames | ${storyboardFrames.length} |`,
    `| Changes detected | ${changes.length} |`,
    `| Average luminance | ${captureQuality.avgLuminance.toFixed(1)} / 255 |`,
    `| Dark pixels | ${captureQuality.darkPixelPercent.toFixed(1)}% |`,
    ``,
    ...(warnings.length > 0 ? [
      `## Warnings`,
      ``,
      ...warnings.map((warning) => `- ${warning}`),
      ``,
    ] : []),
    `## Process Summary`,
    ``,
    ...phaseSummary,
    ``,
    `## Preview`,
    ``,
    previewPath ? `Preview video: ${previewPath}` : `Preview video was not generated.`,
    ``,
    `## Continuous Storyboard (${storyboardPaths.length} page${storyboardPaths.length > 1 ? "s" : ""}, ${storyboardFrames.length} frames)`,
    ``,
    ...storyboardPaths.map((p, i) =>
      storyboardPaths.length > 1
        ? `![Storyboard page ${i + 1}](${p})`
        : `![Storyboard](${p})`
    ),
    ``,
    `## Key Changes Mosaic (${keyChangeMosaicPaths.length} page${keyChangeMosaicPaths.length > 1 ? "s" : ""}, ${keyFramePaths.length} key frames)`,
    ``,
    ...keyChangeMosaicPaths.map((p, i) =>
      keyChangeMosaicPaths.length > 1
        ? `![Key changes page ${i + 1}](${p})`
        : `![Key changes](${p})`
    ),
    ``,
    `## Detected Changes`,
    ``,
    ...changes.map((c, i) => {
      const timeMs = c.index * sampleInterval;
      const timeSec = (timeMs / 1000).toFixed(2);
      const m = c.diff.motion;
      const speed = m.magnitude / (sampleInterval / 1000);
      return [
        `### Change ${i + 1} — ${timeSec}s`,
        ``,
        `- **Changed pixels**: ${c.diff.changedPixels.toLocaleString()} (${c.diff.changePercent.toFixed(2)}%)`,
        `- **Motion**: ${m.direction} (angle: ${m.angle.toFixed(1)}°, magnitude: ${m.magnitude.toFixed(1)} px/frame, speed: ${speed.toFixed(0)} px/s)`,
        `- **Before**: ${c.beforeFrame}`,
        `- **After**: ${c.afterFrame}`,
        `- **Diff**: ${c.diff.diffImagePath}`,
        `- **Comparison**: ${comparisonPaths[i]}`,
        ``,
        `![Change ${i + 1}](${comparisonPaths[i]})`,
        ``,
      ].join("\n");
    }),
    `## All Frames`,
    ``,
    ...frameFiles.map((f, i) => {
      const timeMs = i * sampleInterval;
      const timeSec = (timeMs / 1000).toFixed(2);
      return `- **[${timeSec}s]** ${f}`;
    }),
  ].join("\n");

  const reportPath = join(framesDir, "analysis.md");
  writeFileSync(reportPath, report, "utf-8");

  // Build motion timeline: group consecutive changes by similar direction
  const motionTimeline: MotionPhaseSummary[] = [];
  let overallPattern = "";

  if (changes.length > 0) {
    // Group consecutive changes with same 8-direction label
    let phaseStart = changes[0]!;
    let phaseDx = 0, phaseDy = 0, phaseMag = 0, phaseN = 0;
    let currentDir = phaseStart.diff.motion.direction;

    const flushPhase = (endChange: typeof changes[0]) => {
      if (phaseN === 0) return;
      const startMs = phaseStart.index * sampleInterval;
      const endMs = endChange!.index * sampleInterval;
      const avgMag = phaseMag / phaseN;
      let avgAngle = Math.atan2(phaseDy / phaseN, phaseDx / phaseN) * (180 / Math.PI);
      if (avgAngle < 0) avgAngle += 360;
      motionTimeline.push({
        startTime: startMs / 1000,
        endTime: endMs / 1000,
        direction: currentDir,
        avgAngle,
        avgSpeed: avgMag / (sampleInterval / 1000),
        changeCount: phaseN,
      });
    };

    for (let i = 0; i < changes.length; i++) {
      const c = changes[i]!;
      const m = c.diff.motion;
      if (m.magnitude < 2) continue;

      if (m.direction !== currentDir && phaseN > 0) {
        flushPhase(changes[i - 1] || c);
        phaseStart = c;
        phaseDx = 0; phaseDy = 0; phaseMag = 0; phaseN = 0;
        currentDir = m.direction;
      }
      phaseDx += m.dx; phaseDy += m.dy; phaseMag += m.magnitude; phaseN++;
    }
    if (phaseN > 0) flushPhase(changes[changes.length - 1]!);

    // Determine overall pattern from phase directions
    const dirSet = new Set(motionTimeline.map((p) => p.direction));
    const totalMag = motionTimeline.reduce((s, p) => s + p.avgSpeed * p.changeCount, 0);
    const totalN = motionTimeline.reduce((s, p) => s + p.changeCount, 0);
    const avgSpeed = totalN > 0 ? totalMag / totalN : 0;

    if (motionTimeline.length <= 2) {
      overallPattern = `Dominant motion: ${motionTimeline[0]?.direction || "none"} (avg speed: ${avgSpeed.toFixed(0)} px/s)`;
    } else if (dirSet.size <= 2) {
      // Two alternating directions = oscillation
      const dirs = [...dirSet];
      overallPattern = `Overall pattern: oscillation between ${dirs.join(" and ")} (avg speed: ${avgSpeed.toFixed(0)} px/s)`;
    } else {
      overallPattern = `Overall pattern: multi-directional movement across ${dirSet.size} directions (avg speed: ${avgSpeed.toFixed(0)} px/s)`;
    }
  }

  // Analyze visual behavior (frontend-focused metrics)
  const visualBehavior = analyzeVisualBehavior(changes, totalFrames, sampleInterval);

  // Build summary message for the AI
  const timelineLines = motionTimeline.map((p) =>
    `- ${p.startTime.toFixed(1)}-${p.endTime.toFixed(1)}s: ${p.direction} (angle: ${p.avgAngle.toFixed(0)}°, speed: ${p.avgSpeed.toFixed(0)} px/s)`
  );

  // Build visual behavior section
  const behaviorLines: string[] = [];
  behaviorLines.push(`Visual behavior analysis:`);

  // Animation segments
  if (visualBehavior.animationSegments.length > 0) {
    for (const seg of visualBehavior.animationSegments) {
      behaviorLines.push(
        `- Animation: ${seg.startTime.toFixed(1)}s-${seg.endTime.toFixed(1)}s (${seg.duration}s, ${seg.direction}, ${seg.avgSpeed} px/s, ${seg.frameCount} frames)`
      );
    }
  } else {
    behaviorLines.push(`- No continuous animation detected`);
  }

  behaviorLines.push("Inspect original frames with video_inspect to verify timing. Pixel spikes alone cannot prove dropped frames.");
  // Jank events
  if (visualBehavior.janks.length > 0) {
    for (const j of visualBehavior.janks) {
      const ratio = (j.changePercent / j.avgChangePercent).toFixed(1);
      behaviorLines.push(
        `- Pixel-change spike at ${j.time.toFixed(1)}s: change rate ${ratio}x above average (${j.severity})`
      );
    }
  } else {
    behaviorLines.push(`- No large pixel-change spikes in sampled frames`);
  }

  // Layout shifts
  if (visualBehavior.layoutShifts.length > 0) {
    for (const ls of visualBehavior.layoutShifts) {
      behaviorLines.push(
        `- Layout shift at ${ls.time.toFixed(1)}s: ${ls.changePercent.toFixed(1)}% of pixels changed after quiet period`
      );
    }
  } else {
    behaviorLines.push(`- No layout shifts detected`);
  }

  // Flicker
  behaviorLines.push(
    visualBehavior.hasFlicker
      ? `- Post-animation flicker detected (residual jitter after animation ends)`
      : `- No post-animation flicker`
  );

  const frontendDiagnosisLines = buildFrontendDiagnosisLines(
    visualBehavior,
    warnings,
    changes.length
  );
  const recommendationLines = buildRecommendationLines(warnings, changes.length, previewPath);
  const { objectiveObservation, targetedAnalysis } = buildDiagnosticInterpretation({
    userContext,
    warnings,
    changesDetected: changes.length,
    totalFrames,
    duration,
    sampleInterval,
    phaseSummary,
    motionTimeline,
    visualBehavior,
    previewPath,
    storyboardPaths,
    keyChangeMosaicPaths,
    comparisonPaths,
    spatialDiagnostics,
  });
  const summaryDoc = [
    `# Vizr Analysis Summary`,
    ``,
    `## Session`,
    ``,
    `- Session id: ${sessionId}`,
    `- Artifact directory: ${framesDir}`,
    ``,
    `## User Context`,
    ``,
    userContext.context ? `- Context: ${userContext.context}` : `- Context: not provided`,
    userContext.expectedBehavior ? `- Expected behavior: ${userContext.expectedBehavior}` : `- Expected behavior: not provided`,
    userContext.suspectedIssue ? `- Suspected issue: ${userContext.suspectedIssue}` : `- Suspected issue: not provided`,
    userContext.focusArea ? `- Focus area: ${userContext.focusArea}` : `- Focus area: not provided`,
    userContext.conversationSummary ? `- Conversation summary: ${userContext.conversationSummary}` : `- Conversation summary: not provided`,
    ``,
    `## Objective Observation`,
    ``,
    objectiveObservation.headline,
    ...objectiveObservation.facts.map((line) => `- ${line}`),
    ``,
    `## Targeted Analysis`,
    ``,
    `- Needs user context: ${targetedAnalysis.needsUserContext ? "yes" : "no"}`,
    `- Inferred objective(s): ${targetedAnalysis.inferredObjectives.join(", ")}`,
    `- Confidence: ${targetedAnalysis.confidence}`,
    ``,
    `### Analysis Plan`,
    ``,
    ...targetedAnalysis.analysisPlan.map((line) => `- ${line}`),
    ``,
    `### Findings`,
    ``,
    ...targetedAnalysis.findings.map((line) => `- ${line}`),
    ``,
    targetedAnalysis.suggestedQuestion ? `Suggested question: ${targetedAnalysis.suggestedQuestion}` : "",
    `Confirmation prompt: ${targetedAnalysis.confirmationPrompt}`,
    ``,
    `## What Happened`,
    ``,
    `Analyzed ${duration.toFixed(1)}s video with ${totalFrames} sampled frames at ${sampleInterval}ms intervals.`,
    changes.length > 0
      ? `Detected ${changes.length} significant visual change(s).`
      : `Detected no significant visual changes.`,
    overallPattern || "",
    ``,
    ...(warnings.length > 0 ? [
      `## Warnings`,
      ``,
      ...warnings.map((warning) => `- ${warning}`),
      ``,
    ] : []),
    `## Process`,
    ``,
    ...phaseSummary,
    ``,
    `## Visual Behavior`,
    ``,
    ...behaviorLines.map((line) => line.startsWith("- ") ? line : `### ${line}`),
    ``,
    `## Spatial Diagnostics`,
    ``,
    ...spatialDiagnostics.summaryLines.map((line) => `- ${line}`),
    ...(spatialDiagnostics.localJumpEvents.length > 0 ? [
      ``,
      `### Local Jump Candidates`,
      ``,
      ...spatialDiagnostics.localJumpEvents.map((event) => `- ${event.summary}`),
    ] : []),
    ``,
    `## Frontend Diagnosis`,
    ``,
    ...frontendDiagnosisLines.map((line) => `- ${line}`),
    ``,
    `## Recommended Reading Order`,
    ``,
    ...recommendationLines.map((line) => `- ${line}`),
    ``,
    `## Key Files`,
    ``,
    previewPath ? `- Preview video: ${previewPath}` : `- Preview video: not generated`,
    `- Browser report: ${reportHtmlPath}`,
    `- Semantic prompt: ${semanticPromptPath}`,
    spatialDiagnostics.annotatedPaths.length > 0 ? `- Spatial annotations: ${spatialDir}` : `- Spatial annotations: none generated`,
    ...(storyboardPaths.length === 1
      ? [`- Continuous storyboard: ${storyboardPaths[0]}`]
      : storyboardPaths.map((p, i) => `- Continuous storyboard page ${i + 1}: ${p}`)),
    ...(keyChangeMosaicPaths.length === 1
      ? [`- Key changes mosaic: ${keyChangeMosaicPaths[0]}`]
      : keyChangeMosaicPaths.map((p, i) => `- Key changes mosaic page ${i + 1}: ${p}`)),
    `- Full report: ${reportPath}`,
    `- Frames directory: ${framesDir}`,
  ].join("\n");
  writeFileSync(summaryPath, summaryDoc, "utf-8");

  let autoCleanupMessage: string | null = null;
  try {
    autoCleanupMessage = await runAutoCleanup([framesDir]);
  } catch (error) {
    warnings.push(`Auto-clean failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const metadataPath = join(framesDir, "metadata.json");
  const resultJson: Record<string, unknown> = {
    kind: "analyze",
    success: true,
    sessionId,
    videoPath,
    artifactDir: framesDir,
    metadataPath,
    summaryPath,
    reportPath,
    reportHtmlPath,
    semanticPromptPath,
    previewPath: previewPath || null,
    storyboardPaths,
    keyChangeMosaicPaths,
    comparisonPaths,
    spatialAnnotationPaths: spatialDiagnostics.annotatedPaths,
    spatialDir,
    warnings,
    changesDetected: changes.length,
    totalFrames,
    duration,
    sampleInterval,
    diffThreshold,
    changeThresholdPercent,
    maxStoryboardFrames: Math.floor(maxStoryboardFrames),
    userContext,
    needsUserContext: targetedAnalysis.needsUserContext,
    suggestedQuestion: targetedAnalysis.suggestedQuestion || null,
    nextAction: targetedAnalysis.nextAction,
    objectiveObservation,
    targetedAnalysis,
    spatialDiagnostics,
    phaseSummary,
    motionTimeline,
    visualBehavior,
    frontendDiagnosis: frontendDiagnosisLines,
    captureQuality: {
      avgLuminance: captureQuality.avgLuminance,
      darkPixelPercent: captureQuality.darkPixelPercent,
      lowContrast: captureQuality.lowContrast,
    },
    autoCleanupMessage,
    generatedAt: new Date().toISOString(),
  };
  writeSemanticPrompt(resultJson, semanticPromptPath);
  writeDiagnosticHtmlReport(resultJson, reportHtmlPath);
  writeFileSync(metadataPath, JSON.stringify(resultJson, null, 2), "utf-8");

  const summary = [
    `Analyzed ${duration.toFixed(1)}s video → ${totalFrames} frames (${sampleInterval}ms interval)`,
    `Detected ${changes.length} significant change(s).`,
    overallPattern || "",
    ``,
    ...(warnings.length > 0 ? [
      `Warnings:`,
      ...warnings.map((warning) => `- ${warning}`),
      ``,
    ] : []),
    ...(phaseSummary.length > 0 ? [
      `Process summary:`,
      ...phaseSummary,
      ``,
    ] : []),
    ...(timelineLines.length > 0 ? [
      `Motion timeline:`,
      ...timelineLines,
      ``,
    ] : []),
    ...behaviorLines,
    ``,
    `Spatial diagnostics:`,
    ...spatialDiagnostics.summaryLines.map((line) => `- ${line}`),
    ...(spatialDiagnostics.localJumpEvents.length > 0
      ? spatialDiagnostics.localJumpEvents.slice(0, 5).map((event) => `- Local jump candidate: ${event.summary}`)
      : []),
    ``,
    `Frontend diagnosis:`,
    ...frontendDiagnosisLines.map((line) => `- ${line}`),
    ``,
    `Key files:`,
    previewPath ? `- Preview video: ${previewPath}` : "",
    `- Summary: ${summaryPath}`,
    `- Browser report: ${reportHtmlPath}`,
    `- Semantic prompt: ${semanticPromptPath}`,
    ...(storyboardPaths.length === 1
      ? [`- Continuous storyboard: ${storyboardPaths[0]}`]
      : storyboardPaths.map((p, i) => `- Continuous storyboard page ${i + 1}: ${p}`)),
    ...(keyChangeMosaicPaths.length === 1
      ? [`- Key changes mosaic: ${keyChangeMosaicPaths[0]}`]
      : keyChangeMosaicPaths.map((p, i) => `- Key changes mosaic page ${i + 1}: ${p}`)),
    `- Analysis report: ${reportPath}`,
    `- Frames directory: ${framesDir}`,
    spatialDiagnostics.annotatedPaths.length > 0 ? `- Spatial annotations: ${spatialDir}` : "",
    `- Session id: ${sessionId}`,
    changes.length > 0
      ? `- Comparison strips: ${comparisonsDir}/ (${comparisonPaths.length} files)`
      : "",
    ``,
    `Context status: ${targetedAnalysis.needsUserContext ? "needs user goal before final diagnosis" : "ready for user confirmation"}`,
    targetedAnalysis.suggestedQuestion ? `Suggested question: ${targetedAnalysis.suggestedQuestion}` : "",
    `Current finding: ${targetedAnalysis.findings[0] || objectiveObservation.headline}`,
    `Next action: ${targetedAnalysis.nextAction}`,
    ``,
    `To understand what happened, read the continuous storyboard image${storyboardPaths.length > 1 ? "s in order (page 1, 2, ...)" : ""} first.`,
    changes.length > 0
      ? `Then inspect the key changes mosaic and comparison strip images in ${comparisonsDir}/.`
      : "",
    ``,
    autoCleanupMessage ? autoCleanupMessage : "",
    `This analysis generated ${getDirStats(framesDir, true).fileCount} files (${getDirStats(framesDir, true).totalMB} MB).`,
    getStorageSummary(),
  ]
    .filter(Boolean)
    .join("\n");

  const messageWithJson = appendResultJson(summary, resultJson);

  return {
    success: true,
    message: messageWithJson,
    framesDir,
    mosaicPaths: storyboardPaths,
    storyboardPaths,
    keyChangeMosaicPaths,
    comparisonPaths,
    spatialAnnotationPaths: spatialDiagnostics.annotatedPaths,
    changesDetected: changes.length,
    warnings,
    phaseSummary,
    totalFrames,
    duration,
    reportPath,
    summaryPath,
    metadataPath,
    reportHtmlPath,
    semanticPromptPath,
    sessionId,
    needsUserContext: targetedAnalysis.needsUserContext,
    spatialDiagnostics,
    previewPath: previewPath || undefined,
    result: resultJson,
  };
}
