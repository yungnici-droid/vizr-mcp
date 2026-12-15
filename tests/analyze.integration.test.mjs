import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function hasFFmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "pipe" });
    execFileSync("ffprobe", ["-version"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

test("handleAnalyze generates the expected artifact set", { skip: !hasFFmpeg() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "vizr-integration-"));
  const artifactDir = join(dir, "artifacts");
  process.env.VIZR_ARTIFACT_DIR = artifactDir;
  const videoPath = join(dir, "source.mp4");

  execFileSync(
    "ffmpeg",
    [
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1:size=160x90:rate=10",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      videoPath,
      "-y",
    ],
    { stdio: "pipe" }
  );

  const { handleAnalyze } = await import("../dist/tools/analyze.js");
  const result = await handleAnalyze({
    videoPath,
    context: "Check whether the transition is smooth.",
    sampleInterval: 100,
    maxStoryboardFrames: 12,
  });

  assert.equal(result.success, true);
  assert.ok(result.framesDir?.startsWith(artifactDir));
  assert.ok(result.summaryPath && existsSync(result.summaryPath));
  assert.ok(result.metadataPath && existsSync(result.metadataPath));
  assert.ok(result.reportHtmlPath && existsSync(result.reportHtmlPath));
  assert.ok(result.semanticPromptPath && existsSync(result.semanticPromptPath));
  assert.ok(result.previewPath && existsSync(result.previewPath));
  assert.ok(result.storyboardPaths?.length);
  assert.ok(result.storyboardPaths.every((path) => existsSync(path)));
  assert.ok(result.keyChangeMosaicPaths?.length);
  assert.ok(result.keyChangeMosaicPaths.every((path) => existsSync(path)));
  assert.ok(result.spatialDiagnostics);
  assert.ok(Array.isArray(result.spatialAnnotationPaths));
  assert.equal(result.result?.kind, "analyze");
  assert.equal(result.needsUserContext, false);

  const metadata = JSON.parse(readFileSync(result.metadataPath, "utf-8"));
  assert.ok(metadata.sessionId);
  assert.equal(metadata.userContext.context, "Check whether the transition is smooth.");
  assert.equal(metadata.needsUserContext, false);
  assert.ok(metadata.objectiveObservation.headline);
  assert.ok(metadata.targetedAnalysis.inferredObjectives.includes("smoothness"));
  assert.ok(metadata.spatialDiagnostics);
  assert.ok(Array.isArray(metadata.spatialAnnotationPaths));
  assert.ok(metadata.semanticPromptPath);
  assert.ok(Array.isArray(metadata.spatialDiagnostics.semanticCandidates));
});
