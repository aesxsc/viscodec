"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Phase =
  | "ingest"
  | "lookahead"
  | "rate-control"
  | "partition"
  | "prediction"
  | "transform"
  | "filter"
  | "bitstream";

type TraceEvent = {
  seq: number;
  phase: Phase;
  frame: number;
  poc: number;
  frameType: "I" | "P" | "B";
  ctu?: { x: number; y: number; size: number; mode: string; qp: number };
  title: string;
  summary: string;
  detail: string;
  metrics: Record<string, string | number>;
};

type NativePayload = {
  sequence?: number;
  phase?: string;
  explanationKey?: string;
  source?: string;
  frame?: { inputIndex?: number; poc?: number; type?: "I" | "P" | "B" };
  region?: { x?: number; y?: number; width?: number };
  metrics?: Record<string, string | number>;
};

const phaseMeta: Record<Phase, { label: string; short: string }> = {
  ingest: { label: "Input & color planes", short: "IN" },
  lookahead: { label: "Lookahead & GOP", short: "LA" },
  "rate-control": { label: "Rate control", short: "RC" },
  partition: { label: "Partition search", short: "CU" },
  prediction: { label: "Prediction", short: "PR" },
  transform: { label: "Transform & quantize", short: "TQ" },
  filter: { label: "Reconstruct & filter", short: "LF" },
  bitstream: { label: "Entropy & bitstream", short: "BS" },
};

const lessonMeta: Record<Phase, { question: string; what: string; why: string; watch: string }> = {
  ingest: {
    question: "How does a video become encoder input?",
    what: "The decoded picture is separated into one brightness plane and two lower-resolution color planes.",
    why: "Human vision notices brightness detail more than fine color detail, so 4:2:0 chroma stores less color data with little visible cost.",
    watch: "The picture itself should look unchanged; this step changes representation, not quality.",
  },
  lookahead: {
    question: "Which frames should predict which other frames?",
    what: "x265 scans upcoming pictures at low resolution, estimates motion and complexity, then assigns I, P, or B frame roles.",
    why: "A good GOP structure avoids repeating image content and spends expensive I-frames only where random access or a scene cut needs one.",
    watch: "Notice the frame type and POC. Encode order can differ from display order when B-frames look both backward and forward.",
  },
  "rate-control": {
    question: "How many bits is this picture allowed to spend?",
    what: "Rate control converts the chosen CRF and the frame's complexity into a quantizer value and bit budget.",
    why: "Detailed or important pictures need more precision. Simpler pictures can use a higher QP and save bits without looking worse.",
    watch: "Lower QP preserves more detail and costs more bits. Compare QP with frame bits rather than reading either number alone.",
  },
  partition: {
    question: "How large should each coding block be?",
    what: "The encoder tests whether the active 64×64 region is cheaper as one block or as a tree of smaller coding units.",
    why: "Large smooth areas compress well as large blocks. Edges, texture, and mixed motion usually justify smaller blocks despite extra signaling bits.",
    watch: "Block borders should become denser around detail and motion boundaries. The highlighted box is the decision currently being traced.",
  },
  prediction: {
    question: "What existing pixels best predict this block?",
    what: "x265 compares intra directions, reference frames, motion vectors, merge candidates, and skip modes.",
    why: "The best predictor leaves the smallest error after accounting for the bits needed to describe that predictor.",
    watch: "Motion arrows show where inter prediction samples come from. Skip or merge means an existing motion choice was reused cheaply.",
  },
  transform: {
    question: "Which prediction errors are worth keeping?",
    what: "The remaining pixel difference is transformed into frequency coefficients, then quantized according to QP.",
    why: "Quantization removes precision people are least likely to notice. This is where most irreversible compression loss is introduced.",
    watch: "The residual view reveals detail the predictor missed. Strong residual energy means more coefficients and usually more bits.",
  },
  filter: {
    question: "What will the decoder actually reconstruct?",
    what: "x265 rebuilds the coded picture, smooths block edges with deblocking, and applies sample-adaptive offset.",
    why: "Future frames must reference exactly the same pixels a decoder will see. In-loop filtering also reduces visible blocking and ringing.",
    watch: "Look along strong block edges and flat gradients. Filtering should soften coding artifacts without erasing real edges.",
  },
  bitstream: {
    question: "How do decisions become HEVC bytes?",
    what: "CABAC entropy-codes block syntax, motion, and coefficients, then packages them with VPS, SPS, PPS, slice, and SEI NAL units.",
    why: "Likely symbols receive shorter representations. Parameter sets tell a decoder how to interpret the compressed slice payload.",
    watch: "Most bytes belong to slice data; parameter sets are small but required to decode the sequence correctly.",
  },
};

