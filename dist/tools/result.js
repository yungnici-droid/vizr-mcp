export function appendResultJson(message, result) {
    return [
        message,
        "",
        "Result JSON:",
        "```json",
        JSON.stringify(result, null, 2),
        "```",
    ].join("\n");
}
//# sourceMappingURL=result.js.map