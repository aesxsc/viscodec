import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const platform = process.platform === "win32" ? "windows-x64" : "linux-x64";
const output = path.join(root, "release");
const stage = path.join(root, ".package", "viscodec");
rmSync(path.dirname(stage), { recursive: true, force: true }); mkdirSync(stage, { recursive: true }); mkdirSync(output, { recursive: true });
for (const item of ["dist", "app", "build", "worker", "server", "shared", "scripts", "native/patches", "package.json", "package-lock.json", "vite.config.ts", "next.config.ts", "tsconfig.json", "postcss.config.mjs", "README.md", "LICENSE", "NOTICE", ".openai", "public"]) cp(item);
const native = process.platform === "win32" ? "native/build/x265/viscodec-x265.exe" : "native/build/x265/viscodec-x265";
mkdirSync(path.join(stage, "native", "bin"), { recursive: true }); cpSync(path.join(root, native), path.join(stage, "native", "bin", path.basename(native)));
const archive = path.join(output, `viscodec-${platform}.${process.platform === "win32" ? "zip" : "tar.gz"}`);
const args = process.platform === "win32" ? ["-a", "-c", "-f", archive, "-C", path.dirname(stage), "viscodec"] : ["-czf", archive, "-C", path.dirname(stage), "viscodec"];
if (spawnSync("tar", args, { stdio: "inherit" }).status !== 0) process.exit(1);
const checksum = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(`${archive}.sha256`, `${checksum}  ${path.basename(archive)}\n`);
console.log(archive);
function cp(item) { const from = path.join(root, item); if (existsSync(from)) cpSync(from, path.join(stage, item), { recursive: true }); }
