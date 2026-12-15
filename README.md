<p align="center">
  <img src="./assets/brand/loradrop-banner.png" alt="LoraDrop by Lorapok Labs" width="760" />
</p>

<h1 align="center">LoraDrop</h1>
<p align="center">
  <strong>Cute, portable cross-platform file &amp; note drop for Linux, Android, Windows &amp; macOS</strong><br/>
  A <a href="https://lorapok.tech">Lorapok Labs</a> product · Biological UI / Sensory Computing
</p>

<p align="center">
  <a href="https://loradrop.lorapok.tech">Website &amp; Downloads</a> ·
  <a href="https://loradrop.lorapok.tech/app">Use Directly (Web / Android PWA)</a> ·
  <a href="https://loradrop.lorapok.tech/about">About</a> ·
  <a href="./LICENSE">Free-Use License</a> ·
  <a href="./SECURITY.md">Security</a>
</p>

---

## Why LoraDrop?

Move **any kind of file** (photos, `.apk`, `.zip`, `.pdf`, videos, binaries, or text/links) between **Linux ↔ Android** and any browser:

- **Pick Target Device → Drag & Drop Anything**: Every connected device appears as a live bubble in the Device Radar. Select a device (or **All Devices**) and drop files or paste with `Ctrl+V`.
- **Two Modes — Local LAN or Direct Web/PWA**:
  - **Local Portable Mode (`./loradrop` / `.deb` / `.zip`)**: Zero external dependencies, streams directly over Wi-Fi with no file-size limits, offline QR pairing, optional `--pin`, and automatic mirroring into `~/Downloads/LoraDrop`.
  - **Hosted Direct PWA (`https://loradrop.lorapok.tech/app`)**: Works straight from any browser over HTTPS—installable on Android as a PWA with Web Share Target support.
- **Biological UI**: Features **Poka**, a reactive firefly mascot, Blossom / Night Firefly themes, live transfer speeds, inline media/text preview, and gentle audio chimes.

---

## Install & Run

### 1. Direct Web App & Android PWA (No Install)
Open **[https://loradrop.lorapok.tech/app](https://loradrop.lorapok.tech/app)** on Linux and Android, scan the Room QR code, and drop files immediately. On Android Chrome, tap **Add to Home Screen** to install the PWA.

### 2. Linux (`.deb` / Portable)
Download from **[loradrop.lorapok.tech/downloads](https://loradrop.lorapok.tech/downloads)** or [GitHub Releases](https://github.com/Lorapok/loradrop/releases):
```bash
sudo dpkg -i loradrop_1.0.0_all.deb
loradrop --app
```
Or run the portable bundle directly:
```bash
./loradrop --app
```

### 3. Windows / macOS Portable
Download `loradrop-1.0.0-windows-portable.zip` or `loradrop-1.0.0-macos-portable.tar.gz` (requires Node.js 18+) and run `loradrop.bat` (Windows) or `./loradrop --app` (macOS).

---

## CLI Options

| Flag | Purpose | Default |
|---|---|---|
| `--port 8080` | Change local HTTP/HTTPS port | `7474` |
| `--pin 1234` | Require a 4-digit PIN to join & drop | none |
| `--inbox /path` | Auto-save copy of files sent to the Linux host | `~/Downloads/LoraDrop` |
| `--no-host-save` | Disable auto-saving to host Downloads | enabled |
| `--https` | Generate a local self-signed TLS cert | HTTP |
| `--app` | Launch standalone Chrome/Chromium app window | off |

---

## License (Free to Use Software — Source Rights Reserved)

LoraDrop is **free to download, install, and use** for personal and commercial file transfers, with public source visibility for transparency. **No open-source code license is granted** — copying, modifying, redistributing, or reselling the source code or brand assets is not permitted without written permission from Lorapok Labs. See [LICENSE](./LICENSE), [Terms](https://loradrop.lorapok.tech/terms), and [Privacy Policy](https://loradrop.lorapok.tech/privacy).

---

## Verification

```bash
npm test
```
