import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { TraceEvent } from "../shared/trace.js";

export class SessionStore {
  readonly root: string;
  readonly db: DatabaseSync;
  readonly maxDetailBytes: number;
  private detailWrites = 0;

  constructor(root = path.resolve(".viscodec")) {
    this.root = root;
    this.maxDetailBytes = Number(process.env.VISCODEC_DETAIL_CACHE_BYTES || 2 * 1024 * 1024 * 1024);
    mkdirSync(path.join(root, "sessions"), { recursive: true });
    this.db = new DatabaseSync(path.join(root, "sessions.sqlite"));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, source_name TEXT NOT NULL, source_hash TEXT,
        status TEXT NOT NULL, settings_json TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS frame_summary (
        session_id TEXT NOT NULL, frame INTEGER NOT NULL, poc INTEGER,
        frame_type TEXT, qp REAL, bits INTEGER, psnr REAL, ssim REAL,
        PRIMARY KEY(session_id, frame)
      );
      CREATE TABLE IF NOT EXISTS trace_event (
        session_id TEXT NOT NULL, sequence INTEGER NOT NULL,
        phase TEXT NOT NULL, frame INTEGER, json TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'frame', size_bytes INTEGER NOT NULL DEFAULT 0,
        last_access TEXT NOT NULL DEFAULT '',
        PRIMARY KEY(session_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS trace_frame_idx ON trace_event(session_id, frame);
    `);
    for (const migration of ["ALTER TABLE trace_event ADD COLUMN scope TEXT NOT NULL DEFAULT 'frame'", "ALTER TABLE trace_event ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0", "ALTER TABLE trace_event ADD COLUMN last_access TEXT NOT NULL DEFAULT ''"]) {
      try { this.db.exec(migration); } catch { /* already present */ }
    }
  }

  create(id: string, sourceName: string, sourceHash: string, settings: unknown) {
    const now = new Date().toISOString();
    this.db.prepare("INSERT INTO sessions VALUES (?, ?, ?, 'queued', ?, ?, ?, NULL)")
      .run(id, sourceName, sourceHash, JSON.stringify(settings), now, now);
    return path.join(this.root, "sessions", id);
  }

  status(id: string, status: string, error?: string) {
    this.db.prepare("UPDATE sessions SET status=?, updated_at=?, error=? WHERE id=?")
      .run(status, new Date().toISOString(), error ?? null, id);
  }

  event(event: TraceEvent) {
    const serialized = JSON.stringify(event);
    this.db.prepare("INSERT OR REPLACE INTO trace_event(session_id,sequence,phase,frame,json,scope,size_bytes,last_access) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(event.runId, event.sequence, event.phase, event.frame?.inputIndex ?? null, serialized, event.scope, Buffer.byteLength(serialized), new Date().toISOString());
    if (event.explanationKey === "frame.summary" && event.frame) {
      const metric = event.metrics ?? {};
      this.db.prepare("INSERT OR REPLACE INTO frame_summary VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
        event.runId, event.frame.inputIndex, event.frame.poc, event.frame.type ?? null,
        numberOrNull(metric.qp), numberOrNull(metric.bits), numberOrNull(metric.psnr), numberOrNull(metric.ssim),
      );
    }
    if (event.scope === "ctu" && ++this.detailWrites % 512 === 0) this.pruneDetails();
  }

  list() {
    return this.db.prepare("SELECT id, source_name, status, created_at, updated_at, error FROM sessions ORDER BY created_at DESC").all();
  }

  events(id: string, frame?: number) {
    if (frame === undefined) return this.db.prepare("SELECT json FROM trace_event WHERE session_id=? ORDER BY sequence").all(id);
    this.db.prepare("UPDATE trace_event SET last_access=? WHERE session_id=? AND frame=?").run(new Date().toISOString(), id, frame);
    return this.db.prepare("SELECT json FROM trace_event WHERE session_id=? AND frame=? ORDER BY sequence").all(id, frame);
  }

  private pruneDetails() {
    const total = Number((this.db.prepare("SELECT COALESCE(SUM(size_bytes),0) AS bytes FROM trace_event WHERE scope='ctu'").get() as { bytes: number }).bytes);
    if (total <= this.maxDetailBytes) return;
    const victim = this.db.prepare(`SELECT session_id, frame FROM trace_event WHERE scope='ctu' AND frame IS NOT NULL
      AND frame < (SELECT COALESCE(MAX(frame),0)-64 FROM trace_event) ORDER BY last_access ASC LIMIT 1`).get() as { session_id: string; frame: number } | undefined;
    if (victim) this.db.prepare("DELETE FROM trace_event WHERE session_id=? AND frame=? AND scope='ctu'").run(victim.session_id, victim.frame);
  }
}

function numberOrNull(value: unknown) { const number = Number(value); return Number.isFinite(number) ? number : null; }
