import { spawn } from "node:child_process";
import path from "node:path";

const env = { ...process.env, WRANGLER_LOG_PATH: ".wrangler/wrangler.log" };
const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
const children = [
  spawn(process.execPath, [npmCli, "run", "serve:web"], { env, stdio: "inherit" }),
  spawn(process.execPath, [npmCli, "run", "serve:api"], { env, stdio: "inherit" }),
];

const pageUrl = `http://localhost:3000/?api=${encodeURIComponent("http://127.0.0.1:4317")}`;
const stop = () => { for (const child of children) child.kill("SIGTERM"); };
void openWhenReady();

async function openWhenReady() {
  try {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (children.some((child) => child.exitCode !== null)) throw new Error("A viscodec service stopped during startup. Check whether ports 3000 or 4317 are already in use.");
      const ready = await Promise.all([
        fetch("http://127.0.0.1:3000/", { signal: AbortSignal.timeout(700) }).then((response) => response.ok).catch(() => false),
        fetch("http://127.0.0.1:4317/api/health", { signal: AbortSignal.timeout(700) }).then((response) => response.ok).catch(() => false),
      ]);
      if (ready.every(Boolean)) {
        const command = process.platform === "win32" ? ["cmd", ["/c", "start", "", pageUrl]] : ["xdg-open", [pageUrl]];
        const opener = spawn(command[0], command[1], { detached: true, stdio: "ignore", windowsHide: true });
        opener.unref();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("viscodec did not become ready within one minute.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    stop();
    process.exitCode = 1;
  }
}

process.on("SIGINT", stop); process.on("SIGTERM", stop);
