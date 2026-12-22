import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("MCP routes ordinary screenshots to the crosshair even after a whole window", {
  skip: process.platform !== "darwin",
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), "vizr-routing-"));
  const shim = join(dir, "mock.cjs");
  const calls = join(dir, "calls.txt");
  // Simulate cancelling each picker. Never start an actual desktop capture.
  writeFileSync(shim, `
    const cp = require("node:child_process");
    cp.execFile = (file, args, options, callback) => {
      const mode = file.endsWith("vizr-region-select") ? "crosshair"
        : file === "screencapture" && args.includes("-w") ? "camera" : "unexpected";
      require("node:fs").appendFileSync(process.env.CALLS, mode + "\\n");
      callback({code:1}, "");
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const client = new Client({name:"routing",version:"1"});
  t.after(async () => {
    await client.close();
    rmSync(dir, {recursive:true,force:true});
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args:["--require",shim,"dist/index.js"],
    env:{CALLS:calls,VIZR_SCREENSHOT_DIR:dir},
  }));
  const {tools} = await client.listTools();
  const ordinary = tools.find(tool => tool.name === "screenshot");
  assert.ok(!("window" in ordinary.inputSchema.properties));
  assert.match(ordinary.description, /viz截图/);
  const call = (name, args) => client.callTool({name,arguments:args});
  await call("screenshot", {});
  for (const windowRequest of ["viz截图","Vizr 截图","screenshot"]) {
    assert.equal((await call("screenshot_window",{windowRequest})).isError,true);
  }
  await call("screenshot_window",{windowRequest:"截取整个窗口"});
  await call("screenshot",{context:"viz截图"});
  await call("screenshot_window",{windowRequest:"capture this window"});
  await call("screenshot",{window:true});
  assert.deepEqual(readFileSync(calls,"utf8").trim().split("\n"),
    ["crosshair","camera","crosshair","camera","crosshair"]);
});
