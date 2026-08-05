import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const target = path.resolve("node_modules/vinext/dist/server/static-file-cache.js");
const source = await readFile(target, "utf8");
const original = "relativePath: path.relative(base, batch[j]),";
const fixed = 'relativePath: path.relative(base, batch[j]).split(path.sep).join("/"),';

if (source.includes(fixed)) {
  console.log("vinext static-path compatibility patch already applied");
} else if (source.includes(original)) {
  await writeFile(target, source.replace(original, fixed));
  console.log("Applied vinext Windows static-path compatibility patch");
} else {
  throw new Error("vinext static file cache changed; compatibility patch needs review");
}
