import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const x265 = path.join(root, "third_party", "x265");
const marker = path.join(x265, "source", "common", "viscodec_trace.h");
const patch = path.join(root, "native", "patches", "x265-viscodec.patch");

run("git", ["submodule", "update", "--init", "--recursive"], root);
if (!existsSync(marker)) run("git", ["apply", "--whitespace=nowarn", patch], x265);
const configure = ["-S", "native", "-B", "native/build", "-DCMAKE_BUILD_TYPE=Release"];
if (!process.env.CMAKE_GENERATOR && spawnSync("ninja", ["--version"], { stdio: "ignore" }).status === 0) configure.push("-G", "Ninja");
run("cmake", configure, root);
run("cmake", ["--build", "native/build", "--config", "Release", "--target", "cli", "--parallel"], root);

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
