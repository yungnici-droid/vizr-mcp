import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
const dir = mkdtempSync("/tmp/vizr-fixture-");
const client = new Client({ name: "fixture", version: "1" });
let fixture, watcher;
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
let label = NSTextField(labelWithString:"Vizr test")
label.sizeToFit()
w.contentView?.addSubview(label)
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
  watcher = spawn(process.execPath, ["dist/index.js", "status", "--watch"], {
    env: { ...process.env, HOME: dir },
  });
  let log = "";
  watcher.stdout.on("data", (data) => {
    log += data;
  });
  const exited = once(watcher, "exit");
  await once(watcher.stdout, "data");
  assert.match(log, /Waiting/);
  const timed = await call("start_recording", {
    target: "window",
    windowId,
    maxDuration: 2,
  });
  const id = timed.structuredContent.recordingId;
  const change = async (args) =>
    (await call("adjust_recording", { recordingId: id, ...args }))
      .structuredContent;
  await new Promise((r) => setTimeout(r, 450));
  assert.match(log, /00:02/);
  assert.equal((await change({ totalSeconds: 12 })).maxDuration, 12);
  assert.equal((await change({ addSeconds: 5 })).maxDuration, 17);
  assert.equal((await change({ totalSeconds: 16 })).maxDuration, 16);
  await assert.rejects(change({ addSeconds: 599 }), /600/);
  await assert.rejects(
    change({ totalSeconds: 5, addSeconds: 1 }),
    /exactly one/,
  );
  const progress = [];
  await client.callTool(
    {
      name: "recording_status",
      arguments: { recordingId: id, watchSeconds: 3 },
    },
    undefined,
    { onprogress: (p) => progress.push(p) },
  );
  assert.equal(progress.length, 3);
  assert.equal(progress[2].total, 16);
  assert(progress[2].progress > progress[0].progress);
  assert.match(log, /00:16/);
  const current = (await call("recording_status", { recordingId: id }))
    .structuredContent;
  assert.equal(current.state, "recording");
  assert.equal(current.remainingSeconds + current.elapsedSeconds, 16);
  assert(current.remainingSeconds > 0 && current.elapsedSeconds >= 3);
  await assert.rejects(change({ totalSeconds: 1 }), /elapsed/);
  await new Promise((r) => setTimeout(r, 14200));
  const final = (
    await call("recording_status", {
      recordingId: timed.structuredContent.recordingId,
    })
  ).structuredContent;
  assert.equal(final.state, "finished");
  assert.equal(final.info.reason, "timeout");
  assert.equal(final.remainingSeconds, 0);
  assert(Math.abs(final.info.duration - 16) < 1);
  assert.equal(
    readdirSync(dir + "/Movies/Vizr").filter((name) => name.endsWith(".mov"))
      .length,
    2,
  );
  await assert.rejects(change({ addSeconds: 5 }), /No active/);
  assert.equal((await exited)[0], 0);
  assert.match(log, /Saved/);
  console.log(log);
  console.log("Final duration", final.info.duration);
  assert((await call("video_inspect")).content.some((x) => x.type === "image"));
} finally {
  watcher?.kill();
  fixture?.kill();
  await client.close();
  rmSync(dir, { recursive: true, force: true });
}
