import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { EncodeSettings, TraceEvent } from "../shared/trace.js";
import { TRACE_SCHEMA_VERSION } from "../shared/trace.js";

type Emit = (event: TraceEvent | { type: string; [key: string]: unknown }) => void;

export type RunningJob = {
  id: string;
  sourcePath: string;
  process?: ChildProcessWithoutNullStreams;
  status: "queued" | "running" | "muxing" | "complete" | "failed" | "cancelled";
  sequence: number;
  outputDir: string;
};

const allowedPresets = new Set(["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow", "placebo"]);
const allowedTune = new Set(["", "none", "psnr", "ssim", "grain", "zerolatency", "fastdecode", "animation"]);

export function validateSettings(settings: EncodeSettings) {
  const errors: string[] = [];
  if (!allowedPresets.has(settings.preset)) errors.push("Unsupported x265 preset");
  if (!allowedTune.has(settings.tune ?? "")) errors.push("Unsupported x265 tune");
  const range = settings.rateControl === "abr" ? [1, 1_000_000] : [0, 51];
  if (!Number.isFinite(settings.value) || settings.value < range[0] || settings.value > range[1]) errors.push("Rate-control value is outside the supported range");
  if (![8, 10, 12].includes(settings.bitDepth)) errors.push("Unsupported bit depth");
  if (settings.advanced && /(?:^|:)(?:csv|csv-log-level|input|output|recon|analysis-save|analysis-load)=/i.test(settings.advanced)) errors.push("Advanced options may not override managed paths");
  return errors;
}

