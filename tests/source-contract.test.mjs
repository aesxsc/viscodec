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
