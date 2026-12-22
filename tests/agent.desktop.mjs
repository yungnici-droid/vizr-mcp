import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
const dir = mkdtempSync("/tmp/vizr-fixture-");
const client = new Client({ name: "fixture", version: "1" });
let fixture;
try {
  writeFileSync(
    dir + "/main.swift",
    `import Cocoa
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let w = NSWindow(contentRect:NSRect(x:100,y:100,width:320,height:200),styleMask:.borderless,backing:.buffered,defer:false)
w.backgroundColor = .red
w.hasShadow = false
w.ignoresMouseEvents = true
w.orderFrontRegardless()
print(w.windowNumber)
fflush(stdout)
Timer.scheduledTimer(withTimeInterval:0.4,repeats:true){ _ in w.backgroundColor = w.backgroundColor == .red ? .blue : .red }
DispatchQueue.main.asyncAfter(deadline:.now()+45){exit(0)}
app.run()`,
  );
  execFileSync("swiftc", [dir + "/main.swift", "-o", dir + "/fixture"]);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js"],
      env: { HOME: dir, PATH: process.env.PATH },
    }),
  );
  fixture = spawn(dir + "/fixture", [], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const windowId = Number(String((await once(fixture.stdout, "data"))[0]));
  assert(windowId > 0);
  async function call(name, args = {}) {
    const r = await client.callTool({ name, arguments: args });
    if (r.isError) throw Error(r.content[0].text.slice(0, 400));
    console.log(
      name,
      r.structuredContent?.state,
      r.content.filter((x) => x.type === "image").length,
    );
    return r;
  }
  const shot = await call("capture_window", { windowId });
  assert(shot.content.some((x) => x.type === "image"));
  const { recordingId } = (
    await call("start_recording", {
      target: "window",
      windowId,
      maxDuration: 10,
    })
  ).structuredContent;
  assert.equal(
    (await call("recording_status", { recordingId })).structuredContent.state,
    "recording",
  );
  await call("capture_window", { windowId });
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(
    (await call("stop_recording", { recordingId })).structuredContent.state,
    "finished",
  );
  assert((await call("video_inspect")).content.some((x) => x.type === "image"));
  const timed = await call("start_recording", {
    target: "window",
    windowId,
    maxDuration: 1,
  });
  await new Promise((r) => setTimeout(r, 2200));
  const final = (
    await call("recording_status", {
      recordingId: timed.structuredContent.recordingId,
    })
  ).structuredContent;
  assert.equal(final.state, "finished");
  assert.equal(final.info.reason, "timeout");
} finally {
  fixture?.kill();
  await client.close();
  rmSync(dir, { recursive: true, force: true });
}
