import {
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const dir = join(homedir(), "Library", "Caches", "vizr", "status");
interface Snapshot {
  recordingId: string;
  state: string;
  startedAt?: number;
  maxDuration: number;
  target: { bundleId?: string; windowId?: number; region?: unknown };
  info?: Record<string, unknown>;
}

export function publishStatus(job: Snapshot) {
  if (!job.startedAt) return;
  const file = join(dir, job.recordingId + ".json");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const label =
      String(job.info?.app ?? "") ||
      job.target.bundleId ||
      (job.target.windowId
        ? "Window " + job.target.windowId
        : job.target.region
          ? "Region"
          : "Display");
    const row = {
      pid: process.pid,
      id: job.recordingId,
      state: job.state,
      start: job.startedAt,
      total: job.maxDuration,
      label,
      duration: job.info?.duration,
      updated: Date.now(),
    };
    writeFileSync(file + ".tmp", JSON.stringify(row), { mode: 0o600 });
    renameSync(file + ".tmp", file);
    if (["finished", "failed"].includes(job.state))
      setTimeout(() => {
        try {
          rmSync(file, { force: true });
        } catch {}
      }, 30000).unref();
  } catch {
    /* A read-only cache must not interrupt capture. */
  }
}

type Row = {
  pid: number;
  id: string;
  state: string;
  start: number;
  total: number;
  label: string;
  duration?: number;
  updated: number;
};
function readRows() {
  const rows: Row[] = [];
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return rows;
  }
  for (const name of files) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    const file = join(dir, name);
    try {
      const row: Row = JSON.parse(readFileSync(file, "utf8"));
      const active = row.state === "recording" || row.state === "stopping";
      if (
        Date.now() >
        (active ? row.start + (row.total + 15) * 1000 : row.updated + 30000)
      ) {
        rmSync(file, { force: true });
        continue;
      }
      if (active) process.kill(row.pid, 0);
      rows.push(row);
    } catch {
      /* The process may have exited during polling. */
    }
  }
  return rows.sort((a, b) => b.start - a.start);
}

function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return [Math.floor(s / 60), s % 60]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
export function render(row: Row, now = Date.now(), width = 80) {
  const elapsed = Math.min(
    row.total,
    Math.max(0, Math.floor((now - row.start) / 1000)),
  );
  const label = row.label.replace(/[^\p{L}\p{N}._ -]/gu, "").slice(-24);
  if (row.state === "finished")
    return "✓ Saved  " + label + "  " + clock(row.duration ?? elapsed);
  if (row.state === "failed") return "Recording failed  " + label;
  if (row.state === "stopping" || elapsed === row.total)
    return "Saving…  " + label;
  const count = Math.floor((elapsed / row.total) * 16);
  const bar = "━".repeat(count) + "░".repeat(16 - count);
  const time =
    clock(elapsed) +
    " / " +
    clock(row.total) +
    "  -" +
    clock(row.total - elapsed);
  return ["● REC", width >= 55 ? label : "", width >= 76 ? bar : "", time]
    .filter(Boolean)
    .join("  ");
}

export async function statusCLI(args: string[]) {
  if (args.length > 1 || (args.length && args[0] !== "--watch")) {
    console.error("Usage: vizr-mcp status [--watch]");
    process.exitCode = 1;
    return;
  }
  const watch = args[0] === "--watch";
  const tty = watch && process.stdout.isTTY;
  let previous = "",
    id: string | undefined;
  const since = Date.now();
  if (tty)
    process.once("SIGINT", () => {
      process.stdout.write("\n");
      process.exit(0);
    });
  do {
    const rows = readRows();
    const row = id
      ? rows.find((r) => r.id === id)
      : (rows.find((r) => ["recording", "stopping"].includes(r.state)) ??
        rows.find((r) => !watch || r.updated >= since));
    if (row) id = row.id;
    const line = row
      ? render(row, Date.now(), process.stdout.columns)
      : id
        ? "Recording status unavailable"
        : watch
          ? "Waiting for recording…  Ctrl+C to exit"
          : "No active recording";
    if (line !== previous) {
      process.stdout.write(tty ? "\r\x1b[2K" + line : line + "\n");
      previous = line;
    }
    if (!watch || (id && (!row || ["finished", "failed"].includes(row.state))))
      break;
    await sleep(250);
  } while (true);
  if (tty) process.stdout.write("\n");
}
