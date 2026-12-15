import { mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { PNG } from "pngjs";
import sharp from "sharp";

export interface SpatialInputChange {
  index: number;
  beforeFrame: string;
  afterFrame: string;
  diff: {
    changePercent: number;
    diffImagePath?: string;
  };
}

export interface ChangedRegion {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  areaPercent: number;
  changedPixelPercent: number;
  changedPixels: number;
  cellCount: number;
  densityPercent: number;
}

export interface AlignmentMeasurement {
  dx: number;
  dy: number;
  magnitude: number;
  errorBefore: number;
  errorAfter: number;
  improvementPercent: number;
  confidence: "low" | "medium" | "high";
}

export interface SpatialChange {
  changeNumber: number;
  frameIndex: number;
  timestamp: number;
  changePercent: number;
  regions: ChangedRegion[];
  primaryRegion?: ChangedRegion;
  alignment: AlignmentMeasurement;
  localJumpScore: number;
  localJumpLikely: boolean;
  annotationPath?: string;
  semanticCandidates: SemanticRegionCandidate[];
  summary: string;
}

export interface SpatialDiagnostics {
  changesAnalyzed: number;
  topChanges: SpatialChange[];
  localJumpEvents: SpatialChange[];
  annotatedPaths: string[];
  semanticCandidates: SemanticRegionCandidate[];
  cropPaths: string[];
  summaryLines: string[];
}

export interface SemanticRegionCandidate {
  id: string;
  changeNumber: number;
  regionId: number;
  frameIndex: number;
  timestamp: number;
  boundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  paddedBoundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  beforeCropPath: string;
  afterCropPath: string;
  diffCropPath?: string;
  annotationPath?: string;
  evidenceSummary: string;
}

export interface SpatialOptions {
  pixelThreshold?: number;
  cellSize?: number;
  cellActivationPercent?: number;
  minRegionAreaPercent?: number;
  maxRegionsPerChange?: number;
  maxChanges?: number;
  maxAnnotations?: number;
  maxSemanticCandidates?: number;
  cropPadding?: number;
  alignmentSearchRadius?: number;
  alignmentSearchStep?: number;
  alignmentSampleStep?: number;
}

interface LoadedPng {
  width: number;
  height: number;
  data: Buffer;
}

const DEFAULT_OPTIONS: Required<SpatialOptions> = {
  pixelThreshold: 0.1,
  cellSize: 16,
  cellActivationPercent: 2,
  minRegionAreaPercent: 0.03,
  maxRegionsPerChange: 8,
  maxChanges: 24,
  maxAnnotations: 12,
  maxSemanticCandidates: 24,
  cropPadding: 24,
  alignmentSearchRadius: 12,
  alignmentSearchStep: 2,
  alignmentSampleStep: 8,
};

export async function buildSpatialDiagnostics(
  changes: SpatialInputChange[],
  outputDir: string,
  sampleInterval: number,
  options: SpatialOptions = {}
): Promise<SpatialDiagnostics> {
  const resolved = { ...DEFAULT_OPTIONS, ...options };
  const selected = selectChangesForSpatialAnalysis(changes, resolved.maxChanges);
  const topChanges: SpatialChange[] = [];
  const annotatedPaths: string[] = [];
  const semanticCandidates: SemanticRegionCandidate[] = [];
  const cropPaths: string[] = [];
  const cropDir = join(outputDir, "crops");
  mkdirSync(cropDir, { recursive: true });

  for (let i = 0; i < selected.length; i++) {
    const change = selected[i]!;
    const before = readPng(change.beforeFrame);
    const after = readPng(change.afterFrame);
    const width = Math.min(before.width, after.width);
    const height = Math.min(before.height, after.height);
    const regions = detectChangedRegions(before, after, resolved)
      .slice(0, resolved.maxRegionsPerChange);
    const alignment = measureFrameAlignment(before, after, resolved);
    const primaryRegion = regions[0];
    const localJumpScore = scoreLocalJump(change.diff.changePercent, regions, alignment);
    const localJumpLikely = localJumpScore >= 65;
    const timestamp = (change.index * sampleInterval) / 1000;
    const changeNumber = changes.indexOf(change) + 1;
    const changeCandidates: SemanticRegionCandidate[] = [];
    const spatialChange: SpatialChange = {
      changeNumber,
      frameIndex: change.index,
      timestamp,
      changePercent: change.diff.changePercent,
      regions,
      primaryRegion,
      alignment,
      localJumpScore,
      localJumpLikely,
      semanticCandidates: changeCandidates,
      summary: summarizeSpatialChange(change.diff.changePercent, timestamp, regions, alignment, localJumpScore),
    };

    if (i < resolved.maxAnnotations && regions.length > 0) {
      const annotationPath = join(outputDir, `spatial_change_${String(spatialChange.changeNumber).padStart(3, "0")}.png`);
      await annotateChangedRegions(change.afterFrame, annotationPath, regions, width, height);
      spatialChange.annotationPath = annotationPath;
      annotatedPaths.push(annotationPath);
    }

    for (const region of regions) {
      if (semanticCandidates.length >= resolved.maxSemanticCandidates) break;
      const candidate = await buildSemanticRegionCandidate(
        change,
        changeNumber,
        region,
        timestamp,
        cropDir,
        width,
        height,
        resolved.cropPadding,
        spatialChange.annotationPath
      );
      semanticCandidates.push(candidate);
      changeCandidates.push(candidate);
      cropPaths.push(candidate.beforeCropPath, candidate.afterCropPath);
      if (candidate.diffCropPath) cropPaths.push(candidate.diffCropPath);
    }

    topChanges.push(spatialChange);
  }

  const localJumpEvents = topChanges.filter((change) => change.localJumpLikely);
  return {
    changesAnalyzed: topChanges.length,
    topChanges,
    localJumpEvents,
    annotatedPaths,
    semanticCandidates,
    cropPaths,
    summaryLines: buildSpatialSummaryLines(topChanges, localJumpEvents),
  };
}

export function detectChangedRegions(
  before: LoadedPng,
  after: LoadedPng,
  options: SpatialOptions = {}
): ChangedRegion[] {
  const resolved = { ...DEFAULT_OPTIONS, ...options };
  const width = Math.min(before.width, after.width);
  const height = Math.min(before.height, after.height);
  const cols = Math.ceil(width / resolved.cellSize);
  const rows = Math.ceil(height / resolved.cellSize);
  const changedCounts = new Array<number>(rows * cols).fill(0);
  const totalCounts = new Array<number>(rows * cols).fill(0);
  const threshold = resolved.pixelThreshold * 255;

  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / resolved.cellSize);
    for (let x = 0; x < width; x++) {
      const col = Math.floor(x / resolved.cellSize);
      const cell = row * cols + col;
      totalCounts[cell]++;
      const index = (y * before.width + x) * 4;
      const changed =
        Math.abs(after.data[index]! - before.data[index]!) >= threshold ||
        Math.abs(after.data[index + 1]! - before.data[index + 1]!) >= threshold ||
        Math.abs(after.data[index + 2]! - before.data[index + 2]!) >= threshold;
      if (changed) changedCounts[cell]++;
    }
  }

  const active = changedCounts.map((count, index) => {
    const total = totalCounts[index] || 1;
    return (count / total) * 100 >= resolved.cellActivationPercent && count >= 4;
  });
  const visited = new Array<boolean>(active.length).fill(false);
  const regions: ChangedRegion[] = [];

  for (let index = 0; index < active.length; index++) {
    if (!active[index] || visited[index]) continue;

    const queue = [index];
    visited[index] = true;
    let minCol = Infinity;
    let maxCol = -Infinity;
    let minRow = Infinity;
    let maxRow = -Infinity;
    let changedPixels = 0;
    let cellCount = 0;

    for (let q = 0; q < queue.length; q++) {
      const current = queue[q]!;
      const row = Math.floor(current / cols);
      const col = current % cols;
      minCol = Math.min(minCol, col);
      maxCol = Math.max(maxCol, col);
      minRow = Math.min(minRow, row);
      maxRow = Math.max(maxRow, row);
      changedPixels += changedCounts[current] || 0;
      cellCount++;

      for (const next of neighborCells(row, col, rows, cols)) {
        if (active[next] && !visited[next]) {
          visited[next] = true;
          queue.push(next);
        }
      }
    }

    const x = minCol * resolved.cellSize;
    const y = minRow * resolved.cellSize;
    const regionWidth = Math.min(width - x, (maxCol - minCol + 1) * resolved.cellSize);
    const regionHeight = Math.min(height - y, (maxRow - minRow + 1) * resolved.cellSize);
    const area = Math.max(1, regionWidth * regionHeight);
    const frameArea = Math.max(1, width * height);
    const areaPercent = (area / frameArea) * 100;
    if (areaPercent < resolved.minRegionAreaPercent) continue;

    regions.push({
      id: regions.length + 1,
      x,
      y,
      width: regionWidth,
      height: regionHeight,
      centerX: x + regionWidth / 2,
      centerY: y + regionHeight / 2,
      areaPercent,
      changedPixelPercent: (changedPixels / frameArea) * 100,
      changedPixels,
      cellCount,
      densityPercent: (changedPixels / area) * 100,
    });
  }

  return regions
    .sort((a, b) => b.changedPixels - a.changedPixels)
    .map((region, index) => ({ ...region, id: index + 1 }));
}

