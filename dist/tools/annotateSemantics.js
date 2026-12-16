import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { buildSemanticSummary, normalizeSemanticAnnotations, } from "../analysis/semantics.js";
import { appendResultJson } from "./result.js";
import { writeDiagnosticHtmlReport } from "./reportHtml.js";
export async function handleAnnotateSemantics(params) {
    const metadataPath = join(params.artifactDir, "metadata.json");
    if (!existsSync(metadataPath)) {
        return {
            success: false,
            message: `Analysis metadata not found: ${metadataPath}`,
        };
    }
    let metadata;
    try {
        metadata = JSON.parse(readFileSync(metadataPath, "utf-8"));
    }
    catch (error) {
        return {
            success: false,
            message: `Could not read analysis metadata: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
    const candidates = semanticCandidates(metadata);
    const validCandidateIds = new Set(candidates.map((candidate) => candidate.id).filter((id) => typeof id === "string" && id.length > 0));
    if (validCandidateIds.size === 0) {
        return {
            success: false,
            message: "No semantic candidates were found in metadata. Run analyze again with spatial diagnostics enabled.",
        };
    }
    const normalized = normalizeSemanticAnnotations(params.annotations || [], validCandidateIds);
    if (normalized.annotations.length === 0) {
        return {
            success: false,
            message: [
                "No valid semantic annotations were provided.",
                ...normalized.warnings.map((warning) => `- ${warning}`),
            ].join("\n"),
        };
    }
    const existing = Array.isArray(metadata.semanticAnnotations)
        ? metadata.semanticAnnotations
        : [];
    const merged = mergeAnnotations(existing, normalized.annotations);
    const semanticSummary = buildSemanticSummary(merged);
    const semanticAnnotationsPath = join(params.artifactDir, "semantic_annotations.json");
    const reportHtmlPath = asString(metadata.reportHtmlPath) || join(params.artifactDir, "report.html");
    const annotatedAt = new Date().toISOString();
    const updatedMetadata = {
        ...metadata,
        semanticAnnotations: merged,
        semanticSummary: {
            ...semanticSummary,
            hostSummary: clean(params.summary),
            annotatedAt,
            warnings: normalized.warnings,
        },
    };
    writeFileSync(semanticAnnotationsPath, JSON.stringify({
        artifactDir: params.artifactDir,
        annotatedAt,
        annotations: merged,
        summary: updatedMetadata.semanticSummary,
    }, null, 2), "utf-8");
    writeDiagnosticHtmlReport(updatedMetadata, reportHtmlPath);
    writeFileSync(metadataPath, JSON.stringify(updatedMetadata, null, 2), "utf-8");
    const result = {
        kind: "annotate_semantics",
        success: true,
        artifactDir: params.artifactDir,
        metadataPath,
        reportHtmlPath,
        semanticAnnotationsPath,
        semanticAnnotations: merged,
        semanticSummary: updatedMetadata.semanticSummary,
        warnings: normalized.warnings,
    };
    const message = [
        `Saved ${normalized.annotations.length} semantic annotation(s) for ${params.artifactDir}.`,
        normalized.warnings.length > 0 ? `Warnings:` : "",
        ...normalized.warnings.map((warning) => `- ${warning}`),
        ``,
        `Semantic summary:`,
        ...semanticSummary.lines.map((line) => `- ${line}`),
        params.summary ? `Host summary: ${params.summary}` : "",
        ``,
        `Files:`,
        `- Semantic annotations: ${semanticAnnotationsPath}`,
        `- Browser report: ${reportHtmlPath}`,
        `- Metadata: ${metadataPath}`,
    ].filter(Boolean).join("\n");
    return {
        success: true,
        message: appendResultJson(message, result),
        artifactDir: params.artifactDir,
        metadataPath,
        semanticAnnotationsPath,
        reportHtmlPath,
        result,
    };
}
function mergeAnnotations(existing, next) {
    const byId = new Map();
    for (const annotation of existing) {
        if (annotation?.candidateId)
            byId.set(annotation.candidateId, annotation);
    }
    for (const annotation of next) {
        byId.set(annotation.candidateId, annotation);
    }
    return [...byId.values()].sort((a, b) => a.candidateId.localeCompare(b.candidateId, undefined, { numeric: true }));
}
function semanticCandidates(metadata) {
    const spatialDiagnostics = asRecord(metadata.spatialDiagnostics);
    const candidates = spatialDiagnostics.semanticCandidates;
    return Array.isArray(candidates)
        ? candidates.filter((candidate) => candidate && typeof candidate === "object")
        : [];
}
function asRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value)
        ? value
        : {};
}
function asString(value) {
    return typeof value === "string" && value.trim() ? value : undefined;
}
function clean(value) {
    const text = typeof value === "string" ? value.trim() : "";
    return text || undefined;
}
//# sourceMappingURL=annotateSemantics.js.map