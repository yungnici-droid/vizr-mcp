#!/usr/bin/env node

import { inspectSchema, inspectVideo } from "./tools/inspect.js";
import sharp from "sharp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { handleScreenshot } from "./tools/screenshot.js";
import { handleRecord } from "./tools/record.js";
import { handleRecordAndAnalyze } from "./tools/recordAndAnalyze.js";
import { handleAnalyze } from "./tools/analyze.js";
import { handleRefineAnalysis } from "./tools/refineAnalysis.js";
import { handleAnnotateSemantics } from "./tools/annotateSemantics.js";
import { handleConfigure } from "./tools/configure.js";
import { handleCleanup } from "./tools/cleanup.js";
import { handleDoctor } from "./tools/doctor.js";

const server = new McpServer({
  name: "vizr",
  version: "0.1.0",
}, {
  instructions: "Vizr provides local UI evidence. First check setup with doctor. For screenshots use screenshot. To investigate transitions use record then video_inspect overview, then inspect consecutive crops at native timestamps. Explain capture controls before starting. Only capture when the user requests it. Never infer dropped render frames from pixel deltas alone.",
});

function toolResponse(message: string, result?: Record<string, unknown>) {
  return {
    content: [
      {
        type: "text" as const,
        text: message,
      },
    ],
    ...(result ? { structuredContent: result } : {}),
  };
}

const userContextParams = {
  context: z
    .string()
    .optional()
    .describe(
      "Natural-language user goal, expected behavior, or suspected issue from the current request.",
    ),
  expectedBehavior: z
    .string()
    .optional()
    .describe("What the user expects the UI to do or look like."),
  suspectedIssue: z
    .string()
    .optional()
    .describe(
      "What the user thinks may be wrong, such as stutter, flicker, layout shift, or wrong state.",
    ),
  focusArea: z
    .string()
    .optional()
    .describe("Specific screen area, element, or moment to focus on."),
  conversationSummary: z
    .string()
    .optional()
    .describe(
      "Short summary of relevant prior conversation extracted by the host AI.",
    ),
};

server.tool(
  "video_inspect",
  "Review UI evidence directly as ordered PNGs. Start with overview (native cadence, downscaled), then frames around events or compare two times. Crop with source pixel region. Follow nextStart. Check timing, spacing, motion, colors and transient state against the user's goal. Distinguish evidence from possible causes.",
  inspectSchema,
  async (params) => {
    try {
      return await inspectVideo(params);
    } catch (error) {
      return { ...toolResponse(String(error)), isError: true };
    }
  },
);

const captureOptions = {
  delaySeconds: z
    .number()
    .int()
    .min(0)
    .max(30)
    .optional()
    .describe("macOS delay after selection or trigger"),
  waitForTrigger: z
    .boolean()
    .optional()
    .describe(
      "macOS wait for Control+Option+V after selection. Tell user before calling.",
    ),
  reuseRegion: z
    .boolean()
    .optional()
    .describe("macOS reuse last confirmed region in this server session"),
};

// --- Tool: screenshot ---
server.tool(
  "screenshot",
  "Capture UI as inline PNG and original file. macOS region or window, Windows full primary screen. For transient menus explain shortcuts before using waitForTrigger.",
  {
    ...userContextParams,
    ...captureOptions,
    filename: z
      .string()
      .regex(/^[^/\\:]+$/u)
      .optional(),
    window: z
      .boolean()
      .optional()
      .describe("macOS interactive window picker, single shot only"),
    count: z
      .number()
      .int()
      .min(1)
      .max(6)
      .default(1)
      .describe(
        "macOS repeat the selected region. Each shot uses the same trigger or delay.",
      ),
  },
  async (params) => {
    if (
      params.window &&
      (params.count > 1 ||
        params.reuseRegion ||
        params.waitForTrigger ||
        params.delaySeconds)
    ) {
      throw Error("Window picker requires a single immediate shot");
    }
    if (process.platform !== "darwin" && (params.window || params.count > 1))
      throw Error("Window and burst require macOS");
    const content: (
      | { type: "text"; text: string }
      | { type: "image"; mimeType: string; data: string }
    )[] = [];
    const shots: Record<string, unknown>[] = [];
    for (let i = 0; i < params.count; i++) {
      const shot = await handleScreenshot({
        ...params,
        reuseRegion: i > 0 || params.reuseRegion,
        filename:
          params.filename && params.count > 1
            ? params.filename + "-" + (i + 1)
            : params.filename,
      });
      content.push({ type: "text", text: shot.message });
      if (!shot.filePath)
        return {
          content,
          isError: !shot.success,
          structuredContent: { shots, captured: shots.length },
        };
      shots.push(shot.result!);
      const size = params.count > 1 ? 900 : 1600;
      const png = await sharp(shot.filePath)
        .resize({
          width: size,
          height: size,
          fit: "inside",
          withoutEnlargement: true,
        })
        .png()
        .toBuffer();
      content.push({
        type: "image",
        mimeType: "image/png",
        data: png.toString("base64"),
      });
    }
    return {
      content,
      structuredContent:
        params.count === 1 ? shots[0]! : { shots, captured: shots.length },
    };
  },
);

