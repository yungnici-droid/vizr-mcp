// Opt-in UI benchmark. The helper cancels at the first draw; never capture pixels.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "vizr-first-draw-"));
const client = new Client({ name: "picker-bench", version: "1" });
try {
  const shim = join(dir, "probe.cjs");
  const stamp = join(dir, "stamp");
  writeFileSync(
    shim,
    `
 const cp=require("node:child_process");
 const run=cp.execFile;
 cp.execFile=(path,args,opts,done)=>{
 if(!path.endsWith("vizr-region-select"))throw Error("Capture disabled");
 run(path,[...args,"--probe-first-frame"],{timeout:3000},(err,out,stderr)=>{
 require("node:fs").writeFileSync(process.env.STAMP,stderr);
 done({code:1},"",stderr);
 });
 };
 require("node:module").syncBuiltinESMExports();
 `,
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--require", shim, "dist/index.js"],
      env: { PATH: process.env.PATH, STAMP: stamp, VIZR_SCREENSHOT_DIR: dir },
    }),
  );
  for (let i = 0; i < 3; i++) {
    const start = Date.now();
    const r = await client.callTool({ name: "screenshot", arguments: {} });
    assert.equal(r.structuredContent.captured, 0);
    const stderr = readFileSync(stamp, "utf8");
    const drawn = Number(/VIZR_FIRST_DRAW=(\d+)/.exec(stderr)?.[1]);
    assert(drawn >= start, stderr);
    const {receivedAtMs, timingMs}=r.structuredContent;
    assert.equal(timingMs.firstDraw,drawn-receivedAtMs);
    assert(timingMs.firstDraw>=0);
    console.log("MCP request to first draw (ms)", drawn - start);
  }
} finally {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
}
