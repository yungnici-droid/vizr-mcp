import { dirname, relative, sep } from "path";
import { pathToFileURL } from "url";
import { writeFileSync } from "fs";

interface DiagnosticMetadata {
  sessionId?: string;
  videoPath?: string;
  duration?: number;
  totalFrames?: number;
  changesDetected?: number;
  warnings?: string[];
  userContext?: Record<string, unknown>;
  objectiveObservation?: {
    headline?: string;
    facts?: string[];
    timeline?: string[];
    evidenceToInspect?: string[];
  };
  targetedAnalysis?: {
    needsUserContext?: boolean;
    inferredObjectives?: string[];
    analysisPlan?: string[];
    findings?: string[];
    confidence?: string;
    suggestedQuestion?: string;
    confirmationPrompt?: string;
    nextAction?: string;
  };
  previewPath?: string | null;
  storyboardPaths?: string[];
  keyChangeMosaicPaths?: string[];
  comparisonPaths?: string[];
  semanticPromptPath?: string;
  semanticAnnotations?: Array<{
    candidateId?: string;
    label?: string;
    uiType?: string;
    visibleText?: string;
    stateBefore?: string;
    stateAfter?: string;
    relevance?: string;
    confidence?: string;
    notes?: string;
  }>;
  semanticSummary?: {
    annotatedCount?: number;
    highConfidenceCount?: number;
    hostSummary?: string;
    lines?: string[];
    annotatedAt?: string;
  };
  spatialAnnotationPaths?: string[];
  spatialDiagnostics?: {
    changesAnalyzed?: number;
    summaryLines?: string[];
    localJumpEvents?: Array<{
      timestamp?: number;
      localJumpScore?: number;
      summary?: string;
      annotationPath?: string;
    }>;
    topChanges?: Array<{
      timestamp?: number;
      changePercent?: number;
      localJumpScore?: number;
      localJumpLikely?: boolean;
      annotationPath?: string;
      summary?: string;
      primaryRegion?: {
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        areaPercent?: number;
      };
      alignment?: {
        dx?: number;
        dy?: number;
        improvementPercent?: number;
        confidence?: string;
      };
    }>;
    semanticCandidates?: Array<{
      id?: string;
      timestamp?: number;
      evidenceSummary?: string;
      beforeCropPath?: string;
      afterCropPath?: string;
      diffCropPath?: string;
      annotationPath?: string;
      boundingBox?: {
        x?: number;
        y?: number;
        width?: number;
        height?: number;
      };
    }>;
    cropPaths?: string[];
  };
  reportHtmlPath?: string;
  generatedAt?: string;
}

export function writeDiagnosticHtmlReport(metadata: DiagnosticMetadata, outputPath: string): void {
  const html = buildDiagnosticHtmlReport(metadata, outputPath);
  writeFileSync(outputPath, html, "utf-8");
}