export function measureFrameAlignment(
  before: LoadedPng,
  after: LoadedPng,
  options: SpatialOptions = {}
): AlignmentMeasurement {
  const resolved = { ...DEFAULT_OPTIONS, ...options };
  const width = Math.min(before.width, after.width);
  const height = Math.min(before.height, after.height);
  const errorBefore = frameError(before, after, width, height, 0, 0, resolved.alignmentSampleStep);
  let best = { dx: 0, dy: 0, error: errorBefore };

  for (let dy = -resolved.alignmentSearchRadius; dy <= resolved.alignmentSearchRadius; dy += resolved.alignmentSearchStep) {
    for (let dx = -resolved.alignmentSearchRadius; dx <= resolved.alignmentSearchRadius; dx += resolved.alignmentSearchStep) {
      if (dx === 0 && dy === 0) continue;
      const error = frameError(before, after, width, height, dx, dy, resolved.alignmentSampleStep);
      if (error < best.error) best = { dx, dy, error };
    }
  }

  const improvementPercent = errorBefore > 0
    ? Math.max(0, ((errorBefore - best.error) / errorBefore) * 100)
    : 0;
  const magnitude = Math.sqrt(best.dx * best.dx + best.dy * best.dy);
  const confidence = improvementPercent >= 35 && magnitude >= 2
    ? "high"
    : improvementPercent >= 15 && magnitude >= 2
      ? "medium"
      : "low";

  return {
    dx: best.dx,
    dy: best.dy,
    magnitude,
    errorBefore,
    errorAfter: best.error,
    improvementPercent,
    confidence,
  };
}

