export interface UserContext {
  context?: string;
  expectedBehavior?: string;
  suspectedIssue?: string;
  focusArea?: string;
  conversationSummary?: string;
}

export interface MotionPhaseSummary {
  startTime: number;
  endTime: number;
  direction: string;
  avgAngle: number;
  avgSpeed: number;
  changeCount: number;
}

export interface ObjectiveObservation {
  headline: string;
  facts: string[];
  timeline: string[];
  evidenceToInspect: string[];
}

export interface TargetedAnalysis {
  hasUserContext: boolean;
  needsUserContext: boolean;
  inferredObjectives: string[];
  analysisPlan: string[];
  findings: string[];
  confidence: "low" | "medium" | "high";
  suggestedQuestion?: string;
  confirmationPrompt: string;
  nextAction: "ask_user_context" | "confirm_issue" | "inspect_artifacts" | "propose_code_changes";
}

export interface DiagnosticInput {
  userContext: UserContext;
  warnings?: string[];
  changesDetected: number;
  totalFrames: number;
  duration: number;
  sampleInterval: number;
  phaseSummary?: string[];
  motionTimeline?: MotionPhaseSummary[];
  visualBehavior?: {
    animationSegments?: Array<{
      startTime: number;
      endTime: number;
      duration: number;
      avgSpeed: number;
      direction: string;
      frameCount: number;
    }>;
    smoothnessScore?: number;
    janks?: Array<{
      time: number;
      changePercent: number;
      avgChangePercent: number;
      severity: string;
    }>;
    layoutShifts?: Array<{
      time: number;
      changePercent: number;
    }>;
    hasFlicker?: boolean;
  };
  previewPath?: string | null;
  storyboardPaths?: string[];
  keyChangeMosaicPaths?: string[];
  comparisonPaths?: string[];
  spatialDiagnostics?: {
    changesAnalyzed?: number;
    localJumpEvents?: Array<{
      timestamp?: number;
      localJumpScore?: number;
      summary?: string;
    }>;
    summaryLines?: string[];
  };
}

export function normalizeUserContext(input: Partial<UserContext>): UserContext {
  return {
    context: cleanText(input.context),
    expectedBehavior: cleanText(input.expectedBehavior),
    suspectedIssue: cleanText(input.suspectedIssue),
    focusArea: cleanText(input.focusArea),
    conversationSummary: cleanText(input.conversationSummary),
  };
}

export function mergeUserContext(base: UserContext, update: UserContext): UserContext {
  return {
    context: joinContext(base.context, update.context),
    expectedBehavior: update.expectedBehavior || base.expectedBehavior,
    suspectedIssue: update.suspectedIssue || base.suspectedIssue,
    focusArea: update.focusArea || base.focusArea,
    conversationSummary: joinContext(base.conversationSummary, update.conversationSummary),
  };
}

export function hasUserContext(context: UserContext): boolean {
  return Boolean(
    context.context ||
    context.expectedBehavior ||
    context.suspectedIssue ||
    context.focusArea ||
    context.conversationSummary
  );
}

export function buildDiagnosticInterpretation(input: DiagnosticInput): {
  objectiveObservation: ObjectiveObservation;
  targetedAnalysis: TargetedAnalysis;
} {
  const objectiveObservation = buildObjectiveObservation(input);
  const targetedAnalysis = buildTargetedAnalysis(input);
  return { objectiveObservation, targetedAnalysis };
}

