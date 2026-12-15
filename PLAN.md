# LoraDrop — Architecture & Product Plan

**LoraDrop** is a tiny, portable, zero-dependency cross-platform file & snippet drop utility built by **Lorapok Labs** (`lorapok.tech`) following the **Biological UI / Sensory Computing** philosophy.

## 1. Core Goal
Move **any kind of file** (photos, APKs, archives, videos, PDFs, binaries, or text snippets) effortlessly between **Linux ↔ Android** (and any browser) on the same Wi-Fi/LAN by:
1. Selecting the receiving device from a live device radar.
2. Dragging & dropping (or picking) any file(s).
3. Receiving them in real time on the chosen device with zero cloud middlemen and zero `node_modules` bloat.

## 2. Architecture
- **Portable Host Server (`server.mjs`)**:
  - Pure Node.js (`>= 18`, zero external npm packages) using built-in `node:http`, `node:fs`, `node:crypto`, `node:os`, `node:path`.
  - Streams uploads directly to disk (`./data/transfers`) and serves downloads with `Range` support, handling large files without buffering them in memory.
  - Optional direct host-save mirror (`~/Downloads/LoraDrop` or `--inbox <dir>`) when the Linux host receives a file.
  - Optional 4-digit pairing PIN (`--pin 1234`) for shared networks.
- **Real-Time Device & Transfer Bus (`lib/ws.mjs`)**:
  - Zero-dependency RFC 6455 WebSocket server for instant peer discovery, inline device renaming, live transfer notifications, and text/clipboard drops.
- **Offline QR Pairing (`lib/qr.mjs`)**:
  - Pure-JS QR code SVG generator (Byte mode, ECC Level M) so Android phones can scan the Linux screen and join immediately without external internet/CDNs.
- **Cute Biological UI & PWA (`public/`)**:
  - Warm, tactile organic design featuring **Poka** (a reactive SVG firefly mascot that wakes up on drag-over and celebrates completed drops).
  - Installable **PWA** (`manifest.webmanifest` + `sw.js`) with `share_target` support (available when served over `localhost` or `--https` / secure origin on Android).
- **Portable Launchers**:
  - `./loradrop` (Linux/macOS shell launcher, supports `--app` to open a standalone Chrome app window).
  - `loradrop.bat` (Windows launcher).

## 3. Milestones
1. Core server, RFC 6455 WebSocket relay, streaming upload/download API, and QR SVG generator.
2. Cute Biological UI frontend with device radar, Poka mascot, drag-and-drop nest, live progress bars, inbox/outbox cards, sound effects toggle, and PWA assets.
3. Portable CLI launchers (`loradrop`, `loradrop.bat`), optional self-signed HTTPS support for Android PWA install, and documentation.
4. Automated `node --test` integration suite verifying pairing, targeted delivery, streaming uploads, path traversal guards, QR generation, and PWA endpoints.
