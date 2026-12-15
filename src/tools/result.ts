export function appendResultJson(message: string, result: Record<string, unknown>): string {
  return [
    message,
    "",
    "Result JSON:",
    "```json",
    JSON.stringify(result, null, 2),
    "```",
  ].join("\n");
}