// --- Tool: record ---
server.tool(
  "record",
  "Record UI (录屏). Windows full desktop. On macOS explain Control+Option+V stop, P pause/resume, M mark, Escape cancel (same modifiers). Pass current user goal or prior conversation into context fields. After recording, call video_inspect for native timing and inline images. If analyze returns needsUserContext=true, ask its suggestedQuestion and then call refine_analysis on the same artifactDir.",
  {
    duration: z
      .number()
      .optional()
      .describe(
        "Recording duration in seconds (Windows only — macOS records until Control+Option+V or click). Default: 10.",
      ),
    filename: z
      .string()
      .regex(/^[^/\\:]+$/u, "Use a file name without directories")
      .optional()
      .describe(
        "Custom filename (without extension). Defaults to timestamp-based name.",
      ),
    ...userContextParams,
    ...captureOptions,
  },
  async (params) => {
    const result = await handleRecord({
      duration: params.duration,
      delaySeconds: params.delaySeconds,
      waitForTrigger: params.waitForTrigger,
      reuseRegion: params.reuseRegion,
      filename: params.filename,
      context: params.context,
      expectedBehavior: params.expectedBehavior,
      suspectedIssue: params.suspectedIssue,
      focusArea: params.focusArea,
      conversationSummary: params.conversationSummary,
    });
    return toolResponse(result.message, result.result);
  },
);

// --- Tool: analyze ---
server.tool(
  "analyze",
  "Analyze a recorded video as a Vizr visual diagnosis session. Extracts frames, visual changes, motion direction, pixel-change spikes, possible layout shifts and flicker, and creates objectiveObservation, targetedAnalysis, metadata.json, summary.md, report.html, preview video, storyboard, and key-change evidence. The host AI should pass context from the current conversation when available. If needsUserContext=true, ask suggestedQuestion and then call refine_analysis with the user's clarification. If needsUserContext=false, read report.html/storyboard/key changes, explain the likely issue in simple user-facing language, and ask the user to confirm before proposing code changes.",
  {
    videoPath: z
      .string()
      .describe("Absolute path to the video file to analyze."),
    ...userContextParams,
    sampleInterval: z
      .number()
      .optional()
      .describe(
        "Frame sample interval in milliseconds. Default: 100. Lower values capture more detail (e.g., 33 for 30fps, 16 for 60fps).",
      ),
    diffThreshold: z
      .number()
      .optional()
      .describe(
        "Pixel difference threshold 0-1 for detecting changes. Default: 0.1.",
      ),
    changeThresholdPercent: z
      .number()
      .optional()
      .describe(
        "Minimum percentage of changed pixels to count as a significant change. Default: 0.5.",
      ),
    maxStoryboardFrames: z
      .number()
      .optional()
      .describe(
        "Maximum number of frames to include in the continuous storyboard timeline. Default: 72.",
      ),
  },
  async (params) => {
    const result = await handleAnalyze({
      videoPath: params.videoPath,
      context: params.context,
      expectedBehavior: params.expectedBehavior,
      suspectedIssue: params.suspectedIssue,
      focusArea: params.focusArea,
      conversationSummary: params.conversationSummary,
      sampleInterval: params.sampleInterval,
      diffThreshold: params.diffThreshold,
      changeThresholdPercent: params.changeThresholdPercent,
      maxStoryboardFrames: params.maxStoryboardFrames,
    });
    return toolResponse(result.message, result.result);
  },
);

