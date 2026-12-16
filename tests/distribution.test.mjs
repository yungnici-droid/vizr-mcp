import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const json = path => JSON.parse(readFileSync(new URL("../"+path,import.meta.url),"utf8"));
test("registry metadata identifies the local stdio package", () => {
  const pkg=json("package.json");
  const server=json("server.json");
  assert.equal(server.name,pkg.mcpName);
  assert.equal(server.version,pkg.version);
  assert.equal(server.repository.url,pkg.homepage.split("#")[0]);
  assert.deepEqual(server.packages,[{
    registryType:"npm",identifier:pkg.name,version:pkg.version,transport:{type:"stdio"}
  }]);
});

test("stdio discovery advertises Vizr and its UI tools without capturing", () => {
  const requests=[
    {id:1,method:"initialize",params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"smoke",version:"1"}}},
    {method:"notifications/initialized"},
    {id:2,method:"tools/list",params:{}}
  ];
  const lines=execFileSync(process.execPath,["dist/index.js"],{
    input:requests.map(req=>JSON.stringify({jsonrpc:"2.0",...req})).join("\n")+"\n",
    timeout:15000,encoding:"utf8"
  }).trim().split("\n").map(line=>JSON.parse(line));
  const info=lines.find(r=>r.id===1).result;
  assert.equal(info.serverInfo.version,json("package.json").version);
  assert.match(info.instructions,/video_inspect/);
  const tools=lines.find(r=>r.id===2).result.tools.map(t=>t.name);
  for(const name of ["screenshot","record","video_inspect","doctor"]) assert.ok(tools.includes(name));
});

test("client configurations share a pinned public package and executable", () => {
  const config = json(".mcp.json").mcpServers.vizr;
  assert.deepEqual(json(".cursor/mcp.json").mcpServers.vizr, config);
  assert.deepEqual(json(".vscode/mcp.json").servers.vizr, {type:"stdio", ...config});
  assert.equal(config.command,"npx");
  assert.match(config.args[1], /^--package=https:\/\/codeload\.github\.com\/yungnici-droid\/vizr-mcp\/tar\.gz\/[0-9a-f]{40}$/);
  assert.equal(config.args[2],json("package.json").name);
  for (const file of ["README.md","README.zh-CN.md"]) {
    const text = readFileSync(new URL("../"+file,import.meta.url),"utf8");
    assert.ok(text.includes([config.command,...config.args].join(" ")));
  }
});
