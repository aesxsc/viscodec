import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const port = await availablePort();
const cli = path.join(root, "node_modules", "vinext", "dist", "cli.js");
const server = spawn(process.execPath, [cli, "start", "--port", String(port), "--hostname", "127.0.0.1"], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
server.stdout.on("data", (chunk) => { output += chunk; });
server.stderr.on("data", (chunk) => { output += chunk; });

try {
  const origin = `http://127.0.0.1:${port}`;
  const page = await waitForPage(origin);
  assert.equal(page.status, 200);
  const html = await page.text();
  const assetPaths = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+\.(?:css|js))"/g)].map((match) => match[1]);
  assert.ok(assetPaths.some((asset) => asset.endsWith(".css")), "rendered page must reference a stylesheet");
  assert.ok(assetPaths.some((asset) => asset.endsWith(".js")), "rendered page must reference browser JavaScript");

  for (const assetPath of new Set(assetPaths)) {
    const response = await fetch(`${origin}${assetPath}`);
    assert.equal(response.status, 200, `${assetPath} must be served`);
    const type = response.headers.get("content-type") || "";
    assert.match(type, assetPath.endsWith(".css") ? /^text\/css/ : /^application\/javascript/);
    assert.ok((await response.arrayBuffer()).byteLength > 0, `${assetPath} must not be empty`);
  }
  console.log(`Production asset smoke passed (${new Set(assetPaths).size} assets)`);
} finally {
  server.kill("SIGTERM");
}

async function waitForPage(origin) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (server.exitCode !== null) throw new Error(`production server exited early\n${output}`);
    try {
      const response = await fetch(origin);
      if (response.ok) return response;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`production server did not become ready\n${output}`);
}

async function availablePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.listen(0, "127.0.0.1", resolve).once("error", reject));
  const address = socket.address();
  assert.ok(address && typeof address === "object");
  const selected = address.port;
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return selected;
}
