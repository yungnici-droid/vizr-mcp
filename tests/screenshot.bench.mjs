// Real stdio round trips, synthetic PNG instead of user interaction or desktop access.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "vizr-bench-"));
const client = new Client({ name: "bench", version: "1" });
try {
  const shim = join(dir, "mock.cjs");
  writeFileSync(
    shim,
    `
require('node:child_process').execFile=(file,args,opts,cb)=>{
 if(file.endsWith("vizr-region-select"))return cb(null,"0 0 1512 982");
 if(file==="screencapture"){
 require('node:fs').copyFileSync(process.env.FIXTURE,args.at(-1));return cb(null,"");
 }
 throw Error(file);
};
require("node:module").syncBuiltinESMExports();
`,
  );
  const file = join(dir, "fixture.png");
  const svg =
    '<svg width="3024" height="1964" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#fff"/>' +
    Array.from(
      { length: 45 },
      (_, i) =>
        '<text font-size="28" x="50" y="' +
        (40 + i * 43) +
        '">Vizr ' +
        i +
        "  " +
        "Interface test • screen capture   ".repeat(6) +
        "</text>",
    ).join("") +
    "</svg>";
  await sharp(Buffer.from(svg)).png().toFile(file);
  const start = performance.now();
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--require", shim, "dist/index.js"],
      env: {
        HOME: dir,
        PATH: process.env.PATH,
        FIXTURE: file,
        VIZR_SCREENSHOT_DIR: dir,
      },
    }),
  );
  console.log("connect ms", Math.round(performance.now() - start));
  for (const name of ["recording_status", "screenshot"]) {
    const times = [];
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      const r = await client.callTool({ name, arguments: {} });
      times.push(Math.round(performance.now() - t));
      assert(!r.isError, r.content[0]?.text);
      const info = r.structuredContent;
      assert(info.respondedAtMs >= info.receivedAtMs - 1);
      if (name === "screenshot") {
        assert(r.content.some((x) => x.type === "image"));
        assert(info.timingMs.processing >= 0 && info.timingMs.selection >= 0);
        assert(!r.content[0].text.includes("Vizr storage:"));
      }
    }
    console.log(
      name,
      "ms",
      times.join(","),
      "median",
      times.sort((a, b) => a - b)[3],
    );
  }
  await sharp({
    create: { width: 100, height: 80, channels: 3, background: "black" },
  })
    .png()
    .toFile(file);
  const black = await client.callTool({ name: "screenshot", arguments: {} });
  assert.match(black.structuredContent.warnings.join(" "), /black/);
} finally {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
}