export function buildDiagnosticHtmlReport(metadata: DiagnosticMetadata, outputPath: string): string {
  const warningItems = metadata.warnings || [];
  const userContext = cleanEntries(metadata.userContext || {});
  const observation = metadata.objectiveObservation || {};
  const targeted = metadata.targetedAnalysis || {};
  const storyboardPaths = metadata.storyboardPaths || [];
  const keyChangePaths = metadata.keyChangeMosaicPaths || [];
  const comparisonPaths = metadata.comparisonPaths || [];
  const spatialAnnotationPaths = metadata.spatialAnnotationPaths || metadata.spatialDiagnostics?.topChanges
    ?.map((change) => change.annotationPath)
    .filter((path): path is string => typeof path === "string") || [];
  const spatialDiagnostics = metadata.spatialDiagnostics || {};
  const semanticCandidates = spatialDiagnostics.semanticCandidates || [];
  const semanticAnnotations = metadata.semanticAnnotations || [];
  const semanticSummary = metadata.semanticSummary || {};

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Vizr Visual Diagnosis</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f6f7f9;
      --panel: #ffffff;
      --text: #1d2430;
      --muted: #667085;
      --line: #d9dee7;
      --accent: #1769aa;
      --warn: #ad5b00;
      --ok: #16794c;
      --radius: 8px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      background: #18202b;
      color: #fff;
      padding: 28px 32px;
    }
    main {
      max-width: 1180px;
      margin: 0 auto;
      padding: 24px 20px 56px;
    }
    h1, h2, h3 { margin: 0; line-height: 1.2; }
    h1 { font-size: 28px; }
    h2 { font-size: 18px; margin-bottom: 12px; }
    h3 { font-size: 15px; margin: 14px 0 8px; }
    p { margin: 0 0 10px; }
    .subtle { color: var(--muted); }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 14px;
      margin-top: 16px;
    }
    .panel {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: var(--radius);
      padding: 16px;
      margin-top: 16px;
    }
    .metric {
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: var(--radius);
      padding: 12px;
    }
    .metric strong {
      display: block;
      font-size: 22px;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      border: 1px solid var(--line);
      border-radius: 999px;
      padding: 3px 9px;
      margin: 2px 4px 2px 0;
      font-size: 12px;
      color: var(--muted);
      background: #fff;
    }
    .status {
      color: ${targeted.needsUserContext ? "var(--warn)" : "var(--ok)"};
      font-weight: 700;
    }
    ul, ol { padding-left: 20px; margin: 8px 0 0; }
    li { margin: 5px 0; }
    code {
      background: #eef2f6;
      border: 1px solid #dde3ec;
      border-radius: 5px;
      padding: 1px 5px;
      font-size: 12px;
    }
    video, img {
      width: 100%;
      max-width: 100%;
      border: 1px solid var(--line);
      border-radius: var(--radius);
      background: #111;
    }
    .media-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 14px;
    }
    .comparison-list {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 10px;
    }
    .file {
      word-break: break-all;
      color: var(--muted);
      font-size: 12px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 8px 0 14px;
      font-size: 13px;
    }
    th, td {
      border-bottom: 1px solid var(--line);
      padding: 7px 6px;
      text-align: left;
      vertical-align: top;
    }
    th { color: var(--muted); font-weight: 700; }
    .empty {
      color: var(--muted);
      border: 1px dashed var(--line);
      border-radius: var(--radius);
      padding: 12px;
    }
  </style>
