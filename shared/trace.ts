export const TRACE_SCHEMA_VERSION = 1 as const;

export type TracePhase =
  | "ingest"
  | "lookahead"
  | "rate-control"
  | "partition"
  | "prediction"
  | "transform"
  | "filter"
  | "bitstream";

export type TraceScope = "video" | "gop" | "frame" | "ctu" | "slice" | "nal";

export interface TraceRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  plane?: "Y" | "U" | "V";
}

export interface TraceEvent {
  schemaVersion: typeof TRACE_SCHEMA_VERSION;
  runId: string;
  sequence: number;
  monotonicNs: string;
  phase: TracePhase;
  scope: TraceScope;
  frame?: {
    inputIndex: number;
    poc: number;
    encoderOrder?: number;
    pts?: number;
    dts?: number;
    type?: "I" | "P" | "B";
  };
  region?: TraceRegion;
  metrics?: Record<string, number | string | boolean | null>;
  explanationKey: string;
  source: "x265-instrumented" | "x265-public-api" | "ffmpeg-progress" | "derived";
}

export interface CodecCapabilities {
  codec: "libx265";
  traceSchemaVersion: number;
  phases: TracePhase[];
  guided: boolean;
  normalCapture: boolean;
  bitDepths: number[];
}

export interface EncodeSettings {
  preset: string;
  tune?: string;
  rateControl: "crf" | "abr" | "qp";
  value: number;
  bitDepth: 8 | 10 | 12;
  advanced?: string;
  guided: boolean;
}

export interface CodecAdapter {
  capabilities(): Promise<CodecCapabilities>;
  validate(settings: EncodeSettings): Promise<string[]>;
  start(sourcePath: string, settings: EncodeSettings): Promise<{ runId: string }>;
  command(runId: string, command: "pause" | "resume" | "step" | "cancel", argument?: string): Promise<void>;
}
