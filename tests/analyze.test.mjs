import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PNG } from "pngjs";
import {
  buildVisualPhases,
  evenlySpacedIndices,
  selectStoryboardFrames,
} from "../dist/tools/analyze.js";
import { detectCaptureQuality } from "../dist/analysis/videoQuality.js";
import {
  buildDiagnosticInterpretation,
  normalizeUserContext,
} from "../dist/analysis/diagnostic.js";
import {
  buildSpatialDiagnostics,
  detectChangedRegions,
  measureFrameAlignment,
} from "../dist/analysis/spatial.js";

function change(index, changePercent = 2, direction = "→ rightward") {
  return {
    index,
    timestamp: index,
    beforeFrame: `before-${index}.png`,
    afterFrame: `after-${index}.png`,
    diff: {
      changedPixels: 100,
      changePercent,
      diffImagePath: `diff-${index}.png`,
      width: 10,
      height: 10,
      motion: {
        dx: 10,
        dy: 0,
        angle: 0,
        magnitude: 10,
        direction,
      },
    },
  };
}

function writeSolidPng(path, value) {
  const image = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = value;
    image.data[i + 1] = value;
    image.data[i + 2] = value;
    image.data[i + 3] = 255;
  }
  writeFileSync(path, PNG.sync.write(image));
}

function imageWithRect(width, height, rect) {
  const image = new PNG({ width, height });
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = 0;
    image.data[i + 1] = 0;
    image.data[i + 2] = 0;
    image.data[i + 3] = 255;
  }
  if (rect) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const i = (y * width + x) * 4;
        image.data[i] = 255;
        image.data[i + 1] = 255;
        image.data[i + 2] = 255;
      }
    }
  }
  return { width, height, data: image.data };
}

function writeRectPng(path, width, height, rect) {
  const image = new PNG({ width, height });
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = 0;
    image.data[i + 1] = 0;
    image.data[i + 2] = 0;
    image.data[i + 3] = 255;
  }
  if (rect) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const i = (y * width + x) * 4;
        image.data[i] = 255;
        image.data[i + 1] = 255;
        image.data[i + 2] = 255;
      }
    }
  }
  writeFileSync(path, PNG.sync.write(image));
}

test("evenlySpacedIndices includes first and last frame", () => {
  assert.deepEqual(evenlySpacedIndices(10, 4), [0, 3, 6, 9]);
});

test("selectStoryboardFrames caps output and preserves chronological order", () => {
  const frames = Array.from({ length: 100 }, (_, i) => `frame-${i}.png`);
  const selected = selectStoryboardFrames(frames, [change(50, 20)], 100, 12);

  assert.equal(selected.length, 12);
  assert.equal(selected[0].index, 0);
  assert.equal(selected.at(-1).index, 99);
  assert.deepEqual(
    selected.map((frame) => frame.index),
    [...selected.map((frame) => frame.index)].sort((a, b) => a - b)
  );
});

test("buildVisualPhases summarizes stable-change-stable flow", () => {
  const phases = buildVisualPhases([change(10)], 30, 100, 3);

  assert.equal(phases.length, 3);
  assert.equal(phases[0].label, "Stable scene");
  assert.equal(phases[1].label, "Visible movement");
  assert.equal(phases[2].label, "Stable scene");
});

