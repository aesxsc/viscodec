import http from "node:http";
import { createWriteStream, existsSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { WebSocketServer, type WebSocket } from "ws";
import type { EncodeSettings, TraceEvent } from "../shared/trace.js";
import { dependencyStatus, hashFile, validateSettings, X265Adapter } from "./x265-adapter.js";
import { SessionStore } from "./session-store.js";

const host = "127.0.0.1";
const port = Number(process.env.VISCODEC_API_PORT || 4317);
const store = new SessionStore();
const clients = new Set<WebSocket>();
const sources = new Map<string, string>();
const uploadsRoot = path.resolve(".viscodec", "uploads");
mkdirSync(uploadsRoot, { recursive: true });

function publish(message: TraceEvent | { type: string; [key: string]: unknown }) {
  if ("schemaVersion" in message) store.event(message as TraceEvent);
  const data = JSON.stringify(message);
  for (const client of clients) if (client.readyState === client.OPEN) client.send(data);
}

const adapter = new X265Adapter(publish);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${host}:${port}`);
  const origin = req.headers.origin;
  if (origin && !/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)) return json(res, 403, { error: "Loopback origin required" });
  res.setHeader("Access-Control-Allow-Origin", origin || `http://${host}:${port}`);
  res.setHeader("Access-Control-Allow-Headers", "content-type,x-viscodec-filename");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
  if (url.pathname === "/api/health" && req.method === "GET") return json(res, 200, { ok: true, platform: process.platform, dependencies: dependencyStatus(), nativeTracer: existsSync(path.resolve("native/build/viscodec-x265")) || existsSync(path.resolve("native/build/Release/viscodec-x265.exe")) });
  try {
    if (url.pathname === "/api/sources" && req.method === "POST") {
      const sourceId = cryptoRandomId();
      const name = safeSourceName(String(req.headers["x-viscodec-filename"] || "video"));
      const sourceDir = path.join(uploadsRoot, sourceId);
      const sourcePath = path.join(sourceDir, name);
      mkdirSync(sourceDir, { recursive: true });
      try {
        await pipeline(req, createWriteStream(sourcePath, { flags: "wx" }));
        const size = statSync(sourcePath).size;
        if (!size) throw new Error("Selected source is empty");
        sources.set(sourceId, sourcePath);
        return json(res, 201, { sourceId, sourceName: name, size });
      } catch (error) {
        if (existsSync(sourcePath)) unlinkSync(sourcePath);
        throw error;
      }
    }
    if (url.pathname === "/api/sessions" && req.method === "GET") return json(res, 200, store.list());
    if (url.pathname.startsWith("/api/sessions/") && url.pathname.endsWith("/events") && req.method === "GET") {
      const id = url.pathname.split("/")[3]; const frame = url.searchParams.has("frame") ? Number(url.searchParams.get("frame")) : undefined;
      return json(res, 200, store.events(id, frame).map((row) => JSON.parse(String((row as { json: string }).json))));
    }
    if (url.pathname === "/api/jobs" && req.method === "POST") {
      const body = await readJson(req) as { sourceId?: string; sourcePath?: string; settings?: EncodeSettings };
      const sourcePath = body.sourceId ? sources.get(body.sourceId) : body.sourcePath;
      if (!sourcePath || !existsSync(sourcePath) || !statSync(sourcePath).isFile()) return json(res, 400, { error: "Select a readable source file first" });
      const settings = body.settings ?? { preset: "medium", rateControl: "crf", value: 28, bitDepth: 8, guided: true };
      const errors = validateSettings(settings); if (errors.length) return json(res, 400, { errors });
      const hash = await hashFile(sourcePath); const previewId = cryptoRandomId();
      const sessionPath = store.create(previewId, path.basename(sourcePath), hash, settings);
      const job = await adapter.start(sourcePath, settings, path.dirname(sessionPath), previewId);
      store.status(previewId, "running");
      return json(res, 202, { runId: job.id, sourceName: path.basename(sourcePath) });
    }
    const frameMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)\/frames\/(\d+)\.png$/);
    if (frameMatch && req.method === "GET") {
      const image = await adapter.renderFrame(frameMatch[1], Number(frameMatch[2]));
      res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable", "content-length": image.length }); res.end(image); return;
    }
    const commandMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)\/(pause|resume|step|cancel)$/);
    if (commandMatch && req.method === "POST") { adapter.command(commandMatch[1], commandMatch[2]); return json(res, 202, { ok: true }); }
    return json(res, 404, { error: "Not found" });
  } catch (error) { return json(res, 500, { error: error instanceof Error ? error.message : "Unexpected error" }); }
});

const websocket = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url || "/", `http://${host}:${port}`);
  if (url.pathname !== "/events") { socket.destroy(); return; }
  websocket.handleUpgrade(req, socket, head, (ws) => websocket.emit("connection", ws, req));
});
websocket.on("connection", (ws) => { clients.add(ws); ws.on("close", () => clients.delete(ws)); ws.send(JSON.stringify({ type: "connected" })); });

server.listen(port, host, () => {
  console.log(`viscodec API: http://${host}:${port}`);
});

function json(res: http.ServerResponse, status: number, body: unknown) { res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(body)); }
function readJson(req: http.IncomingMessage) { return new Promise<unknown>((resolve, reject) => { let data = ""; req.on("data", (chunk) => { data += chunk; if (data.length > 1_000_000) reject(new Error("Request too large")); }); req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error("Invalid JSON")); } }); req.on("error", reject); }); }
function cryptoRandomId() { return randomBytes(16).toString("hex"); }
function safeSourceName(value: string) {
  let decoded = value;
  try { decoded = decodeURIComponent(value); } catch {}
  const base = decoded.split(/[\\/]/).pop() || "video";
  return base.replace(/[^a-zA-Z0-9._()\- ]/g, "_").slice(0, 180) || "video";
}