function selectChangesForSpatialAnalysis(changes: SpatialInputChange[], maxChanges: number): SpatialInputChange[] {
  if (changes.length <= maxChanges) return changes;

  const selected = new Set<SpatialInputChange>();
  selected.add(changes[0]!);
  selected.add(changes[changes.length - 1]!);
  for (const change of [...changes].sort((a, b) => b.diff.changePercent - a.diff.changePercent).slice(0, maxChanges - 2)) {
    selected.add(change);
  }
  return [...selected].sort((a, b) => a.index - b.index).slice(0, maxChanges);
}

async function buildSemanticRegionCandidate(
  change: SpatialInputChange,
  changeNumber: number,
  region: ChangedRegion,
  timestamp: number,
  cropDir: string,
  frameWidth: number,
  frameHeight: number,
  padding: number,
  annotationPath?: string
): Promise<SemanticRegionCandidate> {
  const id = `C${changeNumber}R${region.id}`;
  const padded = paddedBox(region, frameWidth, frameHeight, padding);
  const beforeCropPath = join(cropDir, `${id}_before.png`);
  const afterCropPath = join(cropDir, `${id}_after.png`);
  const diffCropPath = change.diff.diffImagePath
    ? join(cropDir, `${id}_diff.png`)
    : undefined;

  await cropImage(change.beforeFrame, beforeCropPath, padded);
  await cropImage(change.afterFrame, afterCropPath, padded);
  if (diffCropPath && change.diff.diffImagePath) {
    await cropImage(change.diff.diffImagePath, diffCropPath, padded);
  }

  return {
    id,
    changeNumber,
    regionId: region.id,
    frameIndex: change.index,
    timestamp,
    boundingBox: {
      x: region.x,
      y: region.y,
      width: region.width,
      height: region.height,
    },
    paddedBoundingBox: padded,
    beforeCropPath,
    afterCropPath,
    diffCropPath,
    annotationPath,
    evidenceSummary: `${id}: region ${Math.round(region.width)}x${Math.round(region.height)} at x=${Math.round(region.x)}, y=${Math.round(region.y)} changed around ${timestamp.toFixed(2)}s.`,
  };
}