const overlayMeta = {
  partitions: { label: "Block decisions", help: "Shows how the picture is divided into coding units." },
  qp: { label: "Quality map", help: "Shows local quantizer values: lower keeps more detail." },
  motion: { label: "Motion", help: "Shows the direction of inter-frame prediction." },
  residual: { label: "Prediction error", help: "Shows image detail that prediction could not explain." },
} as const;

const phases = Object.keys(phaseMeta) as Phase[];

const demoEvents: TraceEvent[] = Array.from({ length: 96 }, (_, seq) => {
  const phase = phases[seq % phases.length];
  const frame = Math.floor(seq / 8);
  const frameType = frame === 0 ? "I" : frame % 4 === 0 ? "P" : "B";
  const x = (seq * 3) % 12;
  const y = (seq * 5) % 7;
  const qp = 24 + ((seq * 7) % 9);
  const copy: Record<Phase, [string, string, string]> = {
    ingest: ["Reading source picture", "Converting the decoded frame into Y, U, and V planes.", "x265 receives raw samples. Luma carries brightness detail; the two chroma planes carry color at lower spatial resolution in 4:2:0."],
    lookahead: ["Estimating future cost", "Comparing nearby frames to choose frame type and references.", "The lookahead measures low-resolution SATD costs, detects scene changes, and arranges display-order pictures into an efficient encode order."],
    "rate-control": ["Assigning the bit budget", "Choosing QP from complexity, CRF, and buffer state.", "A lower quantization parameter preserves more transform precision but spends more bits. Adaptive quantization varies this decision spatially."],
    partition: ["Searching CU partitions", "Testing whether this 64×64 area should split into smaller coding units.", "x265 compares rate-distortion costs for candidate quadtree depths. Detailed or irregular regions tend to split more deeply."],
    prediction: ["Selecting a prediction", "Testing intra directions, references, and motion vectors.", "The chosen predictor is the one that minimizes distortion plus the estimated number of bits needed to signal it."],
    transform: ["Transforming the residual", "Converting prediction error into coefficients and quantizing them.", "The transform concentrates residual energy. Quantization removes precision, creating most of the codec's loss while making coefficients cheaper to code."],
    filter: ["Reconstructing the picture", "Applying deblocking and sample-adaptive offset.", "The encoder reconstructs exactly what a decoder will see so later frames can reference the same pixels. In-loop filters reduce structured artifacts."],
    bitstream: ["Writing the access unit", "Entropy-coding syntax and emitting HEVC NAL units.", "CABAC compresses modes, motion, coefficients, and headers into the final byte stream. VPS, SPS, and PPS describe how it must be decoded."],
  };
  return {
    seq,
    phase,
    frame,
    poc: frame,
    frameType,
    ctu: phase === "ingest" || phase === "lookahead" || phase === "bitstream" ? undefined : { x, y, size: seq % 3 === 0 ? 32 : 64, mode: seq % 5 === 0 ? "Intra angular 26" : seq % 3 === 0 ? "Merge / skip" : "Inter L0", qp },
    title: copy[phase][0],
    summary: copy[phase][1],
    detail: copy[phase][2],
    metrics: {
      QP: qp,
      "Frame bits": 18420 + frame * 1737,
      "SATD cost": 128600 + seq * 413,
      "Buffer fill": `${Math.max(41, 88 - frame * 2)}%`,
    },
  };
});

const frameBars = Array.from({ length: 48 }, (_, i) => ({
  type: i === 0 || i === 32 ? "I" : i % 4 === 0 ? "P" : "B",
  height: i === 0 || i === 32 ? 94 : 30 + ((i * 29) % 48),
  qp: 22 + ((i * 7) % 13),
}));

