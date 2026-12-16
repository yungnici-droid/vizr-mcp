import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RecordingSession } from "../dist/recordingSession.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("recordings are connection-local, explicit paths win, cancellation preserves the last success", t => {
  const dir = mkdtempSync(join(tmpdir(), "vizr-followup-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const first = join(dir, "first.mov");
  const second = join(dir, "second.mov");
  for (const path of [first, second]) writeFileSync(path, "");
  const session = new RecordingSession();
  session.remember({success:true,filePath:first});
  session.remember({success:true});
  session.remember({success:false,filePath:second});
  assert.equal(session.resolve(), first);
  assert.equal(session.resolve(second), second);
  assert.equal(session.resolve(), first);
  assert.equal(new RecordingSession().resolve(), undefined);
  session.remember({success:true,filePath:second});
  assert.equal(session.resolve(), second);
  rmSync(second);
  assert.equal(session.resolve(), undefined);
});

test("MCP reports bilingual routing hints and asks for a path on a fresh connection", async t => {
  const client = new Client({name:"followup",version:"1"});
  await client.connect(new StdioClientTransport({command:process.execPath,args:["dist/index.js"]}));
  t.after(() => client.close());
  assert.match(client.getInstructions(), /无需重复点名/);
  assert.match(client.getInstructions(), /opts out/);
  const {tools} = await client.listTools();
  for (const tool of tools) assert.match(tool.description, /[\u4e00-\u9fff]/);
  for (const name of ["analyze","video_inspect"]) {
    const schema = tools.find(tool=>tool.name===name).inputSchema;
    assert.ok(!schema.required?.includes("videoPath"));
    const result = await client.callTool({name,arguments:{}});
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,/请提供视频路径/);
  }
});
