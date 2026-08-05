import { execFileSync } from "node:child_process";

const staged = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR"], { encoding: "utf8" }).trim().split(/\r?\n/).filter(Boolean);
if (!staged.length) process.exit(0);
const forbiddenNames = /(?:^|\/)(?:\.env(?:\.|$)|\.viscodec|sessions?|outputs?|traces?|media)(?:\/|$)/i;
const identity = [process.env.USERNAME, process.env.USER, process.env.COMPUTERNAME].filter((v) => v && v.length >= 6);
const patterns = [/[A-Za-z]:\\Users\\[^\\\s]+/g, /\/(?:home|Users)\/[^/\s]+/g, /(?:ghp|github_pat)_[A-Za-z0-9_]+/g];
const failures = [];
for (const file of staged) {
  if (forbiddenNames.test(file)) failures.push(`${file}: private artifact path`);
  let content = "";
  try { content = execFileSync("git", ["show", `:${file}`], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }); } catch { continue; }
  if (patterns.some((pattern) => pattern.test(content)) || identity.some((value) => content.toLowerCase().includes(value.toLowerCase()))) failures.push(`${file}: possible local identity or credential`);
}
if (failures.length) { console.error(`Privacy check failed:\n${failures.join("\n")}`); process.exit(1); }
console.log(`Privacy check passed for ${staged.length} staged files.`);