function cleanText(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

function joinContext(existing: string | undefined, next: string | undefined): string | undefined {
  if (!existing) return next;
  if (!next) return existing;
  if (existing.includes(next)) return existing;
  return `${existing}\n\n${next}`;
}

function allContextText(context: UserContext): string {
  return [
    context.context,
    context.expectedBehavior,
    context.suspectedIssue,
    context.focusArea,
    context.conversationSummary,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

function inferObjectives(context: UserContext): string[] {
  const text = allContextText(context);
  if (!text) return ["unknown"];

  const objectives = new Set<string>();
  if (/(卡|卡顿|顿挫|不流畅|掉帧|慢|jank|lag|stutter|smooth|fps|performance)/i.test(text)) {
    objectives.add("smoothness");
  }
  if (/(闪|闪烁|抖|flicker|flash|blink|jitter)/i.test(text)) {
    objectives.add("flicker");
  }
  if (/(错位|跳|位移|布局|对齐|挤|遮挡|layout|shift|align|overflow|overlap)/i.test(text)) {
    objectives.add("layout_shift");
  }
  if (/(方向|滑入|滑出|展开|收起|动画|transition|animation|direction|slide|expand|collapse)/i.test(text)) {
    objectives.add("animation_direction");
  }
  if (/(点击|保存|提交|加载|成功|失败|状态|没有反应|没反应|state|click|submit|save|loading|toast|modal)/i.test(text)) {
    objectives.add("state_change");
  }
  if (/(样式|视觉|颜色|间距|层级|美观|设计|style|visual|spacing|color|hierarchy)/i.test(text)) {
    objectives.add("visual_review");
  }

  if (objectives.size === 0) objectives.add("general_visual_diagnosis");
  return [...objectives];
}

function buildObjectiveObservation(input: DiagnosticInput): ObjectiveObservation {
  const warnings = input.warnings || [];
  const phaseLines = input.phaseSummary || [];
  const visualBehavior = input.visualBehavior || {};
  const motionTimeline = input.motionTimeline || [];
  const smoothness = visualBehavior.smoothnessScore;
  const animationCount = visualBehavior.animationSegments?.length || 0;
  const jankCount = visualBehavior.janks?.length || 0;
  const layoutShiftCount = visualBehavior.layoutShifts?.length || 0;

  const headline = input.changesDetected > 0
    ? `The recording contains ${input.changesDetected} significant visual change(s) over ${input.duration.toFixed(1)}s.`
    : `The recording is mostly static over ${input.duration.toFixed(1)}s at the current sampling rate.`;

  const facts = [
    `Sampled ${input.totalFrames} frame(s) every ${input.sampleInterval}ms.`,
    `Detected ${animationCount} continuous animation segment(s), ${jankCount} jank event(s), and ${layoutShiftCount} layout-shift-like event(s).`,
  ];

  if (typeof smoothness === "number") {
    facts.push(`Smoothness score: ${smoothness}/100.`);
  }
  if (visualBehavior.hasFlicker) {
    facts.push("Post-animation flicker signal is present.");
  }
  if (motionTimeline.length > 0) {
    const primaryMotion = motionTimeline[0]!;
    facts.push(`Primary motion cue: ${primaryMotion.direction}, around ${primaryMotion.avgSpeed.toFixed(0)} px/s.`);
  }
  if (input.spatialDiagnostics?.changesAnalyzed) {
    facts.push(`Spatial detector analyzed ${input.spatialDiagnostics.changesAnalyzed} high-signal change frame(s).`);
  }
  if (input.spatialDiagnostics?.localJumpEvents?.length) {
    facts.push(`${input.spatialDiagnostics.localJumpEvents.length} localized jump candidate(s) were detected.`);
  }
  if (warnings.length > 0) {
    facts.push(`Capture warnings need attention: ${warnings.length} warning(s).`);
  }

  const evidenceToInspect: string[] = [];
  if (input.previewPath) evidenceToInspect.push(`Preview video: ${input.previewPath}`);
  if (input.storyboardPaths?.length) evidenceToInspect.push(`Storyboard page 1: ${input.storyboardPaths[0]}`);
  if (input.keyChangeMosaicPaths?.length) evidenceToInspect.push(`Key changes page 1: ${input.keyChangeMosaicPaths[0]}`);
  if (input.comparisonPaths?.length) evidenceToInspect.push(`Comparison strips: ${input.comparisonPaths.length} file(s).`);
  if (input.spatialDiagnostics?.summaryLines?.length) evidenceToInspect.push("Spatial diagnostics: inspect annotated spatial frames and summary lines.");

  return {
    headline,
    facts,
    timeline: phaseLines.slice(0, 12),
    evidenceToInspect,
  };
}

function buildTargetedAnalysis(input: DiagnosticInput): TargetedAnalysis {
  const userContext = input.userContext;
  const hasContext = hasUserContext(userContext);
  const objectives = inferObjectives(userContext);
  const visualBehavior = input.visualBehavior || {};
  const warnings = input.warnings || [];
  const analysisPlan: string[] = [];
  const findings: string[] = [];

  if (!hasContext) {
    return {
      hasUserContext: false,
      needsUserContext: true,
      inferredObjectives: objectives,
      analysisPlan: [
        "Keep the current objective observation as neutral evidence.",
        "Ask the user what they expected and what felt wrong before making a final diagnosis.",
      ],
      findings: [
        input.changesDetected > 0
          ? "There is enough motion evidence to analyze, but the intended behavior is not known yet."
          : "The capture looks mostly static, but without the user's goal it is unclear whether that is correct or a missed interaction.",
      ],
      confidence: "low",
      suggestedQuestion: "I have the recording evidence. What were you expecting to happen here, and what part feels wrong: smoothness, flicker, layout position, state change, or visual style?",
      confirmationPrompt: "Please describe the expected behavior or suspected issue so the same recording can be analyzed against that goal.",
      nextAction: "ask_user_context",
    };
  }

  if (objectives.includes("smoothness")) {
    analysisPlan.push("Review native timestamps and consecutive crops via video_inspect.");
    const janks = visualBehavior.janks || [];
    if (janks.length > 0) {
      findings.push(`${janks.length} jank-like spike(s) were detected; inspect the listed comparison strips around those timestamps.`);
    }
  }

  if (objectives.includes("flicker")) {
    analysisPlan.push("Check for short residual changes after the main animation settles.");
    findings.push(visualBehavior.hasFlicker
      ? "A flicker-like signal is present after the main motion settles."
      : "No post-animation flicker signal was detected at the current sampling interval.");
  }

  if (objectives.includes("layout_shift")) {
    analysisPlan.push("Use quiet-period layout-shift detection and key before/after strips to inspect unexpected position jumps.");
    const shifts = visualBehavior.layoutShifts || [];
    const localJumps = input.spatialDiagnostics?.localJumpEvents || [];
    findings.push(shifts.length > 0
      ? `${shifts.length} layout-shift-like event(s) were detected after quiet periods.`
      : "No layout-shift-like event was detected after quiet periods.");
    if (localJumps.length > 0) {
      const strongest = [...localJumps].sort((a, b) => (b.localJumpScore || 0) - (a.localJumpScore || 0))[0]!;
      findings.push(`Spatial detector found ${localJumps.length} localized jump candidate(s); strongest around ${(strongest.timestamp || 0).toFixed(2)}s with score ${strongest.localJumpScore || 0}/100.`);
    }
  }

  if (objectives.includes("animation_direction")) {
    analysisPlan.push("Use motion timeline direction and speed to check whether the transition moves the expected way.");
    const motionTimeline = input.motionTimeline || [];
    if (motionTimeline.length > 0) {
      findings.push(`Dominant motion starts as ${motionTimeline[0]!.direction} at about ${motionTimeline[0]!.avgSpeed.toFixed(0)} px/s.`);
    } else {
      findings.push("No reliable directional motion was detected.");
    }
  }

  if (objectives.includes("state_change")) {
    analysisPlan.push("Compare the beginning, largest-change frames, and ending state to verify whether the expected UI state appears.");
    findings.push(input.changesDetected > 0
      ? "The recording contains visible state changes; compare the first frame, key-change mosaic, and final frame against the expected state."
      : "No visible state change was detected; if a click or save action was expected, this may indicate no response or the wrong capture region.");
  }

  if (objectives.includes("visual_review") || objectives.includes("general_visual_diagnosis")) {
    analysisPlan.push("Use storyboard and key-change mosaics for visual hierarchy, spacing, overlap, and final-state review.");
    findings.push("The report keeps visual evidence ready for the CLI model to inspect semantically: UI elements, spacing, overlap, and visual hierarchy.");
  }
  if (input.spatialDiagnostics?.summaryLines?.length) {
    analysisPlan.push("Use spatial diagnostics to inspect changed regions, local jumps, and before/after alignment hints.");
    findings.push(...input.spatialDiagnostics.summaryLines.slice(0, 3));
  }

  if (warnings.length > 0) {
    findings.unshift("Capture quality warnings are present; resolve those before trusting visual diagnosis.");
  }
  if (analysisPlan.length === 0) {
    analysisPlan.push("Run a general visual diagnosis using storyboard, key changes, and motion metrics.");
  }
  if (findings.length === 0) {
    findings.push("No specific issue type was inferred from the supplied context; inspect the neutral observation first.");
  }

  const confidence = warnings.length > 0 || !input.changesDetected ? "low" : "medium";
  return {
    hasUserContext: true,
    needsUserContext: false,
    inferredObjectives: objectives,
    analysisPlan,
    findings,
    confidence,
    confirmationPrompt: "Does this match the issue you meant? If not, describe the exact area or moment and run refine_analysis on the same artifact directory.",
    nextAction: "confirm_issue",
  };
}
