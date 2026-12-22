import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { measureFrameAlignment } from "../analysis/spatial.js";

const pixel = z.number().int().nonnegative();
export const inspectSchema = {
  videoPath: z.string().min(1),
  mode: z.enum(["overview", "frames", "compare"]).default("overview"),
  start: z
    .number()
    .nonnegative()
    .default(0)
    .describe("Seconds relative to first displayed frame"),
  end: z
    .number()
    .nonnegative()
    .optional()
    .describe("Inclusive. Omit for a single frame in frames mode."),
  region: z
    .object({ x: pixel, y: pixel, width: pixel.min(1), height: pixel.min(1) })
    .optional(),
  limit: z.number().int().min(2).max(30).default(12),
};
type Params = z.infer<z.ZodObject<typeof inspectSchema>>;

export function difference(a: Buffer, b: Buffer, width: number, mask?: Buffer) {
  let left = width,
    right = -1,
    top = Infinity,
    bottom = -1,
    pixels = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs(a[i]! - b[i]!) < 24 &&
      Math.abs(a[i + 1]! - b[i + 1]!) < 24 &&
      Math.abs(a[i + 2]! - b[i + 2]!) < 24
    )
      continue;
    if (mask) mask.writeUInt32BE(0xff4a32ff, i);
    const x = (i / 4) % width,
      y = Math.floor(i / 4 / width);
    left = Math.min(x, left);
    right = Math.max(x, right);
    top = Math.min(y, top);
    bottom = y;
    pixels++;
  }
  return {
    pixels,
    bounds: pixels
      ? { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
      : null,
  };
}

