# viscodec

See HEVC compression happen. `viscodec` is a local, step-by-step visual laboratory for libx265: it connects source-level encoder events to frame overlays, stream structure, metrics, and layered explanations.

![viscodec social preview](public/og.png)

## What works

- A responsive frame lab, HEVC bitstream view, and whole-video timeline.
- Step, play, speed, scrub, overlay, and explanation controls.
- A localhost-only Node service with token-protected control and WebSocket trace streaming.
- SQLite session/event persistence under the ignored `.viscodec/` directory.
- Real x265 hooks for lookahead, frame start, rate control, CTU analysis, selected mode cost, entropy output, and loop filtering.
- A stock FFmpeg/libx265 fallback that reports genuine completed-frame progress when the patched executable is unavailable.
- Full-source HEVC output, x265 CSV statistics, and MP4 preview muxing.
- Reproducible Windows and Linux native builds from a pinned x265 submodule plus a reviewable patch.

The visualizer traces meaningful codec stages and selected block decisions. It does not claim to expose every internal function call, SIMD instruction, discarded search candidate, or CABAC bin.

## Requirements

- Node.js 22.13 or newer
- FFmpeg with `libx265`
- CMake 3.20 or newer
- A C/C++ compiler: MSYS2 GCC or Visual Studio on Windows; GCC or Clang on Linux
- NASM on x86-64

On Debian or Ubuntu:

```sh
sudo apt-get install build-essential cmake ninja-build nasm ffmpeg
```

On Windows, install Node.js, CMake, NASM, FFmpeg, and either MSYS2 MinGW-w64 GCC or Visual Studio Build Tools. Ensure their executables are on `PATH`.

## Build and run

```sh
git clone --recurse-submodules <repository-url>
cd viscodec
npm ci
npm run native:build
npm run build
npm start
```

`npm start` launches the local interface and API, generates a one-time session token, and opens the browser. Source paths, traces, outputs, and session databases remain local and are ignored by Git.

For development, run `npm run dev`. If no token is present in the page URL, the visualizer opens its built-in demonstration trace and does not permit filesystem jobs.

## Trace architecture

The app has three boundaries:

1. The patched x265 CLI emits `VISCODEC` JSON-lines events and blocks at safe checkpoints in guided mode.
2. The localhost service validates settings, prepares Y4M input with FFmpeg, controls x265, persists events, and muxes output.
3. The browser renders versioned codec-neutral events. Future codecs can implement the `CodecAdapter` contract in `shared/trace.ts`.

The x265 source is pinned as a submodule. `native/patches/x265-viscodec.patch` is applied automatically by `npm run native:build`; upstream files are not copied into this repository.

## Privacy and security

- The API binds only to `127.0.0.1` and rejects non-loopback browser origins.
- Job and WebSocket control require a random per-launch token.
- Logs replace local home paths before browser delivery.
- Media, outputs, sessions, traces, environment files, databases, and build products are ignored.
- `npm run privacy:check` scans staged files for local identities, paths, and common GitHub token formats.
- CI creates synthetic test media and never uploads local session data.

Review staged changes before publishing. A public Git repository necessarily exposes its account owner and commit author name; repository-local Git configuration should use the account's GitHub no-reply email.

## Tests

```sh
npm test
npm run native:build
node scripts/native-smoke.mjs
```

GitHub Actions runs the web build, lint/tests, patched native build, and decode smoke test on Windows and Linux. Tagged versions additionally produce archives and checksums.

## Licensing

This project is licensed under GPL-2.0-or-later. The instrumented component is based on [MulticoreWare x265](https://github.com/Multicorewareinc/x265), which is distributed under GPL v2 or later or a separate commercial license. See [LICENSE](LICENSE), [NOTICE](NOTICE), the pinned submodule, and the source patch.