// --- Tool: record_and_analyze ---
server.tool(
  "record_and_analyze",
  "Record a screen region, then automatically analyze the resulting video as a visual diagnosis session. For detailed UI inspection prefer record followed by video_inspect. Pass context from the current conversation when available. Returns recording path, sessionId, artifactDir, metadata.json, summary.md, report.html, preview.mp4, storyboard images, key-change images, needsUserContext, suggestedQuestion, warnings, and structured result JSON.",
  {
    duration: z
      .number()
      .optional()
      .describe(
        "Recording duration in seconds (Windows only — macOS records until user clicks the stop indicator). Default: 10.",
      ),
    filename: z
      .string()
      .regex(/^[^/\\:]+$/u, "Use a file name without directories")
      .optional()
      .describe(
        "Custom recording filename (without extension). Defaults to timestamp-based name.",
      ),
    ...userContextParams,
    sampleInterval: z
      .number()
      .optional()
      .describe("Frame sample interval in milliseconds. Default: 100."),
    diffThreshold: z
      .number()
      .optional()
      .describe(
        "Pixel difference threshold 0-1 for detecting changes. Default: 0.1.",
      ),
    changeThresholdPercent: z
      .number()
      .optional()
      .describe(
        "Minimum percentage of changed pixels to count as a significant change. Default: 0.5.",
      ),
    maxStoryboardFrames: z
      .number()
      .optional()
      .describe(
        "Maximum number of frames to include in the continuous storyboard timeline. Default: 72.",
      ),
    ...captureOptions,
  },
  async (params) => {
    const result = await handleRecordAndAnalyze({
      duration: params.duration,
      delaySeconds: params.delaySeconds,
      waitForTrigger: params.waitForTrigger,
      reuseRegion: params.reuseRegion,
      filename: params.filename,
      context: params.context,
      expectedBehavior: params.expectedBehavior,
      suspectedIssue: params.suspectedIssue,
      focusArea: params.focusArea,
      conversationSummary: params.conversationSummary,
      sampleInterval: params.sampleInterval,
      diffThreshold: params.diffThreshold,
      changeThresholdPercent: params.changeThresholdPercent,
      maxStoryboardFrames: params.maxStoryboardFrames,
    });
    return toolResponse(result.message, result.result);
  },
);

// --- Tool: refine_analysis ---
server.tool(
  "refine_analysis",
  "Refine an existing Vizr visual diagnosis using user clarification or conversation context. Use this after analyze or record_and_analyze when the first pass needs the user's expected behavior, suspected issue, focus area, or confirmation. Reuses the existing artifact directory and updates metadata.json, report.html, and a refinement note.",
  {
    artifactDir: z
      .string()
      .describe(
        "Artifact directory returned by analyze or record_and_analyze.",
      ),
    ...userContextParams,
  },
  async (params) => {
    const result = await handleRefineAnalysis({
      artifactDir: params.artifactDir,
      context: params.context,
      expectedBehavior: params.expectedBehavior,
      suspectedIssue: params.suspectedIssue,
      focusArea: params.focusArea,
      conversationSummary: params.conversationSummary,
    });
    return toolResponse(result.message, result.result);
  },
);