// Consume one frame at a time so scan memory is independent of video duration.
async function decode(
  path: string,
  filter: string,
  bytes: number,
  visit: (data: Buffer) => Promise<void>,
) {
  const child = spawn(
    "ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-i",
      path,
      "-map",
      "0:v:0",
      "-vf",
      filter,
      "-fps_mode",
      "passthrough",
      "-pix_fmt",
      "rgba",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { timeout: 120000 },
  );
  let error = "";
  child.stderr.on("data", (d) => {
    error = (error + d).slice(-500);
  });
  const done = new Promise<number | null>((finish) => {
    child.on("error", (e) => {
      error = e.message;
      finish(-1);
    });
    child.on("close", finish);
  });
  let frame = Buffer.allocUnsafe(bytes),
    offset = 0;
  try {
    for await (const chunk of child.stdout) {
      let pos = 0;
      while (pos < chunk.length) {
        const n = chunk.copy(frame, offset, pos);
        offset += n;
        pos += n;
        if (offset === bytes) {
          await visit(frame);
          offset = 0;
          frame = Buffer.allocUnsafe(bytes);
        }
      }
    }
    if ((await done) !== 0 || offset)
      throw Error(error || "Incomplete video decode");
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

export async function inspectVideo(p: Params) {
  const path = resolve(p.videoPath);
  if (!statSync(path).isFile()) throw Error("Expected a local video file");
  const { stdout } = await promisify(execFile)(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height:stream_side_data=rotation:frame=best_effort_timestamp_time",
      "-of",
      "json",
      path,
    ],
    { maxBuffer: 16 * 1024 * 1024, timeout: 120000 },
  );
  const probe = JSON.parse(stdout);
  const stream = probe.streams?.[0];
  if (!stream || !probe.frames?.length) throw Error("No video frames");
  const rotated = stream.side_data_list?.some(
    (s: { rotation: number }) => Math.abs(s.rotation) === 90,
  );
  const W = rotated ? stream.height : stream.width,
    H = rotated ? stream.width : stream.height;
  const region = p.region ?? { x: 0, y: 0, width: W, height: H };
  const { x, y, width, height } = region;
  if (x + width > W || y + height > H)
    throw Error("Region exceeds displayed video dimensions");
  const times: number[] = probe.frames.map(
    (f: { best_effort_timestamp_time: string }) =>
      Number(
        (
          Number(f.best_effort_timestamp_time) -
          Number(probe.frames[0].best_effort_timestamp_time)
        ).toFixed(6),
      ),
  );
  if (times.some((t, i) => !Number.isFinite(t) || (i > 0 && t < times[i - 1]!)))
    throw Error("Invalid presentation timestamps");
  const end = p.end ?? (p.mode === "overview" ? times.at(-1)! : p.start);
  if (
    end < p.start ||
    p.start > times.at(-1)! ||
    (p.mode === "compare" && !p.end)
  )
    throw Error("Invalid range. Compare requires two distinct times.");
  const at = (t: number) => {
    const i = times.findIndex((v) => v > t);
    return i < 0 ? times.length - 1 : i - 1;
  };
  const first = at(p.start),
    last = at(end);
  if (p.mode === "compare" && first === last)
    throw Error("Both times select the same frame");
  const crop = "crop=" + width + ":" + height + ":" + x + ":" + y + ":exact=1";
  const overview = p.mode === "overview";
  const scale = overview ? Math.min(1, 480 / Math.max(width, height)) : 1;
  const w = Math.max(1, Math.round(width * scale)),
    h = Math.max(1, Math.round(height * scale));
  const raw = { width: w, height: h, channels: 4 as const };
  if (w * h > 16000000) throw Error("Please crop to 16 megapixels or less");
  const selected = new Set([first]);
  const events: {
    frame: number;
    seconds: number;
    pixels: number;
    kind: string;
  }[] = [];
  const phases: { start: number; end: number }[] = [];
  if (overview) {
    let a: Buffer | undefined,
      b: Buffer | undefined,
      i = first,
      prior = 0;
    const peaks: { frame: number; pixels: number }[] = [];
    await decode(
      path,
      "trim=start_frame=" +
        first +
        ":end_frame=" +
        (last + 1) +
        "," +
        crop +
        ",scale=" +
        w +
        ":" +
        h,
      w * h * 4,
      async (c) => {
        const pixels = b ? difference(b, c, w).pixels : 0;
        if (pixels >= 4) {
          const phase = phases.at(-1);
          if (!phase || times[i]! - phase.end > 0.15)
            phases.push({ start: times[i]!, end: times[i]! });
          else phase.end = times[i]!;
          peaks.push({ frame: i, pixels });
          if (
            a &&
            prior >= 4 &&
            difference(a, c, w).pixels <= 0.1 * Math.min(prior, pixels)
          ) {
            events.push({
              frame: i - 1,
              seconds: times[i - 1]!,
              pixels: prior,
              kind: "brief return (A-B-A)",
            });
          }
        }
        prior = pixels;
        a = b;
        b = c;
        i++;
      },
    );
    if (i !== last + 1) throw Error("Scan and timestamp counts disagree");
    selected.add(last);
    for (let n = 1; n < Math.floor(p.limit / 2) - 1; n++)
      selected.add(
        first +
          Math.round((n * (last - first)) / (Math.floor(p.limit / 2) - 1)),
      );
    for (const e of [...events, ...peaks.sort((a, b) => b.pixels - a.pixels)]) {
      for (const j of [e.frame, e.frame - 1, e.frame + 1])
        if (j >= first && j <= last && selected.size < p.limit) selected.add(j);
      if (selected.size >= p.limit) break;
    }
  } else if (p.mode === "compare") selected.add(last);
  else
    for (let i = first; i <= last && selected.size < p.limit; i++)
      selected.add(i);
  const indices = [...selected].sort((a, b) => a - b);
  const images: { type: "image"; mimeType: string; data: string }[] = [];
  const frames: Record<string, unknown>[] = [];
  let previous: Buffer | undefined,
    bytes = 0;
  const select =
    "select='" + indices.map((i) => "eq(n," + i + ")").join("+") + "'";
  await decode(
    path,
    "trim=end_frame=" +
      (indices.at(-1)! + 1) +
      "," +
      select +
      "," +
      crop +
      ",scale=" +
      w +
      ":" +
      h,
    w * h * 4,
    async (data) => {
      const index = indices[frames.length]!;
      const center = 4 * (Math.floor(h / 2) * w + Math.floor(w / 2));
      const delta = previous && difference(previous, data, w);
      const alignment =
        previous && !overview && w >= 32 && h >= 32
          ? measureFrameAlignment(
              { ...raw, data: previous },
              { ...raw, data },
              {
                alignmentSampleStep: Math.max(
                  4,
                  Math.ceil(Math.max(w, h) / 120),
                ),
              },
            )
          : undefined;
      const png = await sharp(data, { raw }).png().toBuffer();
      bytes += png.length;
      if (bytes > 6 * 1024 * 1024)
        throw Error(
          "Image budget exceeded. Use a smaller region or fewer frames.",
        );
      frames.push({
        index,
        seconds: times[index],
        centerRGB: "#" + data.subarray(center, center + 3).toString("hex"),
        delta,
        alignment,
      });
      images.push({
        type: "image",
        mimeType: "image/png",
        data: png.toString("base64"),
      });
      previous = data;
    },
  );
  if (frames.length !== indices.length)
    throw Error("Selected frame count mismatch");
  const nextIndex = indices.at(-1)! + 1;
  const result = {
    videoPath: path,
    source: {
      width: W,
      height: H,
      frames: times.length,
      lastPTS: times.at(-1),
    },
    region,
    imageSize: { width: w, height: h },
    frames,
    events: events.slice(0, 80),
    eventCount: events.length,
    phases: phases.slice(0, 80),
    phaseCount: phases.length,
    nextStart: !overview && nextIndex <= last ? times[nextIndex] : undefined,
    units:
      "Seconds from first frame. Bounds and alignment in returned image pixels relative to crop. Delta vs previous returned image. Events are candidates only.",
  };
  return {
    structuredContent: result,
    content: [
      { type: "text" as const, text: JSON.stringify(result) },
      ...images,
    ],
  };
}
