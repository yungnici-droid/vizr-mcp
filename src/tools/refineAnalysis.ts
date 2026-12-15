import { existsSync, readFileSync, writeFileSync } from "fs";
import { basename, join } from "path";
import {
  buildDiagnosticInterpretation,
  mergeUserContext,
  normalizeUserContext,
  type UserContext,
} from "../analysis/diagnostic.js";
import { appendResultJson } from "./result.js";
import { writeDiagnosticHtmlReport } from "./reportHtml.js";

export interface RefineAnalysisParams {
  /** Analysis artifact directory returned by analyze or record_and_analyze */
  artifactDir: string;
  /** New user clarification or follow-up question */
  context?: string;
  /** Expected correct behavior, if known */
  expectedBehavior?: string;
  /** Suspected problem, if known */
  suspectedIssue?: string;
  /** Area or moment the user wants the analysis to focus on */
  focusArea?: string;
  /** Summary extracted by the host AI from the current conversation */
  conversationSummary?: string;
}

export interface RefineAnalysisResponse {
  success: boolean;
  message: string;
  artifactDir?: string;
  metadataPath?: string;
  reportHtmlPath?: string;
  refinementPath?: string;
  result?: Record<string, unknown>;
}

export async function handleRefineAnalysis(
  params: RefineAnalysisParams
): Promise<RefineAnalysisResponse> {
  const metadataPath = join(params.artifactDir, "metadata.json");
  if (!existsSync(metadataPath)) {
    return {
      success: false,
      message: `Analysis metadata not found: ${metadataPath}`,
    };
  }

  let metadata: Record<string, unknown>;
  try {
    metadata = JSON.parse(readFileSync(metadataPath, "utf-8")) as Record<string, unknown>;
  } catch (error) {
    return {
      success: false,
      message: `Could not read analysis metadata: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const updateContext = normalizeUserContext({
    context: params.context,
    expectedBehavior: params.expectedBehavior,
    suspectedIssue: params.suspectedIssue,
    focusArea: params.focusArea,
    conversationSummary: params.conversationSummary,
  });
  const previousContext = normalizeUserContext(asRecord(metadata.userContext));
  const userContext = mergeUserContext(previousContext, updateContext);

  const { objectiveObservation, targetedAnalysis } = buildDiagnosticInterpretation({
    userContext,
    warnings: asStringArray(metadata.warnings),
    changesDetected: asNumber(metadata.changesDetected),
    totalFrames: asNumber(metadata.totalFrames),
    duration: asNumber(metadata.duration),
    sampleInterval: asNumber(metadata.sampleInterval),
    phaseSummary: asStringArray(metadata.phaseSummary),
    motionTimeline: asArray(metadata.motionTimeline),
    visualBehavior: asRecord(metadata.visualBehavior),
    previewPath: asNullableString(metadata.previewPath),
    storyboardPaths: asStringArray(metadata.storyboardPaths),
    keyChangeMosaicPaths: asStringArray(metadata.keyChangeMosaicPaths),
    comparisonPaths: asStringArray(metadata.comparisonPaths),
    spatialDiagnostics: asRecord(metadata.spatialDiagnostics),
  });

  const refinedAt = new Date().toISOString();
  const reportHtmlPath = asNullableString(metadata.reportHtmlPath) || join(params.artifactDir, "report.html");
  const refinementPath = join(params.artifactDir, `refinement_${timestamp()}.md`);
  const revision = {
    refinedAt,
    updateContext,
    targetedAnalysis,
  };
  const revisions = asArray(metadata.revisions);

  const updatedMetadata: Record<string, unknown> = {
    ...metadata,
    userContext,
    objectiveObservation,
    targetedAnalysis,
    needsUserContext: targetedAnalysis.needsUserContext,
    suggestedQuestion: targetedAnalysis.suggestedQuestion || null,
    nextAction: targetedAnalysis.nextAction,
    reportHtmlPath,
    revisions: [...revisions, revision],
    lastRefinedAt: refinedAt,
  };

  writeDiagnosticHtmlReport(updatedMetadata, reportHtmlPath);
  writeFileSync(metadataPath, JSON.stringify(updatedMetadata, null, 2), "utf-8");
  writeFileSync(refinementPath, buildRefinementMarkdown(updatedMetadata, refinementPath), "utf-8");

  const result = {
    kind: "refine_analysis",
    success: true,
    artifactDir: params.artifactDir,
    sessionId: asNullableString(updatedMetadata.sessionId) || basename(params.artifactDir),
    metadataPath,
    reportHtmlPath,
    refinementPath,
    userContext,
    objectiveObservation,
    targetedAnalysis,
    needsUserContext: targetedAnalysis.needsUserContext,
    suggestedQuestion: targetedAnalysis.suggestedQuestion || null,
    nextAction: targetedAnalysis.nextAction,
  };

  const message = [
    `Refined visual diagnosis for: ${params.artifactDir}`,
    ``,
    `Context status: ${targetedAnalysis.needsUserContext ? "still needs user goal" : "ready for user confirmation"}`,
    `Inferred objective(s): ${targetedAnalysis.inferredObjectives.join(", ")}`,
    `Confidence: ${targetedAnalysis.confidence}`,
    ``,
    `Current findings:`,
    ...targetedAnalysis.findings.map((line) => `- ${line}`),
    ``,
    targetedAnalysis.suggestedQuestion ? `Suggested question: ${targetedAnalysis.suggestedQuestion}` : "",
    `Confirmation prompt: ${targetedAnalysis.confirmationPrompt}`,
    ``,
    `Files:`,
    `- Browser report: ${reportHtmlPath}`,
    `- Refinement note: ${refinementPath}`,
    `- Metadata: ${metadataPath}`,
  ].filter(Boolean).join("\n");

  return {
    success: true,
    message: appendResultJson(message, result),
    artifactDir: params.artifactDir,
    metadataPath,
    reportHtmlPath,
    refinementPath,
    result,
  };
}

function buildRefinementMarkdown(metadata: Record<string, unknown>, refinementPath: string): string {
  const targeted = asRecord(metadata.targetedAnalysis);
  const observation = asRecord(metadata.objectiveObservation);
  const userContext = asRecord(metadata.userContext) as UserContext;

  return [
    `# Vizr Refinement`,
    ``,
    `- Refinement file: ${refinementPath}`,
    `- Session id: ${asNullableString(metadata.sessionId) || "unknown"}`,
    ``,
    `## User Context`,
    ``,
    userContext.context ? `- Context: ${userContext.context}` : `- Context: not provided`,
    userContext.expectedBehavior ? `- Expected behavior: ${userContext.expectedBehavior}` : `- Expected behavior: not provided`,
    userContext.suspectedIssue ? `- Suspected issue: ${userContext.suspectedIssue}` : `- Suspected issue: not provided`,
    userContext.focusArea ? `- Focus area: ${userContext.focusArea}` : `- Focus area: not provided`,
    userContext.conversationSummary ? `- Conversation summary: ${userContext.conversationSummary}` : `- Conversation summary: not provided`,
    ``,
    `## Objective Observation`,
    ``,
    asNullableString(observation.headline) || "No objective observation.",
    ...asStringArray(observation.facts).map((line) => `- ${line}`),
    ``,
    `## Targeted Analysis`,
    ``,
    `- Needs user context: ${Boolean(targeted.needsUserContext) ? "yes" : "no"}`,
    `- Inferred objective(s): ${asStringArray(targeted.inferredObjectives).join(", ")}`,
    `- Confidence: ${asNullableString(targeted.confidence) || "unknown"}`,
    ``,
    `### Plan`,
    ``,
    ...asStringArray(targeted.analysisPlan).map((line) => `- ${line}`),
    ``,
    `### Findings`,
    ``,
    ...asStringArray(targeted.findings).map((line) => `- ${line}`),
    ``,
    asNullableString(targeted.suggestedQuestion) ? `Suggested question: ${asNullableString(targeted.suggestedQuestion)}` : "",
    `Confirmation prompt: ${asNullableString(targeted.confirmationPrompt) || "Confirm whether this matches the issue."}`,
  ].filter(Boolean).join("\n");
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function asArray(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item) => typeof item === "string")
    : [];
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}
