import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import sharp from "sharp";
import { inspectSchema, inspectVideo } from "../dist/tools/inspect.js";

const skip = ["ffmpeg", "ffprobe"].some(
  (bin) => spawnSync(bin, ["-version"]).status !== 0,
);
test(
  "native UI review preserves a one-frame 12px flash, crop coordinates and pagination",
  { skip },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "vizr-review-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const videoPath = join(dir, "flash.mkv");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=gray:s=640x360:r=30:d=1",
      "-vf",
      "drawbox=x=40:y=40:w=12:h=12:color=white:t=fill:enable='eq(n,15)'",
      "-c:v",
      "ffv1",
      videoPath,
    ]);
    const inspect = (p) =>
      inspectVideo(z.object(inspectSchema).parse({ videoPath, ...p }));
    const overview = await inspect({});
    assert.equal(overview.structuredContent.events[0].frame, 15);
    assert.ok(overview.structuredContent.frames.some((f) => f.index === 15));
    const region = { x: 30, y: 30, width: 32, height: 32 };
    const seq = await inspect({
      mode: "frames",
      start: 0.47,
      end: 0.56,
      limit: 2,
      region,
    });
    assert.deepEqual(
      seq.structuredContent.frames.map((f) => f.index),
      [14, 15],
    );
    assert.equal(seq.structuredContent.nextStart, 0.533);
    assert.equal(seq.structuredContent.frames[1].centerRGB, "#ffffff");
    assert.deepEqual(seq.structuredContent.frames[1].delta.bounds, {
      x: 10,
      y: 10,
      width: 12,
      height: 12,
    });
    const image = await sharp(
      Buffer.from(seq.content[2].data, "base64"),
    ).metadata();
    assert.equal(image.width, 32);
    const pair = await inspect({
      mode: "compare",
      start: 0.47,
      end: 0.54,
      region,
    });
    assert.equal(pair.structuredContent.frames[1].delta.pixels, 0);
    const single = await inspect({ mode: "frames", start: 0.5 });
    assert.equal(single.content.length, 2);
    await assert.rejects(inspect({ region: { ...region, x: 630 } }), /exceeds/);
    await assert.rejects(
      inspect({ mode: "compare", start: 0.5, end: 0.51 }),
      /same frame/,
    );
  },
);
