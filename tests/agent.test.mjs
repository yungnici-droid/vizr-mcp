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