// --- Tool: annotate_semantics ---
server.tool(
  "annotate_semantics",
  "Write semantic labels back into an existing Vizr analysis. The host multimodal model should inspect semantic_prompt.md and candidate crop images, then call this tool to label candidates as UI objects such as toast, button, modal, menu, input, list item, loading indicator, or unknown. Updates metadata.json, semantic_annotations.json, and report.html.",
  {
    artifactDir: z
      .string()
      .describe(
        "Artifact directory returned by analyze or record_and_analyze.",
      ),
    annotations: z
      .array(
        z.object({
          candidateId: z
            .string()
            .describe("Candidate id from semantic_prompt.md, e.g. C1R1."),
          label: z
            .string()
            .describe(
              "Human-readable UI object label, e.g. 'Save success toast'.",
            ),
          uiType: z
            .string()
            .optional()
            .describe(
              "UI type such as toast, button, modal, menu, input, list item, overlay, or unknown.",
            ),
          visibleText: z
            .string()
            .optional()
            .describe("Visible text recognized in the crop, if any."),
          stateBefore: z
            .string()
            .optional()
            .describe("What this UI object looked like before the change."),
          stateAfter: z
            .string()
            .optional()
            .describe("What this UI object looked like after the change."),
          relevance: z
            .string()
            .optional()
            .describe(
              "How this object relates to the user's suspected issue or expected behavior.",
            ),
          confidence: z
            .enum(["low", "medium", "high"])
            .optional()
            .describe("Confidence of this semantic label."),
          notes: z
            .string()
            .optional()
            .describe("Short evidence note from the host model."),
        }),
      )
      .describe("Semantic annotations for one or more candidate regions."),
    summary: z
      .string()
      .optional()
      .describe("Plain-language summary of the semantic interpretation."),
  },
  async (params) => {
    const result = await handleAnnotateSemantics({
      artifactDir: params.artifactDir,
      annotations: params.annotations,
      summary: params.summary,
    });
    return toolResponse(result.message, result.result);
  },
);

// --- Tool: configure ---
server.tool(
  "configure",
  "View or modify Vizr configuration (配置/设置) (screenshot directory, recording directory, artifact directory, sample interval, cleanup settings).",
  {
    action: z
      .enum(["get", "set"])
      .describe("'get' to view current config, 'set' to modify a setting."),
    key: z
      .string()
      .optional()
      .describe(
        "Config key to set (e.g., 'screenshotDir', 'sampleInterval', 'artifactDir').",
      ),
    value: z.string().optional().describe("New value for the config key."),
  },
  async (params) => {
    const result = await handleConfigure({
      action: params.action,
      key: params.key,
      value: params.value,
    });
    return {
      content: [
        {
          type: "text" as const,
          text: result.message,
        },
      ],
    };
  },
);

// --- Tool: cleanup ---
server.tool(
  "cleanup",
  "Manage Vizr storage (清理/存储) — view disk usage or clean up old files. Use 'status' to see how much space screenshots, recordings, and analysis artifacts are using. Use 'clean' to remove old files by date, retention days, or size limit. Always does a dry run first (preview what would be deleted) — set dryRun=false to actually delete after user confirms.",
  {
    action: z
      .enum(["status", "clean"])
      .describe("'status' to view storage usage, 'clean' to remove old files."),
    target: z
      .enum(["screenshots", "recordings", "analysis", "all"])
      .optional()
      .describe(
        "What to clean. 'analysis' = extracted frames, diffs, mosaics (regenerable). Default: 'analysis'.",
      ),
    mode: z
      .enum(["before_date", "keep_days", "keep_size"])
      .optional()
      .describe(
        "Cleanup mode: 'before_date' = delete before a date, 'keep_days' = keep last N days, 'keep_size' = keep newest files up to N MB. Default: 'keep_days'.",
      ),
    value: z
      .string()
      .optional()
      .describe(
        "Value for mode: date string (2026-01-01), number of days (7), or size in MB (500). Default: '7'.",
      ),
    dryRun: z
      .boolean()
      .optional()
      .describe(
        "Preview only, don't delete. Default: true. Set to false to actually execute after confirming the preview.",
      ),
  },
  async (params) => {
    const result = await handleCleanup({
      action: params.action,
      target: params.target,
      mode: params.mode,
      value: params.value,
      dryRun: params.dryRun,
    });
    return {
      content: [
        {
          type: "text" as const,
          text: result.message,
        },
      ],
    };
  },
);

// --- Tool: doctor ---
server.tool(
  "doctor",
  "Check whether Vizr is ready to capture and analyze visual context. Verifies platform support, Node.js, ffmpeg, ffprobe, output directories, and platform-specific capture helpers. Use this when screenshot, recording, or analysis fails, or before first setup.",
  {
    verbose: z
      .boolean()
      .optional()
      .describe("When true, include successful checks too. Default: false."),
  },
  async (params) => {
    const result = await handleDoctor({ verbose: params.verbose });
    return {
      content: [
        {
          type: "text" as const,
          text: result.message,
        },
      ],
    };
  },
);

// --- Start server ---
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Vizr MCP server error:", error);
  process.exit(1);
});
