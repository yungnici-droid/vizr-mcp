import sharp, { type OverlayOptions } from "sharp";
import { join, dirname, basename, extname } from "path";

export interface MosaicOptions {
  /** Width of each thumbnail in the grid */
  thumbWidth?: number;
  /** Number of columns in the grid */
  columns?: number;
  /** Gap between thumbnails in pixels */
  gap?: number;
  /** Sample interval in ms (for calculating timestamps when timestamps array not provided) */
  sampleIntervalMs?: number;
  /** Custom timestamp array in seconds (one per frame). Overrides sampleIntervalMs calculation. */
  timestamps?: number[];
  /** Max rows per page. When exceeded, mosaic is split into multiple files. Default: 5 */
  maxRows?: number;
}

export interface MosaicResult {
  /** Paths to all generated mosaic pages */
  paths: string[];
  /** Number of pages generated */
  pageCount: number;
}

/**
 * Create timeline mosaic image(s) from a sequence of frame images.
 * Arranges frames in a grid with timestamps.
 * Automatically splits into multiple pages if frames exceed maxRows.
 */
export async function createMosaic(
  framePaths: string[],
  outputPath: string,
  options: MosaicOptions = {}
): Promise<MosaicResult> {
  const {
    thumbWidth = 640,
    columns = 3,
    gap = 4,
    sampleIntervalMs = 100,
    timestamps,
    maxRows = 5,
  } = options;

  if (framePaths.length === 0) {
    throw new Error("No frames provided for mosaic");
  }

  // Get the aspect ratio from the first frame
  const firstMeta = await sharp(framePaths[0]).metadata();
  const aspectRatio =
    firstMeta.width && firstMeta.height
      ? firstMeta.height / firstMeta.width
      : 0.5625; // 16:9 fallback
  const thumbHeight = Math.round(thumbWidth * aspectRatio);

  const labelHeight = 20;
  const cellWidth = thumbWidth + gap;
  const cellHeight = thumbHeight + labelHeight + gap;
  const framesPerPage = columns * maxRows;

  // Split frames into pages
  const pageCount = Math.ceil(framePaths.length / framesPerPage);
  const outputDir = dirname(outputPath);
  const outputBase = basename(outputPath, extname(outputPath));
  const outputExt = extname(outputPath);

  const resultPaths: string[] = [];

  for (let page = 0; page < pageCount; page++) {
    const startIdx = page * framesPerPage;
    const endIdx = Math.min(startIdx + framesPerPage, framePaths.length);
    const pageFrames = framePaths.slice(startIdx, endIdx);

    const rows = Math.ceil(pageFrames.length / columns);
    const totalWidth = cellWidth * columns + gap;
    const totalHeight = cellHeight * rows + gap;

    const composites: OverlayOptions[] = [];

    for (let i = 0; i < pageFrames.length; i++) {
      const col = i % columns;
      const row = Math.floor(i / columns);
      const x = gap + col * cellWidth;
      const y = gap + row * cellHeight;

      // Resize frame to thumbnail
      const thumb = await sharp(pageFrames[i])
        .resize(thumbWidth, thumbHeight, { fit: "fill" })
        .toBuffer();

      composites.push({
        input: thumb,
        left: x,
        top: y + labelHeight,
      });

      // Timestamp label
      const globalIdx = startIdx + i;
      const timeSec = timestamps
        ? timestamps[globalIdx]?.toFixed(2) ?? "?.??s"
        : ((globalIdx * sampleIntervalMs) / 1000).toFixed(2);
      const label = `${timeSec}s`;

      const svgLabel = Buffer.from(`
        <svg width="${thumbWidth}" height="${labelHeight}">
          <rect width="${thumbWidth}" height="${labelHeight}" fill="#1a1a1a"/>
          <text x="4" y="14" font-family="monospace" font-size="12" fill="#ffffff">${label}</text>
        </svg>
      `);

      composites.push({
        input: svgLabel,
        left: x,
        top: y,
      });
    }

    // Generate page file path
    const pagePath = pageCount === 1
      ? outputPath
      : join(outputDir, `${outputBase}_${String(page + 1).padStart(2, "0")}${outputExt}`);

    await sharp({
      create: {
        width: totalWidth,
        height: totalHeight,
        channels: 3,
        background: { r: 26, g: 26, b: 26 },
      },
    })
      .composite(composites)
      .png()
      .toFile(pagePath);

    resultPaths.push(pagePath);
  }

  return { paths: resultPaths, pageCount };
}

/**
 * Create a before/after/diff comparison strip for a single change.
 */
export async function createComparisonStrip(
  beforePath: string,
  afterPath: string,
  diffPath: string,
  outputPath: string,
  thumbWidth: number = 400
): Promise<string> {
  const firstMeta = await sharp(beforePath).metadata();
  const aspectRatio =
    firstMeta.width && firstMeta.height
      ? firstMeta.height / firstMeta.width
      : 0.5625;
  const thumbHeight = Math.round(thumbWidth * aspectRatio);

  const labelHeight = 24;
  const gap = 4;
  const totalWidth = thumbWidth * 3 + gap * 4;
  const totalHeight = thumbHeight + labelHeight + gap * 2;

  const labels = ["Before", "After", "Diff"];
  const paths = [beforePath, afterPath, diffPath];
  const composites: OverlayOptions[] = [];

  for (let i = 0; i < 3; i++) {
    const x = gap + i * (thumbWidth + gap);

    // Label
    const svgLabel = Buffer.from(`
      <svg width="${thumbWidth}" height="${labelHeight}">
        <rect width="${thumbWidth}" height="${labelHeight}" fill="#1a1a1a"/>
        <text x="4" y="17" font-family="monospace" font-size="14" fill="#ffffff" font-weight="bold">${labels[i]}</text>
      </svg>
    `);
    composites.push({ input: svgLabel, left: x, top: gap });

    // Image
    const thumb = await sharp(paths[i])
      .resize(thumbWidth, thumbHeight, { fit: "fill" })
      .toBuffer();
    composites.push({ input: thumb, left: x, top: gap + labelHeight });
  }

  await sharp({
    create: {
      width: totalWidth,
      height: totalHeight,
      channels: 3,
      background: { r: 26, g: 26, b: 26 },
    },
  })
    .composite(composites)
    .png()
    .toFile(outputPath);

  return outputPath;
}
