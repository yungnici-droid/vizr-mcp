import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Published packages carry Swift source. Compile for the host architecture only
// when capture or doctor needs it. The npm installation can be read-only.
export function regionHelper(): string {
  return helper("region-select");
}
export function agentHelper(): string {
  if (process.platform !== "darwin")
    throw Error("Agent desktop capture requires macOS");
  return helper("agent-capture");
}

function helper(name: "region-select" | "agent-capture"): string {
  const local = fileURLToPath(new URL(`../vizr-${name}`, import.meta.url));
  if (existsSync(local)) return local;
  const source = fileURLToPath(
    new URL(`../../src/helpers/${name}.swift`, import.meta.url),
  );
  const digest = createHash("sha256")
    .update(readFileSync(source))
    .digest("hex");
  const dir = join(homedir(), "Library", "Caches", "vizr", process.arch);
  const binary = join(dir, name + "-" + digest);
  if (existsSync(binary)) return binary;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(dir, "build-"));
  try {
    const output = join(temp, "selector");
    execFileSync(
      "/usr/bin/swiftc",
      [
        ...(name === "agent-capture" ? ["-parse-as-library"] : []),
        source,
        "-framework",
        "Cocoa",
        "-o",
        output,
      ],
      { timeout: 120000, stdio: "pipe" },
    );
    renameSync(output, binary);
    return binary;
  } catch (error) {
    throw new Error(
      "Unable to build Vizr helper. Check Xcode Command Line Tools and cache permissions. " +
        String(error),
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
