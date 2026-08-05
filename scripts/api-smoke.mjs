import { existsSync, mkdirSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const sourceDir = path.join(root, ".viscodec", "api-smoke");
const source = path.join(sourceDir, "source.mp4");
const port = 44317;
const token = "automated-local-smoke-token";
mkdirSync(sourceDir, { recursive: true });
run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=128x96:rate=2:duration=1", "-pix_fmt", "yuv420p", source]);

const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
const server = spawn(process.execPath, [tsx, "server/index.ts"], { cwd: root, env: { ...process.env, VISCODEC_API_PORT: String(port), VISCODEC_TOKEN: token }, stdio: ["ignore", "pipe", "pipe"] });
try {
  await waitForHealth();
  const response = await fetch(`http://127.0.0.1:${port}/api/jobs`, { method: "POST", headers: { "content-type": "application/json", "x-viscodec-token": token }, body: JSON.stringify({ sourcePath: source, settings: { preset: "ultrafast", rateControl: "crf", value: 28, bitDepth: 8, guided: false } }) });
  const body = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(body));
  const frameResponse = await fetch(`http://127.0.0.1:${port}/api/jobs/${body.runId}/frames/0.png?token=${token}`);
  if (!frameResponse.ok || !(frameResponse.headers.get("content-type") || "").startsWith("image/png") || (await frameResponse.arrayBuffer()).byteLength < 100) throw new Error("API source-frame rendering failed");
  const output = path.join(root, ".viscodec", "sessions", body.runId, "preview.mp4");
  for (let i = 0; i < 120 && !existsSync(output); i++) await delay(250);
  if (!existsSync(output)) throw new Error("API encode did not produce an MP4 preview");
  run("ffmpeg", ["-v", "error", "-i", output, "-f", "null", "-"]);
  console.log("Local API encode smoke test passed.");
} finally {
  server.kill("SIGTERM");
}

async function waitForHealth() {
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return; } catch {}
    if (server.exitCode !== null) throw new Error("API process exited during startup");
    await delay(250);
  }
  throw new Error("API health check timed out");
}
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function run(executable, args) { const result = spawnSync(executable, args, { stdio: "inherit" }); if (result.status !== 0) throw new Error(`${executable} exited ${result.status}`); }
