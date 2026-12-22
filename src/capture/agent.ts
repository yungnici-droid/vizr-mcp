import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { agentHelper } from "./helper.js";
import { ensureDir, loadConfig } from "../config.js";
import type { RecordingSession } from "../recordingSession.js";

export interface Target {
  windowId?: number;
  bundleId?: string;
  displayId?: number;
  region?: { x: number; y: number; width: number; height: number };
}

export function policy(target: Target, action: string, env = process.env) {
  if (env.VIZR_AGENT_CAPTURE === "off")
    throw Error("Desktop automation disabled by the host");
  const allowedApps = env.VIZR_ALLOWED_APPS?.split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (allowedApps && target.bundleId && !allowedApps.includes(target.bundleId))
    throw Error("App outside VIZR_ALLOWED_APPS");
  if (action !== "windows" && action !== "displays") {
    if (
      target.windowId !== undefined &&
      (target.displayId !== undefined || target.region)
    )
      throw Error("Choose a single window or a display/region, never both");
    if (!target.windowId && (target.bundleId || allowedApps))
      throw Error("Window ID required for app-restricted capture");
  }
  return { ...target, action, allowedApps };
}

export async function query(
  action: "windows" | "displays" | "shot",
  target: Target,
) {
  const request = policy(target, action);
  const dir = loadConfig().screenshotDir;
  const path =
    action === "shot" ? join(dir, "vizr-" + randomUUID() + ".png") : undefined;
  if (path) ensureDir(dir);
  try {
    const { stdout } = await promisify(execFile)(
      agentHelper(),
      [JSON.stringify({ ...request, path })],
      { timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
    );
    return { ...JSON.parse(stdout), ...(path ? { filePath: path } : {}) };
  } catch (error) {
    if (path) rmSync(path, { force: true });
    throw error;
  }
}

interface Job {
  recordingId: string;
  state: "starting" | "recording" | "stopping" | "finished" | "failed";
  startedAt?: number;
  maxDuration: number;
  target: Target;
  info?: Record<string, unknown>;
  error?: string;
  filePath?: string;
  done: Promise<void>;
  stop: () => void;
}

export class AgentRecorder {
  private job?: Job;
  constructor(
    private session: RecordingSession,
    private helper = agentHelper,
  ) {}

  status(id?: string) {
    const job = this.job;
    if (id && job?.recordingId !== id)
      throw Error("Unknown recordingId in this connection");
    if (!job) return { state: "idle" };
    const { done, stop, ...data } = job;
    return {
      ...data,
      ...(job.filePath ? { nextRecommendedTool: "video_inspect" } : {}),
    };
  }

  async start(
    target: Target,
    fps: number,
    maxDuration: number,
    signal?: AbortSignal,
  ) {
    const request = policy(target, "record");
    if (this.job && !["finished", "failed"].includes(this.job.state))
      throw Error("A recording is already active");
    const dir = loadConfig().recordingDir;
    ensureDir(dir);
    const recordingId = randomUUID();
    // Keep incomplete recordings out of cleanup and video_inspect.
    const path = join(dir, ".partial-" + recordingId + ".mov");
    const destination = join(dir, "vizr-rec-" + recordingId + ".mov");
    const child = spawn(
      this.helper(),
      [JSON.stringify({ ...request, path, fps, maxDuration })],
      { stdio: "pipe" },
    );
    let ready!: () => void, finish!: () => void;
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const job: Job = {
      recordingId,
      state: "starting",
      target,
      maxDuration,
      done,
      stop: () => {
        if (job.state === "recording" || job.state === "starting") {
          job.state = "stopping";
          child.stdin.end("stop\n");
        }
      },
    };
    this.job = job;
    let error = "",
      finished = false;
    const abort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdin.on("error", () => {}); // EOF races with the native auto-stop timer.
    child.stderr.on("data", (data) => {
      error = (error + data).slice(-1200);
    });
    child.on("error", (e) => {
      error = e.message;
    });
    let deadline = setTimeout(() => {
      error = "Recording did not start";
      child.kill("SIGKILL");
    }, 20000);
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const { event, ...info } = JSON.parse(line);
        if (event === "started" && job.state === "starting") {
          job.info = info;
          signal?.removeEventListener("abort", abort);
          job.startedAt = Date.now();
          job.state = "recording";
          clearTimeout(deadline);
          deadline = setTimeout(
            () => child.kill("SIGKILL"),
            (maxDuration + 12) * 1000,
          );
          ready();
        } else if (event === "finished") {
          finished = true;
          job.info = { ...job.info, ...info };
        }
      } catch {
        error = "Invalid native response";
        child.kill();
      }
    });
    child.once("close", (code) => {
      signal?.removeEventListener("abort", abort);
      clearTimeout(deadline);
      try {
        if (
          code !== 0 ||
          !finished ||
          !job.startedAt ||
          !existsSync(path) ||
          !statSync(path).size
        )
          throw Error(
            error.trim() || "Recording ended without a finalized video",
          );
        renameSync(path, destination);
        job.filePath = destination;
        job.state = "finished";
        this.session.remember({ success: true, filePath: destination });
      } catch (e) {
        job.error = String(e);
        job.state = "failed";
        try {
          rmSync(path, { force: true });
        } catch {
          /* already removed or inaccessible */
        }
      }
      ready();
      finish();
    });
    await started;
    if (job.error) throw Error(job.error);
    return this.status(recordingId);
  }

  async stop(id: string) {
    const job = this.job;
    if (!job || job.recordingId !== id)
      throw Error("Unknown recordingId in this connection");
    job.stop();
    await job.done;
    if (job.error) throw Error(job.error);
    return this.status(id);
  }

  close() {
    this.job?.stop();
    return this.job?.done;
  }
}
