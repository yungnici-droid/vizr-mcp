import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policy } from "../dist/capture/agent.js";
import { compareCaptures } from "../dist/tools/agent.js";

test("Agent capture restrictions also cover recording and empty allowlists", () => {
  const env = { VIZR_ALLOWED_APPS: " com.example.app , com.example.other " };
  for (const action of ["shot", "record"]) {
    assert.throws(() => policy({}, action, env));
    assert.throws(() =>
      policy({ region: { x: 0, y: 0, width: 10, height: 10 } }, action, env),
    );
    assert.throws(() =>
      policy({ windowId: 1, bundleId: "other" }, action, env),
    );
    assert.throws(() => policy({ windowId: 1, displayId: 1 }, action, {}));
    assert.deepEqual(policy({ windowId: 1 }, action, env).allowedApps, [
      "com.example.app",
      "com.example.other",
    ]);
    assert.deepEqual(
      policy({ windowId: 1 }, action, { VIZR_ALLOWED_APPS: "" }).allowedApps,
      [],
    );
  }
  assert.throws(() => policy({}, "windows", { VIZR_AGENT_CAPTURE: "off" }));
});
test("screenshot diff preserves source pixels and highlights changes at threshold", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vizr-diff-"));
  try {
    const a = join(dir, "a.png"),
      b = join(dir, "b.png");
    const save = (path, values) =>
      sharp(Buffer.from(values), {
        raw: { width: values.length / 3, height: 1, channels: 3 },
      })
        .png()
        .toFile(path);
    await save(a, [0, 0, 0, 0, 0, 0]);
    await save(b, [23, 0, 0, 0, 24, 0]);
    const r = await compareCaptures(a, b);
    assert.equal(r.structuredContent.changedPercent, 50);
    const pixels = await sharp(Buffer.from(r.content[3].data, "base64"))
      .raw()
      .toBuffer();
    assert.deepEqual([...pixels], [28, 30, 36, 255, 255, 74, 50, 255]);
    await save(b, [0, 0, 0]);
    await assert.rejects(compareCaptures(a, b), /dimensions/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { captureWindow, windowQuality } from "../dist/capture/window.js";
import { existsSync } from "node:fs";
test("app screenshot skips transparent overlays across Spaces without broadening target", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vizr-quality-"));
  try {
    const bundleId = "app.test";
    const calls = [];
    const run = async (action, target) => {
      assert.equal(target.bundleId, bundleId);
      if (action === "windows")
        return {
          windows: [0, 1, 2].map((windowId) => ({
            windowId,
            bundleId: windowId ? bundleId : "other",
            bounds: { width: 500, height: 400 },
            onScreen: false,
          })),
        };
      calls.push(target.windowId);
      const filePath = join(dir, target.windowId + ".png");
      await sharp(
        Buffer.from(
          [255, 255, 0, 4, 0, 0, 0, 8].map((v, i) =>
            target.windowId === 2 && i % 4 === 3 ? 255 : v,
          ),
        ),
        { raw: { width: 2, height: 1, channels: 4 } },
      )
        .png()
        .toFile(filePath);
      return { filePath };
    };
    await assert.rejects(captureWindow({}, run), /Provide/);
    await assert.rejects(
      captureWindow({ bundleId, windowId: 1 }, run),
      /transparent/,
    );
    assert.deepEqual(calls, [1]);
    const result = await captureWindow({ bundleId }, run);
    assert.deepEqual(calls, [1, 1, 2]);
    assert.equal(result.skippedWindows, 1);
    assert(!existsSync(join(dir, "1.png")));
    assert(existsSync(result.filePath));
    const blank = await sharp({
      create: { width: 100, height: 100, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    assert.equal((await windowQuality(blank)).reason, "uniform");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
