export interface SemanticAnnotation {
  candidateId: string;
  label: string;
  uiType?: string;
  visibleText?: string;
  stateBefore?: string;
  stateAfter?: string;
  relevance?: string;
  confidence?: "low" | "medium" | "high";
  notes?: string;
}

export interface SemanticSummary {
  annotatedCount: number;
  highConfidenceCount: number;
  lines: string[];
}

export function normalizeSemanticAnnotations(
  annotations: SemanticAnnotation[],
  validCandidateIds: Set<string>
): { annotations: SemanticAnnotation[]; warnings: string[] } {
  const warnings: string[] = [];
  const normalized: SemanticAnnotation[] = [];
  const seen = new Set<string>();

  for (const annotation of annotations) {
    const candidateId = clean(annotation.candidateId);
    if (!candidateId) {
      warnings.push("Skipped semantic annotation without candidateId.");
      continue;
    }
    if (!validCandidateIds.has(candidateId)) {
      warnings.push(`Skipped semantic annotation for unknown candidateId: ${candidateId}.`);
      continue;
    }
    if (seen.has(candidateId)) {
      warnings.push(`Duplicate semantic annotation for candidateId ${candidateId}; keeping the last one.`);
      const index = normalized.findIndex((item) => item.candidateId === candidateId);
      if (index >= 0) normalized.splice(index, 1);
    }
    seen.add(candidateId);
    normalized.push({
      candidateId,
      label: clean(annotation.label) || "Unlabeled UI region",
      uiType: clean(annotation.uiType),
      visibleText: clean(annotation.visibleText),
      stateBefore: clean(annotation.stateBefore),
      stateAfter: clean(annotation.stateAfter),
      relevance: clean(annotation.relevance),
      confidence: normalizeConfidence(annotation.confidence),
      notes: clean(annotation.notes),
    });
  }

  return { annotations: normalized, warnings };
}

export function buildSemanticSummary(annotations: SemanticAnnotation[]): SemanticSummary {
  if (annotations.length === 0) {
    return {
      annotatedCount: 0,
      highConfidenceCount: 0,
      lines: ["No semantic annotations have been added yet."],
    };
  }

  const highConfidenceCount = annotations.filter((annotation) => annotation.confidence === "high").length;
  const lines = annotations.slice(0, 12).map((annotation) => {
    const type = annotation.uiType ? ` (${annotation.uiType})` : "";
    const text = annotation.visibleText ? `, text: "${annotation.visibleText}"` : "";
    const state = annotation.stateAfter ? `, after: ${annotation.stateAfter}` : "";
    const relevance = annotation.relevance ? `, relevance: ${annotation.relevance}` : "";
    return `${annotation.candidateId}: ${annotation.label}${type}${text}${state}${relevance}.`;
  });
  if (annotations.length > 12) {
    lines.push(`Additional semantic annotations omitted from summary: ${annotations.length - 12}.`);
  }

  return {
    annotatedCount: annotations.length,
    highConfidenceCount,
    lines,
  };
}

function clean(value: string | undefined): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  return text || undefined;
}

function normalizeConfidence(value: unknown): "low" | "medium" | "high" | undefined {
  return value === "low" || value === "medium" || value === "high"
    ? value
    : undefined;
}
