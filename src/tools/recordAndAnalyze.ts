import { handleAnalyze, type AnalyzeParams, type AnalyzeResponse } from "./analyze.js";
import { handleRecord, type RecordParams, type RecordResponse } from "./record.js";
import { appendResultJson } from "./result.js";

export interface RecordAndAnalyzeParams extends RecordParams, Omit<AnalyzeParams, "videoPath"> {}

export interface RecordAndAnalyzeResponse {
  success: boolean;
  message: string;
  record?: RecordResponse;
  analysis?: AnalyzeResponse;
  result?: Record<string, unknown>;
}

export async function handleRecordAndAnalyze(
  params: RecordAndAnalyzeParams
): Promise<RecordAndAnalyzeResponse> {
  const record = await handleRecord({
    ...params,
    duration: params.duration,
    filename: params.filename,
    context: params.context,
    expectedBehavior: params.expectedBehavior,
    suspectedIssue: params.suspectedIssue,
    focusArea: params.focusArea,
    conversationSummary: params.conversationSummary,
  });

  if (!record.success || !record.filePath) {
    const result = {
      kind: "record_and_analyze",
      success: false,
      stage: "record",
      record: record.result || {
        success: record.success,
        warnings: record.warnings || [],
      },
    };
    return {
      success: false,
      record,
      result,
      message: appendResultJson(record.message, result),
    };
  }

  const analysis = await handleAnalyze({
    videoPath: record.filePath,
    sampleInterval: params.sampleInterval,
    diffThreshold: params.diffThreshold,
    changeThresholdPercent: params.changeThresholdPercent,
    maxStoryboardFrames: params.maxStoryboardFrames,
    context: params.context,
    expectedBehavior: params.expectedBehavior,
    suspectedIssue: params.suspectedIssue,
    focusArea: params.focusArea,
    conversationSummary: params.conversationSummary,
  });

  const warnings = [
    ...(record.warnings || []),
    ...(analysis.warnings || []),
  ];
  const result = {
    kind: "record_and_analyze",
    success: record.success && analysis.success,
    record: record.result || {
      success: record.success,
      filePath: record.filePath,
      warnings: record.warnings || [],
    },
    analysis: analysis.result || {
      success: analysis.success,
      warnings: analysis.warnings || [],
      summaryPath: analysis.summaryPath,
      previewPath: analysis.previewPath,
      artifactDir: analysis.framesDir,
      metadataPath: analysis.metadataPath,
      reportHtmlPath: analysis.reportHtmlPath,
      semanticPromptPath: analysis.semanticPromptPath,
      sessionId: analysis.sessionId,
      needsUserContext: analysis.needsUserContext,
      spatialAnnotationPaths: analysis.spatialAnnotationPaths,
      spatialDiagnostics: analysis.spatialDiagnostics,
    },
    warnings,
  };

  const message = [
    "Recorded and analyzed visual context.",
    "",
    "Recording:",
    record.message,
    "",
    "Analysis:",
    analysis.message,
  ].join("\n");

  return {
    success: Boolean(result.success),
    record,
    analysis,
    result,
    message: appendResultJson(message, result),
  };
}
