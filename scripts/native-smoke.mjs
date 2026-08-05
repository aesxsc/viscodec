import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const temp = mkdtempSync(path.join(os.tmpdir(), "viscodec-smoke-"));
const binary = process.platform === "win32" ? path.join(root, "native", "build", "x265", "viscodec-x265.exe") : path.join(root, "native", "build", "x265", "viscodec-x265");
const source = path.join(temp, "source.y4m");
const output = path.join(temp, "output.hevc");
try {
  run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=128x96:rate=2:duration=1", "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", source]);
  const encoded = spawnSync(binary, [source, "--output", output, "--preset", "ultrafast", "--crf", "28", "--no-progress"], { encoding: "utf8", env: { ...process.env, VISCODEC_TRACE: "1", VISCODEC_GUIDED: "0" }, maxBuffer: 8 * 1024 * 1024 });
  if (encoded.status !== 0) throw new Error(encoded.stderr || `encoder exited ${encoded.status}`);
  const events = encoded.stdout.split(/\r?\n/).filter((line) => line.startsWith("VISCODEC ")).map((line) => JSON.parse(line.slice(9)));
  if (events.length < 8) throw new Error(`expected native trace events, received ${events.length}`);
  for (const phase of ["lookahead", "rate-control", "partition", "prediction", "transform", "filter"]) if (!events.some((event) => event.phase === phase)) throw new Error(`missing ${phase} trace event`);
  run("ffmpeg", ["-v", "error", "-i", output, "-f", "null", "-"]);
  const guidedOutput = path.join(temp, "guided.hevc");
  const guided = spawnSync(binary, [source, "--output", guidedOutput, "--preset", "ultrafast", "--crf", "28", "--frame-threads", "1", "--no-wpp", "--pools", "none", "--no-progress"], { input: "step\n".repeat(512), encoding: "utf8", env: { ...process.env, VISCODEC_TRACE: "1", VISCODEC_GUIDED: "1" }, maxBuffer: 8 * 1024 * 1024, timeout: 30_000 });
  if (guided.status !== 0) throw new Error(guided.error?.message || guided.stderr || "guided trace failed");
  console.log(`Native smoke test passed with ${events.length} real trace events and guided checkpoints.`);
} finally {
  const resolved = path.resolve(temp);
  if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) rmSync(resolved, { recursive: true, force: true });
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}`);
}
