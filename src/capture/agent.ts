import { publishStatus } from "./status.js";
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
  elapsed: () => number;
  update: (seconds: number) => Promise<void>;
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
    if (!job) return { state: "idle" } as const;
    const { done, stop, elapsed, update, ...data } = job;
    const elapsedSeconds = Math.floor(elapsed());
    return {
      ...data,
      elapsedSeconds,
      remainingSeconds:
        job.state === "recording"
          ? Math.max(0, job.maxDuration - elapsedSeconds)
          : 0,
      ...(job.filePath ? { nextRecommendedTool: "video_inspect" } : {}),
    };
  }

  async adjust(id: string, total?: number, add?: number) {
    const job = this.job;
    if (!job || job.recordingId !== id || job.state !== "recording")
      throw Error(
        "No active recording with this ID. Completed recordings cannot be extended.",
      );
    if ((total === undefined) === (add === undefined))
      throw Error("Choose exactly one of totalSeconds or addSeconds");
    const seconds = total ?? job.maxDuration + add!;
    if (
      !Number.isInteger(seconds) ||
      seconds < 1 ||
      seconds > 600 ||
      (add !== undefined && add <= 0)
    )
      throw Error("Use positive whole seconds, maximum total 600");
    if (seconds <= job.elapsed())
      throw Error(
        "Total duration already elapsed. Use stop_recording to finish now.",
      );
    await job.update(seconds);
    return this.status(id);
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
    let origin: number | undefined, stopped: number | undefined;
    let pending:
      | { resolve: () => void; reject: (e: Error) => void; seconds: number }
      | undefined;
    const job: Job = {
      recordingId,
      state: "starting",
      target,
      maxDuration,
      done,
      elapsed: () =>
        origin === undefined
          ? 0
          : ((stopped ?? performance.now()) - origin) / 1000,
      update: (seconds) =>
        new Promise<void>((resolve, reject) => {
          if (pending) return reject(Error("A duration update is pending"));
          pending = { seconds, resolve, reject };
          child.stdin.write(String(seconds) + "\n");
        }),
      stop: () => {
        if (job.state === "recording" || job.state === "starting") {
          job.state = "stopping";
          publishStatus(job);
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
    function armWatchdog() {
      clearTimeout(deadline);
      deadline = setTimeout(
        () => child.kill("SIGKILL"),
        (job.maxDuration + 12 - job.elapsed()) * 1000,
      );
    }
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const { event, ...info } = JSON.parse(line);
        if (event === "started" && job.state === "starting") {
          job.info = info;
          signal?.removeEventListener("abort", abort);
          job.startedAt = Date.now();
          job.state = "recording";
          origin = performance.now();
          armWatchdog();
          publishStatus(job);
          ready();
        } else if (
          event === "adjusted" &&
          pending &&
          info.seconds === pending.seconds
        ) {
          job.maxDuration = pending.seconds;
          armWatchdog();
          publishStatus(job);
          pending.resolve();
          pending = undefined;
        } else if (event === "rejected" && pending) {
          pending.reject(Error("Requested deadline already elapsed"));
          pending = undefined;
        } else if (event === "stopping") {
          stopped = performance.now();
          job.state = "stopping";
          publishStatus(job);
          clearTimeout(deadline);
          deadline = setTimeout(() => child.kill("SIGKILL"), 12000);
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
      stopped ??= performance.now();
      pending?.reject(
        Error("Recording ended before the duration could change"),
      );
      pending = undefined;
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
      publishStatus(job);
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