export async function hashFile(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export function dependencyStatus() {
  const check = (name: string, args: string[]) => {
    const result = spawnSync(name, args, { encoding: "utf8", windowsHide: true });
    return { available: !result.error && result.status === 0, version: (result.stdout || result.stderr || "").split(/\r?\n/, 1)[0].trim() };
  };
  return { ffmpeg: check("ffmpeg", ["-version"]), cmake: check("cmake", ["--version"]), compiler: process.platform === "win32" ? check("g++", ["--version"]) : check("c++", ["--version"]) };
}

function tracerPath() {
  const names = process.platform === "win32"
    ? ["native/build/x265/viscodec-x265.exe", "native/build/Release/viscodec-x265.exe", "native/build/viscodec-x265.exe"]
    : ["native/build/x265/viscodec-x265", "native/build/viscodec-x265"];
  return names.map((name) => path.resolve(name)).find(existsSync);
}

export class X265Adapter {
  readonly jobs = new Map<string, RunningJob>();

  constructor(private readonly emit: Emit) {}

  async start(sourcePath: string, settings: EncodeSettings, outputRoot: string, requestedId?: string) {
    const id = requestedId ?? randomUUID();
    const outputDir = path.join(outputRoot, id);
    mkdirSync(outputDir, { recursive: true });
    const job: RunningJob = { id, sourcePath, status: "queued", sequence: 0, outputDir };
    this.jobs.set(id, job);
    void this.run(job, sourcePath, settings);
    return job;
  }

  command(id: string, command: string) {
    const job = this.jobs.get(id);
    if (!job) throw new Error("Unknown job");
    if (command === "cancel") {
      job.status = "cancelled";
      job.process?.kill("SIGTERM");
      return;
    }
    if (!job.process?.stdin.writable) throw new Error("Job is not accepting guided commands");
    if (["pause", "resume", "step"].includes(command)) job.process.stdin.write(`${command}\n`);
  }

  async renderFrame(id: string, frame: number) {
    const job = this.jobs.get(id);
    if (!job) throw new Error("Unknown job");
    return captureProcess("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", job.sourcePath, "-vf", `select=eq(n\\,${Math.max(0, Math.floor(frame))})`, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]);
  }

  private trace(job: RunningJob, phase: TraceEvent["phase"], source: TraceEvent["source"], explanationKey: string, frame?: number, metrics?: TraceEvent["metrics"]) {
    const event: TraceEvent = { schemaVersion: TRACE_SCHEMA_VERSION, runId: job.id, sequence: job.sequence++, monotonicNs: process.hrtime.bigint().toString(), phase, scope: frame === undefined ? "video" : "frame", frame: frame === undefined ? undefined : { inputIndex: frame, poc: frame }, metrics, explanationKey, source };
    this.emit(event);
  }

  private async run(job: RunningJob, sourcePath: string, settings: EncodeSettings) {
    job.status = "running";
    this.trace(job, "ingest", "ffmpeg-progress", "input.opened", undefined, { source: path.basename(sourcePath) });
    const hevc = path.join(job.outputDir, "stream.hevc");
    const csv = path.join(job.outputDir, "x265.csv");
    const traceBinary = tracerPath();
    if (traceBinary) await this.runInstrumented(job, traceBinary, sourcePath, hevc, csv, settings);
    else await this.runFallback(job, sourcePath, hevc, csv, settings);
    if (["cancelled", "failed"].includes(job.status as string)) return;
    this.emitCsvSummaries(job, csv);
    job.status = "muxing";
    this.trace(job, "bitstream", "derived", "mux.started");
    const preview = path.join(job.outputDir, "preview.mp4");
    const copy = await runProcess("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", hevc, "-i", sourcePath, "-map", "0:v:0", "-map", "1:a?", "-c:v", "copy", "-tag:v", "hvc1", "-c:a", "copy", "-shortest", preview]);
    if (copy !== 0) await runProcess("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", hevc, "-i", sourcePath, "-map", "0:v:0", "-map", "1:a?", "-c:v", "copy", "-tag:v", "hvc1", "-c:a", "aac", "-b:a", "192k", "-shortest", preview]);
    job.status = "complete";
    this.trace(job, "bitstream", "derived", "job.complete", undefined, { hevc, preview });
    this.emit({ type: "job-status", runId: job.id, status: job.status, artifacts: { hevc, preview, csv } });
  }

  private async runInstrumented(job: RunningJob, binary: string, sourcePath: string, hevc: string, csv: string, settings: EncodeSettings) {
    const y4m = path.join(job.outputDir, "source.y4m");
    this.trace(job, "ingest", "ffmpeg-progress", "input.convert.started");
    const pixelFormat = settings.bitDepth === 8 ? "yuv420p" : settings.bitDepth === 10 ? "yuv420p10le" : "yuv420p12le";
    const converted = await runProcess("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", sourcePath, "-map", "0:v:0", "-pix_fmt", pixelFormat, "-f", "yuv4mpegpipe", y4m]);
    if (converted !== 0) { job.status = "failed"; this.emit({ type: "job-status", runId: job.id, status: "failed", message: "FFmpeg could not prepare the x265 input" }); return; }
    const rateFlag = settings.rateControl === "abr" ? "--bitrate" : `--${settings.rateControl}`;
    const args = [y4m, "--output", hevc, "--csv", csv, "--csv-log-level", "2", "--preset", settings.preset, rateFlag, String(settings.value), "--output-depth", String(settings.bitDepth), "--repeat-headers", "--psnr", "--ssim"];
    if (settings.tune && settings.tune !== "none") args.push("--tune", settings.tune);
    if (settings.advanced) args.push(...settings.advanced.split(":").flatMap((option) => { const [key, value] = option.split("=", 2); return value === undefined ? [`--${key}`] : [`--${key}`, value]; }));
    if (settings.guided) args.push("--frame-threads", "1", "--no-wpp", "--pools", "none", "--lookahead-threads", "0", "--no-pmode", "--no-pme");
    const child = spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, VISCODEC_TRACE: "1", VISCODEC_GUIDED: settings.guided ? "1" : "0" } });
    job.process = child;
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (!line.startsWith("VISCODEC ")) return;
      try { const event = JSON.parse(line.slice(9)) as TraceEvent; event.runId = job.id; this.emit(event); } catch { this.emit({ type: "warning", runId: job.id, message: "Malformed native trace event" }); }
    });
    createInterface({ input: child.stderr }).on("line", (line) => this.emit({ type: "log", runId: job.id, message: sanitizeLog(line) }));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    if (code !== 0 && job.status !== "cancelled") { job.status = "failed"; this.emit({ type: "job-status", runId: job.id, status: "failed", message: `Native tracer exited with ${code}` }); }
  }

  private async runFallback(job: RunningJob, sourcePath: string, hevc: string, csv: string, settings: EncodeSettings) {
    this.emit({ type: "warning", runId: job.id, message: "Instrumented tracer not found; using public x265 statistics fallback." });
    const x265: string[] = [`csv=${csv}`, "csv-log-level=2", settings.rateControl === "crf" ? `crf=${settings.value}` : settings.rateControl === "qp" ? `qp=${settings.value}` : `bitrate=${settings.value}`, "repeat-headers=1"];
    if (settings.advanced) x265.push(settings.advanced);
    const args = ["-y", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-i", sourcePath, "-map", "0:v:0", "-an", "-c:v", "libx265", "-preset", settings.preset];
    if (settings.tune && settings.tune !== "none") args.push("-tune", settings.tune);
    args.push("-x265-params", x265.join(":"), "-f", "hevc", hevc);
    const child = spawn("ffmpeg", args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    job.process = child;
    let frame = 0;
    createInterface({ input: child.stdout }).on("line", (line) => {
      const [key, value] = line.split("=", 2);
      if (key === "frame") {
        frame = Number(value);
        this.trace(job, "bitstream", "ffmpeg-progress", "frame.encoded", frame, { frame });
      }
    });
    createInterface({ input: child.stderr }).on("line", (line) => this.emit({ type: "log", runId: job.id, message: sanitizeLog(line) }));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    if (code !== 0 && job.status !== "cancelled") { job.status = "failed"; this.emit({ type: "job-status", runId: job.id, status: "failed", message: `FFmpeg exited with ${code}` }); }
  }

  private emitCsvSummaries(job: RunningJob, csv: string) {
    if (!existsSync(csv)) return;
    const rows = readFileSync(csv, "utf8").trim().split(/\r?\n/);
    if (rows.length < 2) return;
    const headings = rows[0].split(",").map((item) => item.trim());
    const index = (name: string) => headings.findIndex((item) => item.toLowerCase() === name.toLowerCase());
    for (const row of rows.slice(1)) {
      if (!/^\s*\d+\s*,/.test(row)) continue;
      const fields = row.split(",").map((item) => item.trim());
      const value = (name: string) => fields[index(name)];
      const poc = Number(value("POC"));
      const type = value("Type").replace("-SLICE", "") as "I" | "P" | "B";
      const metrics = { qp: Number(value("QP")), bits: Number(value("Bits")), rateFactor: Number(value("RateFactor")), psnr: Number(value("PSNR Mean")), ssim: Number(value("SSIM Mean")), wallTimeMs: Number(value("Wall time (ms)")), totalCtuTimeMs: Number(value("Total CTU time (ms)")), stallTimeMs: Number(value("Stall Time (ms)")) };
      const event: TraceEvent = { schemaVersion: TRACE_SCHEMA_VERSION, runId: job.id, sequence: job.sequence++, monotonicNs: process.hrtime.bigint().toString(), phase: "bitstream", scope: "frame", frame: { inputIndex: poc, poc, type }, metrics, explanationKey: "frame.summary", source: "x265-public-api" };
      this.emit(event);
    }
  }
}

function sanitizeLog(line: string) {
  return line.replace(/[A-Za-z]:\\[^\s"']+/g, "<local-path>").replace(/\/(?:home|Users)\/[^/\s]+/g, "/<user>");
}

function runProcess(command: string, args: string[]) {
  return new Promise<number | null>((resolve) => spawn(command, args, { stdio: "ignore", windowsHide: true }).once("exit", resolve));
}

function captureProcess(command: string, args: string[]) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const chunks: Buffer[] = []; let error = ""; let size = 0;
    child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size <= 16 * 1024 * 1024) chunks.push(chunk); else child.kill("SIGTERM"); });
    child.stderr.on("data", (chunk) => { error += String(chunk); });
    child.once("exit", (code) => code === 0 && chunks.length ? resolve(Buffer.concat(chunks)) : reject(new Error(error || "Could not render source frame")));
  });
}
