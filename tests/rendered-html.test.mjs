import assert from "node:assert/strict";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html" } }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) }, IMAGES: {} }, { waitUntil() {}, passThroughOnException() {} });
}

test("server-renders the viscodec application shell", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<title>viscodec — See compression happen<\/title>/i);
  assert.match(html, /Picture decisions/);
  assert.match(html, /Bitstream anatomy/);
  assert.match(html, /Whole-video story/);
  assert.match(html, /Follow one picture through x265/);
  assert.match(html, /How to read these numbers/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|react-loading-skeleton/i);
});