function paddedBox(
  region: ChangedRegion,
  frameWidth: number,
  frameHeight: number,
  padding: number
): { x: number; y: number; width: number; height: number } {
  const x = clamp(Math.floor(region.x - padding), 0, Math.max(0, frameWidth - 1));
  const y = clamp(Math.floor(region.y - padding), 0, Math.max(0, frameHeight - 1));
  const right = clamp(Math.ceil(region.x + region.width + padding), x + 1, frameWidth);
  const bottom = clamp(Math.ceil(region.y + region.height + padding), y + 1, frameHeight);
  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

async function cropImage(
  inputPath: string,
  outputPath: string,
  box: { x: number; y: number; width: number; height: number }
): Promise<void> {
  await sharp(inputPath)
    .extract({
      left: Math.round(box.x),
      top: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
    })
    .png()
    .toFile(outputPath);
}

function scoreLocalJump(
  changePercent: number,
  regions: ChangedRegion[],
  alignment: AlignmentMeasurement
): number {
  if (regions.length === 0) return Math.min(40, Math.round(changePercent * 4));
  const coveredArea = regions.reduce((sum, region) => sum + region.areaPercent, 0);
  const primary = regions[0]!;
  const localizedScore = Math.max(0, 100 - coveredArea * 2);
  const intensityScore = Math.min(100, primary.densityPercent * 1.4);
  const abruptScore = Math.min(100, changePercent * 8);
  const alignmentPenalty = alignment.confidence === "low" ? 12 : 0;
  return Math.round(localizedScore * 0.35 + intensityScore * 0.25 + abruptScore * 0.3 + alignmentPenalty);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function summarizeSpatialChange(
  changePercent: number,
  timestamp: number,
  regions: ChangedRegion[],
  alignment: AlignmentMeasurement,
  localJumpScore: number
): string {
  const primary = regions[0];
  const regionText = primary
    ? `primary changed area ${Math.round(primary.width)}x${Math.round(primary.height)} at (${Math.round(primary.x)}, ${Math.round(primary.y)})`
    : "no stable changed region";
  const alignmentText = alignment.confidence === "low"
    ? "no strong whole-frame shift"
    : `whole-frame shift hint ${alignment.dx}px/${alignment.dy}px (${alignment.improvementPercent.toFixed(0)}% better alignment)`;
  return `${timestamp.toFixed(2)}s: ${changePercent.toFixed(1)}% changed; ${regionText}; ${alignmentText}; local jump score ${localJumpScore}/100.`;
}

function buildSpatialSummaryLines(
  changes: SpatialChange[],
  localJumpEvents: SpatialChange[]
): string[] {
  if (changes.length === 0) {
    return ["No spatial changes were analyzed because no significant frame changes were detected."];
  }

  const lines = [`Analyzed ${changes.length} high-signal frame change(s) for spatial behavior.`];
  const largest = [...changes].sort((a, b) => b.changePercent - a.changePercent)[0]!;
  lines.push(`Largest analyzed change: ${largest.timestamp.toFixed(2)}s, ${largest.changePercent.toFixed(1)}% changed.`);
  if (largest.primaryRegion) {
    lines.push(`Largest primary region: ${Math.round(largest.primaryRegion.width)}x${Math.round(largest.primaryRegion.height)} px at x=${Math.round(largest.primaryRegion.x)}, y=${Math.round(largest.primaryRegion.y)}.`);
  }
  const alignmentHints = changes.filter((change) => change.alignment.confidence !== "low");
  if (alignmentHints.length > 0) {
    const strongest = [...alignmentHints].sort((a, b) => b.alignment.improvementPercent - a.alignment.improvementPercent)[0]!;
    lines.push(`Strongest alignment hint: ${strongest.timestamp.toFixed(2)}s shifted ${strongest.alignment.dx}px/${strongest.alignment.dy}px with ${strongest.alignment.confidence} confidence.`);
  } else {
    lines.push("No strong whole-frame alignment shift was detected; changes are more likely local or content/state changes.");
  }
  if (localJumpEvents.length > 0) {
    lines.push(`${localJumpEvents.length} localized jump candidate(s) found; inspect annotated spatial frames.`);
  } else {
    lines.push("No high-confidence localized jump candidate was found by the spatial detector.");
  }
  return lines;
}

function neighborCells(row: number, col: number, rows: number, cols: number): number[] {
  const out: number[] = [];
  if (row > 0) out.push((row - 1) * cols + col);
  if (row < rows - 1) out.push((row + 1) * cols + col);
  if (col > 0) out.push(row * cols + col - 1);
  if (col < cols - 1) out.push(row * cols + col + 1);
  return out;
}

function frameError(
  before: LoadedPng,
  after: LoadedPng,
  width: number,
  height: number,
  dx: number,
  dy: number,
  step: number
): number {
  let total = 0;
  let count = 0;
  for (let y = 0; y < height; y += step) {
    const y2 = y + dy;
    if (y2 < 0 || y2 >= height) continue;
    for (let x = 0; x < width; x += step) {
      const x2 = x + dx;
      if (x2 < 0 || x2 >= width) continue;
      total += Math.abs(luminance(before, x, y) - luminance(after, x2, y2));
      count++;
    }
  }
  return count > 0 ? total / count : Number.POSITIVE_INFINITY;
}

function luminance(image: LoadedPng, x: number, y: number): number {
  const index = (y * image.width + x) * 4;
  return image.data[index]! * 0.299 + image.data[index + 1]! * 0.587 + image.data[index + 2]! * 0.114;
}

function readPng(path: string): LoadedPng {
  const png = PNG.sync.read(readFileSync(path));
  return { width: png.width, height: png.height, data: png.data };
}

async function annotateChangedRegions(
  framePath: string,
  outputPath: string,
  regions: ChangedRegion[],
  width: number,
  height: number
): Promise<void> {
  const colors = ["#e11d48", "#2563eb", "#16a34a", "#ca8a04", "#9333ea", "#0891b2", "#ea580c", "#4f46e5"];
  const rects = regions.map((region, index) => {
    const color = colors[index % colors.length];
    const label = `R${index + 1} ${region.changedPixelPercent.toFixed(1)}%`;
    return `
      <rect x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}" fill="none" stroke="${color}" stroke-width="3"/>
      <rect x="${region.x}" y="${Math.max(0, region.y - 20)}" width="${Math.max(76, label.length * 8)}" height="20" fill="${color}" opacity="0.92"/>
      <text x="${region.x + 4}" y="${Math.max(14, region.y - 6)}" font-family="monospace" font-size="13" font-weight="700" fill="#ffffff">${label}</text>
    `;
  }).join("\n");
  const svg = Buffer.from(`<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${rects}</svg>`);
  await sharp(framePath)
    .composite([{ input: svg, left: 0, top: 0 }])
    .png()
    .toFile(outputPath);
}
