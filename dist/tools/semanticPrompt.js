import { writeFileSync } from "fs";
export function writeSemanticPrompt(metadata, outputPath) {
    writeFileSync(outputPath, buildSemanticPrompt(metadata), "utf-8");
}
export function buildSemanticPrompt(metadata) {
    const candidates = metadata.spatialDiagnostics?.semanticCandidates || [];
    const contextLines = Object.entries(metadata.userContext || {})
        .filter(([, value]) => typeof value === "string" && value.trim())
        .map(([key, value]) => `- ${key}: ${value}`);
    return [
        `# Vizr Semantic Annotation Prompt`,
        ``,
        `You are the host multimodal coding model. Vizr has already computed visual evidence from the recording. Your job is to inspect the listed crop images and identify what UI element or state each candidate likely represents.`,
        ``,
        `Do not infer from coordinates alone. Read the crop images visually. Use visible text, UI shape, and before/after state. If a candidate is unclear, mark confidence as "low".`,
        ``,
        `## Session`,
        ``,
        `- Session id: ${metadata.sessionId || "unknown"}`,
        `- Artifact directory: ${metadata.artifactDir || "unknown"}`,
        ``,
        `## User Context`,
        ``,
        ...(contextLines.length > 0 ? contextLines : [`- Not provided`]),
        ``,
        `## Return Format`,
        ``,
        `After inspecting the images, call the MCP tool annotate_semantics with this shape:`,
        ``,
        "```json",
        JSON.stringify({
            artifactDir: metadata.artifactDir || "/absolute/path/to/artifact",
            annotations: [
                {
                    candidateId: "C1R1",
                    label: "Save success toast",
                    uiType: "toast",
                    visibleText: "Saved",
                    stateBefore: "not visible",
                    stateAfter: "appears then flickers",
                    relevance: "matches the user's suspected flicker issue",
                    confidence: "high",
                    notes: "Optional short evidence note"
                }
            ],
            summary: "Short plain-language summary of what these regions are."
        }, null, 2),
        "```",
        ``,
        `Allowed confidence values: "low", "medium", "high".`,
        ``,
        `## Candidates`,
        ``,
        ...(candidates.length > 0
            ? candidates.flatMap((candidate) => [
                `### ${candidate.id || "unknown"}`,
                ``,
                candidate.evidenceSummary ? `- Evidence: ${candidate.evidenceSummary}` : `- Evidence: not provided`,
                `- Time: ${typeof candidate.timestamp === "number" ? `${candidate.timestamp.toFixed(2)}s` : "unknown"}`,
                candidate.boundingBox
                    ? `- Bounding box: x=${candidate.boundingBox.x}, y=${candidate.boundingBox.y}, width=${candidate.boundingBox.width}, height=${candidate.boundingBox.height}`
                    : `- Bounding box: unknown`,
                candidate.beforeCropPath ? `- Before crop: ${candidate.beforeCropPath}` : "",
                candidate.afterCropPath ? `- After crop: ${candidate.afterCropPath}` : "",
                candidate.diffCropPath ? `- Diff crop: ${candidate.diffCropPath}` : "",
                candidate.annotationPath ? `- Annotated frame: ${candidate.annotationPath}` : "",
                ``,
            ].filter(Boolean))
            : [`No semantic candidates were generated.`, ``]),
    ].join("\n");
}
//# sourceMappingURL=semanticPrompt.js.map