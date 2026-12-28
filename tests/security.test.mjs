import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { screenshotWindows, recordWindows } from "../dist/capture/windows.js";

test("MCP exposes explicit risk hints for every advertised tool", async (t) => {
  const client = new Client({ name: "security-check", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js"],
      env: { PATH: process.env.PATH },
    }),
  );
  const { tools } = await client.listTools();
  assert.equal(tools.length, process.platform === "darwin" ? 21 : 12);
  const reads = new Set([
    "video_inspect",
    "compare_captures",
    "list_windows",
    "list_displays",
    "recording_status",
  ]);
  const destructive = new Set([
    "cleanup",
    "analyze",
    "record_and_analyze",
    "configure",
    "annotate_semantics",
    "refine_analysis",
  ]);
  for (const { name, annotations: a } of tools) {
    assert.equal(a?.readOnlyHint, reads.has(name), name);
    assert.equal(a?.destructiveHint, destructive.has(name), name);
    assert.equal(a?.openWorldHint, false, name);
    assert.equal(typeof a?.idempotentHint, "boolean", name);
  }
});

test("Windows capture refuses existing files before launching a helper", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vizr-no-clobber-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const ext of ["png", "mp4"]) {
    const file = join(dir, "existing." + ext);
    writeFileSync(file, "original");
    const r =
      ext === "png"
        ? await screenshotWindows(dir, "existing")
        : await recordWindows(dir, 1, "existing");
    assert.match(r.error, /already exists/);
    assert.equal(readFileSync(file, "utf8"), "original");
  }
});
