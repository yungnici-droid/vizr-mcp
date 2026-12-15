import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handleCleanup, selectForDeletion } from "../dist/tools/cleanup.js";

test("selectForDeletion keep_size removes oldest files until under budget", () => {
  const items = [
    { path: "old.mov", size: 600, mtime: new Date("2026-01-01") },
    { path: "mid.mov", size: 300, mtime: new Date("2026-01-02") },
    { path: "new.mov", size: 200, mtime: new Date("2026-01-03") },
  ];

  const selected = selectForDeletion(items, "keep_size", String(500 / 1024 / 1024));
  assert.deepEqual(selected.map((item) => item.path), ["old.mov"]);
});

test("selectForDeletion keep_days selects stale files", () => {
  const now = Date.now();
  const items = [
    { path: "old", size: 1, mtime: new Date(now - 10 * 24 * 60 * 60 * 1000) },
    { path: "new", size: 1, mtime: new Date(now) },
  ];

  const selected = selectForDeletion(items, "keep_days", "7");
  assert.deepEqual(selected.map((item) => item.path), ["old"]);
});

test("cleanup dry run only selects managed screenshot names", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vizr-cleanup-"));
  const screenshotDir = join(dir, "screenshots");
  const recordingDir = join(dir, "recordings");
  const artifactDir = join(dir, "artifacts");
  mkdirSync(screenshotDir, { recursive: true });
  mkdirSync(recordingDir, { recursive: true });
  mkdirSync(artifactDir, { recursive: true });
  process.env.VIZR_SCREENSHOT_DIR = screenshotDir;
  process.env.VIZR_RECORDING_DIR = recordingDir;
  process.env.VIZR_ARTIFACT_DIR = artifactDir;

  writeFileSync(join(screenshotDir, "vizr-old.png"), "managed");
  writeFileSync(join(screenshotDir, "personal.png"), "user");

  const result = await handleCleanup({
    action: "clean",
    target: "screenshots",
    mode: "before_date",
    value: "2999-01-01",
    dryRun: true,
  });

  assert.equal(result.success, true);
  assert.match(result.message, /vizr-old\.png/);
  assert.doesNotMatch(result.message, /personal\.png/);
});
