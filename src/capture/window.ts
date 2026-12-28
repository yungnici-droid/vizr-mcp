import sharp from "sharp";
import { rm } from "node:fs/promises";
import { query } from "./agent.js";

interface Candidate {
  windowId: number;
  bundleId: string;
  onScreen: boolean;
  bounds: { width: number; height: number };
}

export async function windowQuality(file: string | Buffer) {
  // Sample alpha before flattening. A watermark can have high RGB variance.
  const data = await sharp(file)
    .resize(256, 256, { fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer();
  let opaque = 0;
  const min = [255, 255, 255],
    max = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    opaque++;
    for (let j = 0; j < 3; j++) {
      min[j] = Math.min(min[j], data[i + j]);
      max[j] = Math.max(max[j], data[i + j]);
    }
  }
  const coverage = opaque / (data.length / 4);
  const reason =
    coverage < 0.1
      ? "transparent"
      : max.every((v, i) => v - min[i] < 4)
        ? "uniform"
        : null;
  return { coverage, reason };
}

export async function captureWindow(
  target: { windowId?: number; bundleId?: string },
  run = query,
) {
  const { windowId, bundleId } = target;
  if (windowId === undefined && !bundleId)
    throw Error("Provide a windowId or bundleId");
  let ids: number[];
  if (windowId !== undefined) ids = [windowId];
  else {
    const rows: Candidate[] = (await run("windows", { bundleId })).windows;
    const area = (w: Candidate) => w.bounds.width * w.bounds.height;
    ids = rows
      .filter(
        (w) =>
          w.bundleId === bundleId &&
          w.bounds.width >= 64 &&
          w.bounds.height >= 48,
      )
      .sort(
        (a, b) => Number(b.onScreen) - Number(a.onScreen) || area(b) - area(a),
      )
      .slice(0, 5)
      .map((w) => w.windowId);
  }
  if (!ids.length)
    throw Error("No matching app window. Open the app or specify a windowId.");
  const rejected: string[] = [];
  for (const id of ids) {
    const shot = await run("shot", { windowId: id, bundleId });
    let keep = false;
    try {
      const quality = await windowQuality(shot.filePath);
      if (!quality.reason) {
        keep = true;
        return { ...shot, quality, skippedWindows: rejected.length };
      }
      rejected.push(quality.reason);
      // A solid-color window may be intentional. Do not switch documents.
      if (quality.reason === "uniform") break;
    } finally {
      if (!keep) await rm(shot.filePath, { force: true });
    }
  }
  throw Error(
    "No usable window image (" +
      rejected.join(", ") +
      "). Bring the intended window forward or specify another windowId.",
  );
}