test("detectCaptureQuality warns for black low-information recordings", () => {
  const dir = join(tmpdir(), `vizr-test-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const paths = [join(dir, "a.png"), join(dir, "b.png"), join(dir, "c.png")];
  for (const path of paths) writeSolidPng(path, 0);

  const quality = detectCaptureQuality(paths, 0, 3);
  assert.ok(quality.warnings.some((warning) => warning.includes("almost entirely black")));
});

test("diagnostic interpretation asks for user context when the goal is missing", () => {
  const interpretation = buildDiagnosticInterpretation({
    userContext: normalizeUserContext({}),
    changesDetected: 2,
    totalFrames: 10,
    duration: 1,
    sampleInterval: 100,
    visualBehavior: {
      animationSegments: [],
      smoothnessScore: 100,
      janks: [],
      layoutShifts: [],
      hasFlicker: false,
    },
  });

  assert.equal(interpretation.targetedAnalysis.needsUserContext, true);
  assert.equal(interpretation.targetedAnalysis.nextAction, "ask_user_context");
  assert.ok(interpretation.targetedAnalysis.suggestedQuestion);
});

test("diagnostic interpretation infers smoothness and flicker objectives from context", () => {
  const interpretation = buildDiagnosticInterpretation({
    userContext: normalizeUserContext({
      context: "The animation feels stuttery and flickers after closing the modal.",
    }),
    changesDetected: 5,
    totalFrames: 20,
    duration: 2,
    sampleInterval: 100,
    visualBehavior: {
      animationSegments: [],
      smoothnessScore: 45,
      janks: [{ time: 0.5, changePercent: 8, avgChangePercent: 2, severity: "moderate" }],
      layoutShifts: [],
      hasFlicker: true,
    },
  });

  assert.equal(interpretation.targetedAnalysis.needsUserContext, false);
  assert.ok(interpretation.targetedAnalysis.inferredObjectives.includes("smoothness"));
  assert.ok(interpretation.targetedAnalysis.inferredObjectives.includes("flicker"));
  assert.ok(interpretation.targetedAnalysis.findings.some((line) => line.includes("spike")));
  assert.ok(!interpretation.targetedAnalysis.findings.some((line) => line.includes("choppy")));
});

test("detectChangedRegions identifies a localized changed area", () => {
  const before = imageWithRect(64, 64, null);
  const after = imageWithRect(64, 64, { x: 16, y: 20, w: 18, h: 12 });

  const regions = detectChangedRegions(before, after, {
    cellSize: 4,
    cellActivationPercent: 5,
    minRegionAreaPercent: 0.1,
  });

  assert.ok(regions.length >= 1);
  assert.ok(regions[0].x <= 16);
  assert.ok(regions[0].y <= 20);
  assert.ok(regions[0].width >= 16);
  assert.ok(regions[0].height >= 12);
});

test("measureFrameAlignment detects simple frame translation", () => {
  const before = imageWithRect(64, 64, { x: 12, y: 20, w: 16, h: 16 });
  const after = imageWithRect(64, 64, { x: 16, y: 20, w: 16, h: 16 });

  const alignment = measureFrameAlignment(before, after, {
    alignmentSearchRadius: 8,
    alignmentSearchStep: 1,
    alignmentSampleStep: 2,
  });

  assert.equal(alignment.dx, 4);
  assert.equal(alignment.dy, 0);
  assert.ok(alignment.improvementPercent > 50);
});

test("buildSpatialDiagnostics creates semantic candidates and crop images", async () => {
  const dir = join(tmpdir(), `vizr-spatial-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const beforePath = join(dir, "before.png");
  const afterPath = join(dir, "after.png");
  const diffPath = join(dir, "diff.png");
  writeRectPng(beforePath, 80, 60, null);
  writeRectPng(afterPath, 80, 60, { x: 20, y: 16, w: 24, h: 14 });
  writeRectPng(diffPath, 80, 60, { x: 20, y: 16, w: 24, h: 14 });

  const diagnostics = await buildSpatialDiagnostics([{
    index: 1,
    beforeFrame: beforePath,
    afterFrame: afterPath,
    diff: {
      changePercent: 7,
      diffImagePath: diffPath,
    },
  }], dir, 100, {
    cellSize: 4,
    cellActivationPercent: 5,
    minRegionAreaPercent: 0.1,
  });

  assert.ok(diagnostics.semanticCandidates.length >= 1);
  assert.equal(diagnostics.semanticCandidates[0].id, "C1R1");
  assert.ok(existsSync(diagnostics.semanticCandidates[0].beforeCropPath));
  assert.ok(existsSync(diagnostics.semanticCandidates[0].afterCropPath));
  assert.ok(existsSync(diagnostics.semanticCandidates[0].diffCropPath));
});
