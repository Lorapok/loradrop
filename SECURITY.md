# Security Policy

## Supported Versions

Only the latest release on `main` and the live hosted portal at [loradrop.lorapok.tech](https://loradrop.lorapok.tech) receive security updates.

| Version | Supported |
|---|---|
| `1.0.x` | Yes |

## Security Architecture

- **Local LAN Mode (`loradrop` CLI / desktop package):** Transfers travel strictly over your local network (`192.168.x.x` / `10.x.x.x`) directly to disk with no external servers involved.
- **Path Traversal & Filename Sanitization:** Uploaded filenames are normalized via `path.basename` and stripped of control/reserved characters; stored artifacts use random UUID prefixes.
- **Optional Room PIN (`--pin`):** Protects WebSocket joins, file uploads, downloads, and deletions on shared Wi-Fi networks.
- **Cloud Relay Mode (`loradrop.lorapok.tech/app`):** Rooms use isolated ephemeral room IDs with short-lived storage and automatic expiration cleanup. Avoid sending unencrypted sensitive secrets over public relays without your own encryption.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.
Email **[founder@lorapok.tech](mailto:founder@lorapok.tech)** with:
1. Affected version or URL (`loradrop` local version or `loradrop.lorapok.tech`).
2. Steps to reproduce or proof of concept.
3. Potential impact.

We acknowledge security reports within 72 hours and coordinate a fix before public disclosure.
