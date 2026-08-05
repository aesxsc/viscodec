import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("trace schema and native patch remain versioned and source-attributed", async () => {
  const [schema, patch] = await Promise.all([
    readFile(new URL("../shared/trace.ts", import.meta.url), "utf8"),
    readFile(new URL("../native/patches/x265-viscodec.patch", import.meta.url), "utf8"),
  ]);
  assert.match(schema, /TRACE_SCHEMA_VERSION = 1/);
  assert.match(schema, /"x265-instrumented"/);
  for (const phase of ["lookahead", "rate-control", "partition", "prediction", "transform", "filter"]) assert.match(patch, new RegExp(phase));
});

test("private runtime artifacts are excluded from git", async () => {
  const ignore = await readFile(new URL("../.gitignore", import.meta.url), "utf8");
  for (const path of [".viscodec/", "outputs/", "sessions/", "traces/", ".env"]) assert.match(ignore, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("local control has no session token and source selection uses a file input", async () => {
  const [server, visualizer, launcher, readme] = await Promise.all([
    readFile(new URL("../server/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/Visualizer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../scripts/start.mjs", import.meta.url), "utf8"),
    readFile(new URL("../README.md", import.meta.url), "utf8"),
  ]);
  const productSource = [server, visualizer, launcher, readme].join("\n");
  assert.doesNotMatch(productSource, /VISCODEC_TOKEN|x-viscodec-token|session token|[?&]token=/i);
  assert.match(visualizer, /type="file"/);
  assert.match(visualizer, /accept="video\/\*/);
  assert.match(server, /\/api\/sources/);
  assert.match(visualizer, /waitForEncoder/);
  assert.match(visualizer, /scheduleRetry/);
  assert.match(visualizer, /fileInput\.current\.value = ""/);
  assert.match(launcher, /\/api\/health/);
  assert.doesNotMatch(launcher, /setTimeout\(\(\) => \{[\s\S]*2500/);
});
