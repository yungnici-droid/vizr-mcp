import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handleRefineAnalysis } from "../dist/tools/refineAnalysis.js";

test("handleRefineAnalysis updates metadata and report using user clarification", async () => {
  const artifactDir = join(tmpdir(), `vizr-refine-${Date.now()}`);
  mkdirSync(artifactDir, { recursive: true });
  const metadataPath = join(artifactDir, "metadata.json");
  writeFileSync(metadataPath, JSON.stringify({
    kind: "analyze",
    success: true,
    sessionId: "test-session",
    artifactDir,
    metadataPath,
    reportHtmlPath: join(artifactDir, "report.html"),
    videoPath: join(artifactDir, "source.mp4"),
    warnings: [],
    changesDetected: 3,
    totalFrames: 12,
    duration: 1.2,
    sampleInterval: 100,
    phaseSummary: ["- 0.0-0.3s: Stable scene.", "- 0.3-0.6s: Visible movement."],
    visualBehavior: {
      animationSegments: [],
      smoothnessScore: 42,
      janks: [{ time: 0.4, changePercent: 8, avgChangePercent: 2, severity: "moderate" }],
      layoutShifts: [],
      hasFlicker: false,
    },
    storyboardPaths: [],
    keyChangeMosaicPaths: [],
    comparisonPaths: [],
    userContext: {},
  }, null, 2));

  const result = await handleRefineAnalysis({
    artifactDir,
    context: "The modal closing animation feels laggy.",
  });

  assert.equal(result.success, true);
  assert.ok(result.reportHtmlPath && existsSync(result.reportHtmlPath));
  assert.ok(result.refinementPath && existsSync(result.refinementPath));

  const metadata = JSON.parse(readFileSync(metadataPath, "utf-8"));
  assert.equal(metadata.needsUserContext, false);
  assert.ok(metadata.targetedAnalysis.inferredObjectives.includes("smoothness"));
  assert.ok(metadata.revisions.length >= 1);
});