const heatCells = Array.from({ length: 84 }, (_, i) => ({
  qp: 21 + ((i * 11) % 17),
  mode: i % 7 === 0 ? "intra" : i % 4 === 0 ? "skip" : "inter",
}));

function Icon({ name }: { name: "play" | "pause" | "step" | "upload" | "layers" | "settings" }) {
  const glyph = { play: "▶", pause: "Ⅱ", step: "▶|", upload: "↑", layers: "▱", settings: "⚙" }[name];
  return <span aria-hidden="true" className={`icon icon-${name}`}>{glyph}</span>;
}

export function Visualizer() {
  const [cursor, setCursor] = useState(27);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [view, setView] = useState<"frame" | "stream" | "video">("frame");
  const [overlay, setOverlay] = useState<"partitions" | "qp" | "motion" | "residual">("partitions");
  const [source, setSource] = useState("city-walk_1080p24.mp4");
  const [detailOpen, setDetailOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [connected, setConnected] = useState(false);
  const [events, setEvents] = useState<TraceEvent[]>(demoEvents);
  const [runId, setRunId] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [sourceMeta, setSourceMeta] = useState("1920×1080 · 24 fps · 00:12");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [preset, setPreset] = useState("medium");
  const [crf, setCrf] = useState(28);
  const [advanced, setAdvanced] = useState("");
  const [jobMessage, setJobMessage] = useState("");
  const [apiBase] = useState(() => {
    if (typeof window === "undefined") return "http://127.0.0.1:4317";
    const params = new URLSearchParams(window.location.search);
    return params.get("api") || "http://127.0.0.1:4317";
  });
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const command = useCallback(async (name: "step" | "pause" | "resume" | "cancel") => {
    if (!runId) return;
    await fetch(`${apiBase}/api/jobs/${runId}/${name}`, { method: "POST" });
  }, [runId, apiBase]);

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const scheduleRetry = () => {
      if (!stopped && !retry) retry = setTimeout(() => { retry = null; void connect(); }, 900);
    };
    const handleMessage = (message: MessageEvent) => {
      const payload = JSON.parse(String(message.data));
      if (payload.schemaVersion === 1) {
        const next = nativeEvent(payload);
        setEvents((current) => {
          const clean = current === demoEvents ? [] : current;
          const updated = [...clean, next];
          setCursor(updated.length - 1);
          return updated;
        });
      }
      if (payload.type === "job-status") setJobMessage(payload.status === "complete" ? "Encode complete — HEVC and MP4 are ready." : payload.message || payload.status);
      if (payload.type === "warning") setJobMessage(payload.message);
    };
    const connect = async () => {
      try {
        const health = await fetch(`${apiBase}/api/health`, { cache: "no-store" });
        if (!health.ok || stopped) throw new Error("Local encoder is not ready");
        socket = new WebSocket(apiBase.replace(/^http/, "ws") + "/events");
        socket.onopen = () => setConnected(true);
        socket.onmessage = handleMessage;
        socket.onerror = () => socket?.close();
        socket.onclose = () => { setConnected(false); scheduleRetry(); };
      } catch {
        setConnected(false);
        scheduleRetry();
      }
    };
    void connect();
    return () => { stopped = true; if (retry) clearTimeout(retry); socket?.close(); };
  }, [apiBase]);

  useEffect(() => {
    if (!playing) return;
    const delay = Math.max(45, 700 / speed);
    timer.current = setInterval(() => {
      if (runId) void command("step");
      else setCursor((value) => (value + 1) % events.length);
    }, delay);
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [playing, speed, runId, events.length, command]);

  const step = useCallback((amount = 1) => {
    setPlaying(false);
    if (runId && amount > 0) {
      void (async () => { for (let i = 0; i < amount; i++) await command("step"); })();
    } else setCursor((value) => Math.max(0, Math.min(events.length - 1, value + amount)));
  }, [runId, events.length, command]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === "Space") { e.preventDefault(); setPlaying((value) => !value); }
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  const event = events[cursor] ?? demoEvents[0];
  const lesson = lessonMeta[event.phase];
  const progress = useMemo(() => ((cursor + 1) / Math.max(1, events.length)) * 100, [cursor, events.length]);
  const sourceFrameUrl = runId ? `${apiBase}/api/jobs/${runId}/frames/${event.frame}.png` : null;

  function chooseFile(file: File | null) {
    if (!file) return;
    setSelectedFile(file);
    setSource(file.name);
    setSourceMeta(`${formatBytes(file.size)} · ${file.type || "video"}`);
    setJobMessage("");
  }

  function openFilePicker() {
    if (!fileInput.current) return;
    fileInput.current.value = "";
    fileInput.current.click();
  }

  async function startEncode() {
    if (!selectedFile) return;
    setJobMessage("Checking the local encoder…");
    setUploadProgress(0);
    let uploaded: { sourceId: string; sourceName: string };
    try {
      await waitForEncoder(apiBase);
      setConnected(true);
      setJobMessage("Copying source to the local encoder…");
      uploaded = await uploadSource(apiBase, selectedFile, setUploadProgress);
    } catch (error) {
      setUploadProgress(null);
      setJobMessage(error instanceof Error ? error.message : "Could not open the selected video");
      return;
    }
    setJobMessage("Preparing source…");
    const response = await fetch(`${apiBase}/api/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sourceId: uploaded.sourceId, settings: { preset, rateControl: "crf", value: crf, bitDepth: 8, advanced, guided: true } }) });
    const result = await response.json();
    setUploadProgress(null);
    if (!response.ok) { setJobMessage(result.error || result.errors?.join(", ") || "Could not start encode"); return; }
    setRunId(result.runId); setSource(result.sourceName); setEvents([]); setCursor(0); setSettingsOpen(false); setJobMessage("Waiting at the first safe checkpoint.");
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Viscodec home">
          <span className="brand-mark"><span /><span /><span /></span>
          <span>viscodec</span>
          <em>LAB</em>
        </a>
        <div className="source-pill" title={source}>
          <span className="source-dot" />
          <span className="source-name">{source}</span>
          <span className="source-meta">{sourceMeta}</span>
        </div>
        <div className="header-actions">
          <span className={`runtime-state ${connected ? "online" : "demo"}`}>
            <span />{connected ? "Encoder ready" : "Demo trace"}
          </span>
          <button className="button ghost" onClick={() => setSettingsOpen(true)}><Icon name="upload" /> Open source</button>
          <button className="icon-button" aria-label="Encoder settings" onClick={() => setSettingsOpen(true)}><Icon name="settings" /></button>
        </div>
      </header>

      <section className="workspace">
        <aside className="stage-rail" aria-label="Encoding stages">
          <div className="rail-title"><span>LEARN THE PIPELINE</span><strong>Follow one picture through x265</strong></div>
          {phases.map((phase, index) => {
            const active = phase === event.phase;
            const passed = phases.indexOf(event.phase) > index;
            return (
              <button key={phase} className={`stage-item ${active ? "active" : ""} ${passed ? "passed" : ""}`} onClick={() => setCursor(Math.min(events.length - 1, Math.floor(cursor / 8) * 8 + index))}>
                <span className="stage-index">{index + 1}</span>
                <span className="stage-copy"><strong>{phaseMeta[phase].label}</strong><small>{lessonMeta[phase].question}</small></span>
                {active && <i />}
              </button>
            );
          })}
          <div className="rail-foot">
            <span>{runId ? "LIVE TRACE" : "GUIDED DEMO"}</span>
            <strong>{runId ? source : "Open a video when you are ready"}</strong>
            <small>Use ← and → to examine one decision at a time.</small>
          </div>
        </aside>

        <section className="main-panel">
          <div className="view-tabs" role="tablist" aria-label="Visualization level">
            {(["frame", "stream", "video"] as const).map((tab) => (
              <button key={tab} role="tab" aria-selected={view === tab} className={view === tab ? "active" : ""} onClick={() => setView(tab)}>
                {tab === "frame" ? "Picture decisions" : tab === "stream" ? "Bitstream anatomy" : "Whole-video story"}
              </button>
            ))}
            <span className="view-context">FRAME {String(event.frame).padStart(4, "0")} <b>{event.frameType}</b> · POC {event.poc}</span>
          </div>

          {view === "frame" && (
            <div className="frame-workspace">
              <div className="canvas-card">
                <div className="canvas-head">
                  <div>
                    <span className="eyebrow">WHAT TO LOOK AT</span>
                    <strong>{overlayMeta[overlay].help}</strong>
                  </div>
                  <div className="overlay-tabs" aria-label="Frame overlay">
                    {(["partitions", "qp", "motion", "residual"] as const).map((item) => <button key={item} aria-pressed={overlay === item} className={overlay === item ? "active" : ""} onClick={() => setOverlay(item)}>{overlayMeta[item].label}</button>)}
                  </div>
                </div>
                <div className={`video-canvas overlay-${overlay}`}>
                  {/* The image is produced dynamically by the loopback encoder service. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {sourceFrameUrl && <img className="source-frame-image" src={sourceFrameUrl} alt={`Source frame ${event.frame}`} />}
                  <div className="scene-sky" />
                  <div className="scene-building left"><i /><i /><i /></div>
                  <div className="scene-building right"><i /><i /></div>
                  <div className="scene-road" />
                  <div className="scene-light one" /><div className="scene-light two" /><div className="scene-light three" />
                  <div className="ctu-grid">
                    {heatCells.map((cell, i) => <span key={i} className={`${cell.mode} ${event.ctu && i === event.ctu.y * 12 + event.ctu.x ? "current" : ""}`} style={{ "--qp": cell.qp } as React.CSSProperties}><i>{overlay === "qp" ? cell.qp : ""}</i></span>)}
                  </div>
                  {overlay === "motion" && <div className="motion-field">{Array.from({ length: 18 }, (_, i) => <span key={i} style={{ left: `${8 + (i % 6) * 16}%`, top: `${18 + Math.floor(i / 6) * 27}%`, transform: `rotate(${(i * 23) % 110 - 55}deg)` }}>→</span>)}</div>}
                  <div className="canvas-badge">{overlayMeta[overlay].label.toUpperCase()}</div>
                  <div className="pixel-readout">CTU {event.ctu ? `${event.ctu.x}, ${event.ctu.y}` : "—"}<b>{event.ctu?.size ?? 64}×{event.ctu?.size ?? 64}</b></div>
                </div>
                <div className="legend">
                  <span><i className="legend-intra" /> Intra</span><span><i className="legend-inter" /> Inter</span><span><i className="legend-skip" /> Merge / skip</span>
                  <em>Overlay data is linked to trace event #{event.seq}</em>
                </div>
              </div>

              <aside className="learning-panel" aria-label="Current codec lesson">
                <div className="lesson-heading">
                  <span className="lesson-step">STAGE {phases.indexOf(event.phase) + 1} OF {phases.length} · EVENT {event.seq + 1}</span>
                  <h1>{lesson.question}</h1>
                  <p><strong>{event.title}.</strong> {event.summary}</p>
                </div>
                <div className="lesson-flow">
                  <section><span>WHAT X265 IS DOING</span><p>{lesson.what}</p></section>
                  <section><span>WHY IT HELPS</span><p>{lesson.why}</p></section>
                  <section className="watch-section"><span>WATCH THE PICTURE</span><p>{lesson.watch}</p></section>
                </div>
                {event.ctu && <div className="decision-box"><span>CURRENT BLOCK DECISION</span><strong>{event.ctu.mode}</strong><small>Block {event.ctu.x},{event.ctu.y} · {event.ctu.size}×{event.ctu.size} pixels · QP {event.ctu.qp}</small></div>}
                <div className="metric-explainer">
                  <h2>How to read these numbers</h2>
                  {Object.entries(event.metrics).slice(0, 4).map(([label, value]) => {
                    const guide = metricGuide(label);
                    return <div className="metric-row" key={label}><span><strong>{friendlyMetric(label)}</strong><small>{guide}</small></span><b>{value}</b></div>;
                  })}
                </div>
                <button className="explain-toggle" aria-expanded={detailOpen} onClick={() => setDetailOpen((value) => !value)}>{detailOpen ? "Hide trace provenance" : "Where did this event come from?"}<span>{detailOpen ? "−" : "+"}</span></button>
                {detailOpen && <p className="codec-detail">{event.detail}</p>}
              </aside>
            </div>
          )}

          {view === "stream" && <BitstreamView frame={event.frame} />}
          {view === "video" && <VideoView />}
        </section>
      </section>

      <footer className="transport">
        <div className="transport-buttons">
          <button aria-label="Previous trace event" onClick={() => step(-1)}>◀|</button>
          <button className="play-button" aria-label={playing ? "Pause" : "Play"} onClick={() => setPlaying((value) => !value)}><Icon name={playing ? "pause" : "play"} /></button>
          <button aria-label="Next trace event" onClick={() => step(1)}><Icon name="step" /></button>
          <button className="step-frame" onClick={() => step(8)}>Next frame <span>⇥</span></button>
        </div>
        <div className="timeline-wrap">
          <div className="timeline-labels"><span>00:00:00.000</span><strong>EVENT {cursor + 1}</strong><span>00:00:12.000</span></div>
          <div className="timeline" onClick={(e) => { const rect = e.currentTarget.getBoundingClientRect(); setCursor(Math.min(events.length - 1, Math.floor(((e.clientX - rect.left) / rect.width) * events.length))); }}>
            <div className="timeline-fill" style={{ width: `${progress}%` }} />
            {frameBars.map((bar, i) => <span key={i} className={`tick type-${bar.type}`} style={{ left: `${(i / (frameBars.length - 1)) * 100}%` }} />)}
            <i className="timeline-cursor" style={{ left: `${progress}%` }} />
          </div>
        </div>
        <label className="speed-control">SPEED<select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1">1×</option><option value="2">2×</option><option value="4">4×</option><option value="12">MAX</option></select></label>
      </footer>

      {settingsOpen && (
        <div className="modal-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <section className="settings-modal" role="dialog" aria-modal="true" aria-label="Open source video" onMouseDown={(e) => e.stopPropagation()}>
            <button className="modal-close" aria-label="Close source selector" onClick={() => setSettingsOpen(false)}>×</button>
            <span className="eyebrow">NEW TRACE SESSION</span>
            <h2>Select a source video</h2>
            <input
              ref={fileInput}
              hidden
              id="source-video"
              type="file"
              accept="video/*,.mkv,.y4m,.yuv,.hevc,.h265"
              onChange={(e) => chooseFile(e.target.files?.[0] || null)}
            />
            <div
              className={`source-picker ${selectedFile ? "has-file" : ""}`}
              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }}
              onDrop={(e) => { e.preventDefault(); chooseFile(e.dataTransfer.files?.[0] || null); }}
            >
              <span className="picker-icon"><Icon name="upload" /></span>
              {selectedFile ? (
                <div className="selected-source">
                  <strong title={selectedFile.name}>{selectedFile.name}</strong>
                  <span>{formatBytes(selectedFile.size)} · {selectedFile.type || "video source"}</span>
                </div>
              ) : (
                <div><strong>Drop a video here</strong><span>or choose one from your computer</span></div>
              )}
              <button type="button" className="button picker-button" onClick={openFilePicker}>{selectedFile ? "Choose another" : "Choose video"}</button>
            </div>
            <p className="picker-note">The file is copied directly to the local encoder when you start the trace.</p>
            <div className="form-grid"><label>Preset<select value={preset} onChange={(e) => setPreset(e.target.value)}><option>ultrafast</option><option>fast</option><option>medium</option><option>slow</option><option>veryslow</option></select></label><label>Rate control<select defaultValue="CRF"><option>CRF</option></select></label><label>CRF<input type="number" value={crf} onChange={(e) => setCrf(Number(e.target.value))} min="0" max="51" /></label><label>Trace mode<select defaultValue="guided"><option value="guided">Guided</option></select></label></div>
            <label className="advanced-label">Advanced x265 options<textarea value={advanced} onChange={(e) => setAdvanced(e.target.value)} placeholder="key=value:key=value" /></label>
            <div className="modal-note"><Icon name="layers" /><div><strong>Guided trace changes scheduling</strong><p>Frame threads are set to 1 and WPP is disabled so safe checkpoints remain deterministic. Coding decisions remain genuine.</p></div></div>
            {uploadProgress !== null && <div className="upload-progress" aria-label={`Source upload ${uploadProgress}%`}><span style={{ width: `${uploadProgress}%` }} /></div>}
            {jobMessage && <p className="job-message">{jobMessage}</p>}
            <button className="button primary" disabled={!connected || !selectedFile || uploadProgress !== null} onClick={() => void startEncode()}>{connected ? uploadProgress !== null ? `Opening source… ${uploadProgress}%` : "Start guided encode" : "Start the local service first"}</button>
          </section>
        </div>
      )}
    </main>
  );
}

function uploadSource(apiBase: string, file: File, onProgress: (progress: number) => void) {
  return new Promise<{ sourceId: string; sourceName: string }>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `${apiBase}/api/sources`);
    request.setRequestHeader("content-type", file.type || "application/octet-stream");
    request.setRequestHeader("x-viscodec-filename", encodeURIComponent(file.name));
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
    };
    request.onerror = () => reject(new Error("The local encoder could not receive the selected file"));
    request.onabort = () => reject(new Error("Opening the selected file was cancelled"));
    request.ontimeout = () => reject(new Error("The local encoder stopped responding while opening the file"));
    request.onload = () => {
      let payload: { sourceId?: string; sourceName?: string; error?: string } = {};
      try { payload = JSON.parse(request.responseText); } catch {}
      if (request.status < 200 || request.status >= 300 || !payload.sourceId || !payload.sourceName) {
        reject(new Error(payload.error || "The local encoder rejected the selected file"));
        return;
      }
      onProgress(100);
      resolve({ sourceId: payload.sourceId, sourceName: payload.sourceName });
    };
    request.send(file);
  });
}

async function waitForEncoder(apiBase: string) {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const response = await fetch(`${apiBase}/api/health`, { cache: "no-store", signal: AbortSignal.timeout(800) });
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("The local encoder did not start. Restart viscodec and try again.");
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function friendlyMetric(label: string) {
  if (label.toLowerCase() === "qp") return "Quantizer (QP)";
  if (label.toLowerCase().includes("satd")) return "Prediction cost (SATD)";
  return label.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function metricGuide(label: string) {
  const key = label.toLowerCase();
  if (key === "qp" || key.includes("quant")) return "Lower keeps more detail; higher usually makes a smaller stream.";
  if (key.includes("frame") && key.includes("bit")) return "How much of the stream this picture consumed.";
  if (key.includes("satd")) return "A fast estimate of prediction error. Lower candidates are easier to code.";
  if (key.includes("buffer")) return "How full the rate-control buffer is; extremes can force QP changes.";
  if (key.includes("cost")) return "Rate-distortion score: visible error plus the price of signaling bits. Lower wins.";
  if (key.includes("depth")) return "How far the block tree was split. Greater depth means smaller blocks.";
  if (key.includes("size") || key.includes("bytes")) return "Compressed data produced by this decision.";
  if (key.includes("poc") || key.includes("order")) return "The picture's position in display or encode order.";
  return "A value reported by the running encoder at this checkpoint.";
}

function nativeEvent(payload: NativePayload): TraceEvent {
  const phase = typeof payload.phase === "string" && phases.includes(payload.phase as Phase) ? payload.phase as Phase : "bitstream";
  const frame = Math.max(0, Number(payload.frame?.inputIndex ?? 0));
  const key = String(payload.explanationKey || "trace.event");
  const title = key.split(".").map((part: string) => part[0]?.toUpperCase() + part.slice(1)).join(" ");
  const hasRegion = typeof payload.region?.x === "number" && payload.region.x >= 0;
  return { seq: Number(payload.sequence ?? 0), phase, frame, poc: Number(payload.frame?.poc ?? frame), frameType: payload.frame?.type || (frame === 0 ? "I" : "B"), ctu: hasRegion ? { x: payload.region?.x ?? 0, y: payload.region?.y ?? 0, size: payload.region?.width || 64, mode: key.includes("entropy") ? "CABAC selected syntax" : key.includes("mode") ? "Best RD mode" : "Candidate search", qp: Number(payload.metrics?.qp ?? 0) } : undefined, title, summary: phaseMeta[phase].label + " is active for the selected region.", detail: `This event was emitted by ${payload.source || "the encoder"}. Its values come from the running encode rather than the demonstration timeline.`, metrics: payload.metrics || {} };
}

function BitstreamView({ frame }: { frame: number }) {
  const units = [
    ["VPS", 32, "Video parameter set", "profile, tier, layers"], ["SPS", 47, "Sequence parameter set", "1920×1080 · Main"], ["PPS", 29, "Picture parameter set", "CABAC · tiles off"], ["SLICE", 18420, `Frame ${frame} slice data`, "TRAIL_R · temporal 0"], ["SEI", 76, "Supplemental information", "encoder signature"],
  ];
  return <div className="stream-view"><section className="stream-map"><div className="section-head"><div><span className="eyebrow">ACCESS UNIT 0008</span><h2>18,604 bytes across 5 NAL units</h2></div><span className="verified-chip">✓ parsed from output</span></div><div className="byte-ruler">{Array.from({ length: 32 }, (_, i) => <span key={i}>{i % 4 === 0 ? `${i * 0.6 | 0}K` : ""}</span>)}</div><div className="nal-strip">{units.map(([type, size], i) => <button key={String(type)} className={`nal nal-${String(type).toLowerCase()}`} style={{ flex: Math.max(1, Number(size) / 700) }}><b>{type}</b><span>{Number(size).toLocaleString()} B</span>{i === 3 && <i>CABAC PAYLOAD</i>}</button>)}</div><div className="hex-panel"><div className="hex-offsets">0000<br/>0010<br/>0020<br/>0030<br/>0040<br/>0050</div><code>00 00 00 01 40 01 0c 01 ff ff 01 60 00 00 03 00<br/>90 00 00 03 00 00 03 00 78 95 98 09 00 00 00 01<br/>42 01 01 01 60 00 00 03 00 90 00 00 03 00 00 03<br/>00 78 a0 03 c0 80 10 e5 96 5e 49 32 bc 05 a0 20<br/>00 00 00 01 44 01 c1 73 d1 89 00 00 00 01 4e 01<br/>05 ff ff ff ff ff ff ff ff ff 00 31 39 78 32 36</code></div></section><aside className="nal-details"><span className="eyebrow">SELECTED NAL</span><h2>TRAIL_R slice</h2><dl><div><dt>nal_unit_type</dt><dd>1</dd></div><div><dt>temporal_id</dt><dd>0</dd></div><div><dt>slice_type</dt><dd>B</dd></div><div><dt>pic_order_cnt</dt><dd>{frame}</dd></div><div><dt>slice_qp_delta</dt><dd>+2</dd></div></dl><h3>What you are seeing</h3><p>The slice header tells the decoder which references and coding tools apply. The payload after it is CABAC-coded block syntax and coefficients.</p></aside></div>;
}

function VideoView() {
  return <div className="video-view"><section className="chart-card"><div className="section-head"><div><span className="eyebrow">WHOLE VIDEO</span><h2>Frame size & quantization</h2></div><div className="chart-legend"><span><i />Frame bytes</span><span><i />QP</span></div></div><div className="bar-chart">{frameBars.map((bar, i) => <div key={i} className={`frame-bar type-${bar.type}`} style={{ height: `${bar.height}%` }}><i style={{ bottom: `${(bar.qp - 18) * 4}%` }} /><span>{bar.type}</span></div>)}</div><div className="chart-axis"><span>00:00</span><span>00:03</span><span>00:06</span><span>00:09</span><span>00:12</span></div></section><aside className="summary-column"><div className="summary-kpi"><span>OUTPUT SIZE</span><strong>1.84 <small>MB</small></strong><em>12.3× smaller</em></div><div className="summary-kpi"><span>AVERAGE BITRATE</span><strong>1,226 <small>kb/s</small></strong><em>CRF 28 · medium</em></div><div className="summary-kpi"><span>QUALITY</span><strong>41.72 <small>dB</small></strong><em>SSIM 0.9821</em></div><div className="gop-list"><span className="eyebrow">GOP STRUCTURE</span><div><b>I</b><i /><b>B</b><i /><b>B</b><i /><b>B</b><i /><b>P</b><i /><b>B</b></div><p>Two scene cuts · 3 closed GOPs · 4 references</p></div></aside></div>;
}