</head>
<body>
  <header>
    <h1>Vizr Visual Diagnosis</h1>
    <p class="subtle">${escapeHtml(metadata.sessionId || "diagnostic session")}</p>
    <div class="grid">
      <div class="metric"><span>Duration</span><strong>${formatNumber(metadata.duration, 1)}s</strong></div>
      <div class="metric"><span>Frames</span><strong>${metadata.totalFrames ?? "N/A"}</strong></div>
      <div class="metric"><span>Changes</span><strong>${metadata.changesDetected ?? "N/A"}</strong></div>
      <div class="metric"><span>Status</span><strong>${targeted.needsUserContext ? "Needs context" : "Ready to confirm"}</strong></div>
    </div>
  </header>
  <main>
    <section class="panel">
      <h2>Context Alignment</h2>
      <p>Status: <span class="status">${targeted.needsUserContext ? "needs user goal" : "goal available"}</span></p>
      ${userContext.length > 0 ? `<dl>${userContext.map(([key, value]) => `<dt>${escapeHtml(labelize(key))}</dt><dd>${escapeHtml(value)}</dd>`).join("")}</dl>` : `<div class="empty">No user goal has been attached yet. Add context with refine_analysis.</div>`}
      ${targeted.suggestedQuestion ? `<p><strong>Suggested question:</strong> ${escapeHtml(targeted.suggestedQuestion)}</p>` : ""}
    </section>

    <section class="panel">
      <h2>Objective Observation</h2>
      <p>${escapeHtml(observation.headline || "No observation was generated.")}</p>
      ${list(observation.facts)}
      ${observation.timeline?.length ? `<h3>Timeline</h3>${list(observation.timeline)}` : ""}
    </section>

    <section class="panel">
      <h2>Targeted Analysis</h2>
      <p><strong>Confidence:</strong> ${escapeHtml(targeted.confidence || "unknown")}</p>
      ${(targeted.inferredObjectives || []).map((item) => `<span class="badge">${escapeHtml(item)}</span>`).join("")}
      <h3>Plan</h3>
      ${list(targeted.analysisPlan)}
      <h3>Findings</h3>
      ${list(targeted.findings)}
      <h3>Confirm</h3>
      <p>${escapeHtml(targeted.confirmationPrompt || "Confirm whether this matches the issue.")}</p>
    </section>

    ${warningItems.length > 0 ? `<section class="panel"><h2>Warnings</h2>${list(warningItems)}</section>` : ""}

    <section class="panel">
      <h2>Spatial Diagnostics</h2>
      ${list(spatialDiagnostics.summaryLines)}
      ${spatialDiagnostics.localJumpEvents?.length ? `<h3>Local Jump Candidates</h3>${list(spatialDiagnostics.localJumpEvents.map((event) => event.summary || `${formatNumber(event.timestamp, 2)}s score ${event.localJumpScore ?? "N/A"}`))}` : ""}
      ${spatialDiagnostics.topChanges?.length ? `<h3>Measured Changes</h3>${spatialTable(spatialDiagnostics.topChanges)}` : ""}
      <div class="media-grid">
        ${spatialAnnotationPaths.map((path, index) => mediaBlock(`Spatial ${index + 1}`, path, outputPath, false)).join("") || `<div class="empty">No spatial annotations.</div>`}
      </div>
    </section>

    <section class="panel">
      <h2>Semantic Layer</h2>
      ${metadata.semanticPromptPath ? `<p>Prompt for the host multimodal model: <code>${escapeHtml(metadata.semanticPromptPath)}</code></p>` : ""}
      ${semanticAnnotations.length > 0
        ? `<p>${semanticSummary.annotatedCount ?? semanticAnnotations.length} semantic annotation(s), ${semanticSummary.highConfidenceCount ?? 0} high confidence.</p>${semanticSummary.hostSummary ? `<p>${escapeHtml(semanticSummary.hostSummary)}</p>` : ""}${list(semanticSummary.lines)}${semanticAnnotationTable(semanticAnnotations)}`
        : `<div class="empty">No semantic annotations yet. Inspect the candidate crops below and call annotate_semantics to label them.</div>`}
      ${semanticCandidates.length > 0 ? `<h3>Semantic Candidates</h3>${semanticCandidateTable(semanticCandidates)}` : ""}
      <div class="media-grid">
        ${semanticCandidates.slice(0, 12).map((candidate) => candidate.afterCropPath ? mediaBlock(`${candidate.id || "candidate"} after`, candidate.afterCropPath, outputPath, false) : "").join("") || `<div class="empty">No semantic candidate crops.</div>`}
      </div>
    </section>

    <section class="panel">
      <h2>Video Evidence</h2>
      <div class="media-grid">
        ${metadata.previewPath ? mediaBlock("Preview", metadata.previewPath, outputPath, true) : ""}
        ${metadata.videoPath ? mediaBlock("Original recording", metadata.videoPath, outputPath, true) : ""}
      </div>
    </section>

    <section class="panel">
      <h2>Storyboard</h2>
      <div class="media-grid">
        ${storyboardPaths.map((path, index) => mediaBlock(`Storyboard ${index + 1}`, path, outputPath, false)).join("") || `<div class="empty">No storyboard images.</div>`}
      </div>
    </section>

    <section class="panel">
      <h2>Key Changes</h2>
      <div class="media-grid">
        ${keyChangePaths.map((path, index) => mediaBlock(`Key changes ${index + 1}`, path, outputPath, false)).join("") || `<div class="empty">No key-change images.</div>`}
      </div>
    </section>

    <section class="panel">
      <h2>Comparison Strips</h2>
      <div class="comparison-list">
        ${comparisonPaths.slice(0, 12).map((path, index) => mediaBlock(`Change ${index + 1}`, path, outputPath, false)).join("") || `<div class="empty">No comparison strips.</div>`}
      </div>
      ${comparisonPaths.length > 12 ? `<p class="subtle">Showing first 12 of ${comparisonPaths.length} comparison strips.</p>` : ""}
    </section>
  </main>
