import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handleAnnotateSemantics } from "../dist/tools/annotateSemantics.js";

test("handleAnnotateSemantics stores semantic labels for generated candidates", async () => {
  const artifactDir = join(tmpdir(), `vizr-semantics-${Date.now()}`);
  mkdirSync(artifactDir, { recursive: true });
  const metadataPath = join(artifactDir, "metadata.json");
  const reportHtmlPath = join(artifactDir, "report.html");
  writeFileSync(metadataPath, JSON.stringify({
    kind: "analyze",
    success: true,
    artifactDir,
    metadataPath,
    reportHtmlPath,
    spatialDiagnostics: {
      semanticCandidates: [{
        id: "C1R1",
        timestamp: 0.3,
        evidenceSummary: "C1R1 changed around 0.30s.",
        beforeCropPath: join(artifactDir, "before.png"),
        afterCropPath: join(artifactDir, "after.png"),
      }],
    },
  }, null, 2));

  const result = await handleAnnotateSemantics({
    artifactDir,
    annotations: [{
      candidateId: "C1R1",
      label: "Save success toast",
      uiType: "toast",
      visibleText: "Saved",
      stateBefore: "not visible",
      stateAfter: "appears",
      relevance: "matches the expected success feedback",
      confidence: "high",
    }],
    summary: "The changed region is a success toast.",
  });

  assert.equal(result.success, true);
  assert.ok(result.semanticAnnotationsPath && existsSync(result.semanticAnnotationsPath));
  assert.ok(result.reportHtmlPath && existsSync(result.reportHtmlPath));

  const metadata = JSON.parse(readFileSync(metadataPath, "utf-8"));
  assert.equal(metadata.semanticAnnotations[0].label, "Save success toast");
  assert.equal(metadata.semanticSummary.highConfidenceCount, 1);
  assert.equal(metadata.semanticSummary.hostSummary, "The changed region is a success toast.");
});
