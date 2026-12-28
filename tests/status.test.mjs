import test from "node:test";
import assert from "node:assert/strict";
import { render } from "../dist/capture/status.js";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

test("terminal timer tracks deadline changes and neutralizes control characters", () => {
  const row = {
    start: 0,
    total: 30,
    state: "recording",
    label: "Foxmail\x1b\r\n",
  };
  assert.match(render(row, 18000), /00:18 \/ 00:30  -00:12/);
  row.total = 60;
  assert.match(render(row, 18000), /00:18 \/ 01:00  -00:42/);
  assert.doesNotMatch(render(row, 18000), /[\r\n\x1b]/);
  assert.match(render(row, 60000), /Saving/);
  assert.match(
    render({ ...row, state: "finished", duration: 19 }, 60000),
    /Saved.*00:19/,
  );
});
test("status exits with no MCP handshake or capture", () => {
  const dir = mkdtempSync(join(tmpdir(), "vizr-status-"));
  try {
    const text = execFileSync(process.execPath, ["dist/index.js", "status"], {
      encoding: "utf8",
      timeout: 5000,
      env: { ...process.env, HOME: dir },
    });
    assert.match(text, /No active recording/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
