import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";

const token = randomBytes(24).toString("hex");
const env = { ...process.env, VISCODEC_TOKEN: token, WRANGLER_LOG_PATH: ".wrangler/wrangler.log" };
const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
const children = [
  spawn(process.execPath, [npmCli, "run", "serve:web"], { env, stdio: "inherit" }),
  spawn(process.execPath, [npmCli, "run", "serve:api"], { env, stdio: "inherit" }),
];

setTimeout(() => {
  const url = `http://localhost:3000/?api=${encodeURIComponent("http://127.0.0.1:4317")}&token=${token}`;
  const command = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  const opener = spawn(command[0], command[1], { detached: true, stdio: "ignore", windowsHide: true });
  opener.unref();
}, 2500);

const stop = () => { for (const child of children) child.kill("SIGTERM"); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
