import { chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { platform } from "node:os";

chmodSync("dist/index.js", 0o755);

if (platform() !== "darwin") {
  process.exit(0);
}

const result = spawnSync(
  "swiftc",
  [
    "-o",
    "dist/vizr-region-select",
    "src/helpers/region-select.swift",
    "-framework",
    "Cocoa",
  ],
  { stdio: "inherit" }
);

if (result.error) {
  console.error(`Failed to run swiftc: ${result.error.message}`);
  console.error("Install Xcode Command Line Tools, then run npm run build again.");
  process.exit(1);
}

if (result.status !== 0) {
  console.error("Failed to build macOS region selector helper.");
  process.exit(result.status ?? 1);
}
