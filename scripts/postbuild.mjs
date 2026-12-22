import { chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { platform } from "node:os";

chmodSync("dist/index.js", 0o755);

if (platform() !== "darwin") {
  process.exit(0);
}

for (const name of ["region-select", "agent-capture"]) {
  const result = spawnSync(
    "swiftc",
    [
      "-o",
      `dist/vizr-${name}`,
      ...(name === "agent-capture" ? ["-parse-as-library"] : []),
      `src/helpers/${name}.swift`,
      "-framework",
      "Cocoa",
    ],
    { stdio: "inherit" },
  );

  if (result.error) {
    console.error(`Failed to run swiftc: ${result.error.message}`);
    console.error(
      "Install Xcode Command Line Tools, then run npm run build again.",
    );
    process.exit(1);
  }

  if (result.status !== 0) {
    console.error(`Failed to build macOS ${name} helper.`);
    process.exit(result.status ?? 1);
  }
}