</body>
</html>`;
}

function mediaBlock(title: string, filePath: string, outputPath: string, isVideo: boolean): string {
  const src = pathReference(filePath, outputPath);
  const file = escapeHtml(filePath);
  return `<figure>
    <figcaption><strong>${escapeHtml(title)}</strong><div class="file">${file}</div></figcaption>
    ${isVideo ? `<video src="${escapeHtml(src)}" controls muted playsinline></video>` : `<img src="${escapeHtml(src)}" alt="${escapeHtml(title)}">`}
  </figure>`;
}

function pathReference(filePath: string, outputPath: string): string {
  const rel = relative(dirname(outputPath), filePath);
  if (!rel.startsWith("..") && !rel.startsWith("/") && rel !== "") {
    return rel.split(sep).join("/");
  }
  return pathToFileURL(filePath).href;
}

function list(items: string[] | undefined): string {
  if (!items || items.length === 0) return `<div class="empty">No items.</div>`;
  return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function spatialTable(changes: NonNullable<DiagnosticMetadata["spatialDiagnostics"]>["topChanges"]): string {
  if (!changes || changes.length === 0) return `<div class="empty">No measured spatial changes.</div>`;
  const rows = changes.slice(0, 12).map((change) => {
    const region = change.primaryRegion;
    const alignment = change.alignment;
    const regionText = region
      ? `${formatNumber(region.width, 0)}x${formatNumber(region.height, 0)} at ${formatNumber(region.x, 0)}, ${formatNumber(region.y, 0)}`
      : "N/A";
    const alignText = alignment
      ? `${formatNumber(alignment.dx, 0)}/${formatNumber(alignment.dy, 0)} px, ${formatNumber(alignment.improvementPercent, 0)}%, ${alignment.confidence || "low"}`
      : "N/A";
    return `<tr>
      <td>${formatNumber(change.timestamp, 2)}s</td>
      <td>${formatNumber(change.changePercent, 1)}%</td>
      <td>${escapeHtml(regionText)}</td>
      <td>${escapeHtml(alignText)}</td>
      <td>${change.localJumpLikely ? "yes" : "no"} (${change.localJumpScore ?? "N/A"})</td>
    </tr>`;
  }).join("");
  return `<table>
    <thead><tr><th>Time</th><th>Changed</th><th>Primary Region</th><th>Alignment</th><th>Local Jump</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function semanticAnnotationTable(annotations: NonNullable<DiagnosticMetadata["semanticAnnotations"]>): string {
  if (!annotations || annotations.length === 0) return `<div class="empty">No semantic annotations.</div>`;
  const rows = annotations.map((annotation) => `<tr>
    <td>${escapeHtml(annotation.candidateId || "N/A")}</td>
    <td>${escapeHtml(annotation.label || "Unlabeled")}</td>
    <td>${escapeHtml(annotation.uiType || "N/A")}</td>
    <td>${escapeHtml(annotation.visibleText || "")}</td>
    <td>${escapeHtml(annotation.stateAfter || "")}</td>
    <td>${escapeHtml(annotation.confidence || "N/A")}</td>
  </tr>`).join("");
  return `<table>
    <thead><tr><th>ID</th><th>Label</th><th>Type</th><th>Text</th><th>After State</th><th>Confidence</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function semanticCandidateTable(candidates: NonNullable<NonNullable<DiagnosticMetadata["spatialDiagnostics"]>["semanticCandidates"]>): string {
  if (!candidates || candidates.length === 0) return `<div class="empty">No semantic candidates.</div>`;
  const rows = candidates.slice(0, 24).map((candidate) => {
    const box = candidate.boundingBox;
    const boxText = box
      ? `${formatNumber(box.width, 0)}x${formatNumber(box.height, 0)} at ${formatNumber(box.x, 0)}, ${formatNumber(box.y, 0)}`
      : "N/A";
    return `<tr>
      <td>${escapeHtml(candidate.id || "N/A")}</td>
      <td>${formatNumber(candidate.timestamp, 2)}s</td>
      <td>${escapeHtml(boxText)}</td>
      <td>${escapeHtml(candidate.beforeCropPath || "")}</td>
      <td>${escapeHtml(candidate.afterCropPath || "")}</td>
    </tr>`;
  }).join("");
  return `<table>
    <thead><tr><th>ID</th><th>Time</th><th>Box</th><th>Before Crop</th><th>After Crop</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function cleanEntries(record: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(record)
    .filter(([, value]) => typeof value === "string" && value.trim().length > 0)
    .map(([key, value]) => [key, String(value)]);
}

function labelize(key: string): string {
  return key.replace(/([A-Z])/g, " $1").replace(/^./, (char) => char.toUpperCase());
}

function formatNumber(value: number | undefined, digits: number): string {
  return typeof value === "number" ? value.toFixed(digits) : "N/A";
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
