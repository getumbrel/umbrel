# UmbrelTermux compatibility assessment

This document records source-level findings from the upstream fork. It is an engineering assessment, not a claim that the full Umbrel stack runs on Android.

## Confirmed upstream architecture

- The repository root describes umbrelOS as a standalone operating system, not an application installed on an existing Linux distribution.
- `packages/os` builds OS images through Rugix and includes systemd units, initramfs configuration, NetworkManager, Docker configuration, and hardware-specific overlays.
- `packages/umbreld` is the TypeScript backend.
- `packages/ui` is the React/Vite frontend.
- `umbreld` directly imports and starts a D-Bus module.
- The D-Bus module connects to `org.freedesktop.systemd1` and listens for systemd disk-device events.
- The apps module invokes the Docker CLI and manages Docker containers, images, and networks.
- `packages/umbreld/package.json` includes native or platform-sensitive dependencies such as `better-sqlite3`, `node-pty`, `@napi-rs/blake-hash`, and a fork of `systeminformation`.

## Android/Termux implications

A Termux session is not the umbrelOS host environment. It does not provide the upstream host's systemd manager, host D-Bus system bus, Docker daemon, Linux boot process, udev, NetworkManager, or the same block-device and mount privileges. Installing Node.js and Git is only a prerequisite; it does not make those services available.

The existing OS image builder is not an Android installer. Do not run `packages/os/build.sh` on the phone as an attempted installation path.

## Adaptation strategy

### Phase 1 — safe Android runtime foundation

- Keep all Android-specific code under `platforms/android-termux/`.
- Detect Termux native execution and ARM64 before installation.
- Store application state under Termux's private home directory.
- Provide explicit start, stop, status, and diagnostic commands.
- Do not require root, modify Android system partitions, or put credentials in scripts.

### Phase 2 — backend compatibility boundary

- Introduce platform capabilities and adapters instead of pretending systemd/D-Bus exist.
- Make host-only hardware and disk discovery optional on Android.
- Define a container runtime interface. Android support must not assume Docker is available; evaluate a supported rootless/container alternative separately and test its actual Android kernel requirements.
- Gate unsupported app lifecycle operations with clear UI messages rather than reporting false success.
- Audit native npm modules on a real aarch64 Termux install before enabling the backend.

### Phase 3 — original UI and local access

- Build the existing `packages/ui` rather than replacing it with a lookalike.
- Connect it to a deliberately scoped Android-compatible backend.
- Bind to localhost by default; make LAN exposure an explicit user setting.
- Add mDNS advertisement for `umbrel.local` only after confirming Android multicast permissions and library behaviour. Always retain an IP:port fallback.

### Phase 4 — application compatibility

- Keep the original app catalogue metadata where licensing and manifests permit.
- Mark apps as compatible only after checking their images, CPU architecture, ports, storage, permissions, and runtime requirements.
- Do not promise that the full catalogue runs on Android.

## Immediate next engineering tasks

1. Build and test the original UI on Termux ARM64.
2. Inventory backend startup dependencies and split host-only modules from portable services.
3. Add automated tests for the Termux platform layer.
4. Prototype a no-root runtime and validate it on the target phone before integrating app installation.

## Acceptance criteria

- A fresh Termux install can install and remove UmbrelTermux without root.
- A single command starts the supported services; another stops them cleanly.
- Status and logs explain failures in plain language.
- The original Umbrel UI is used, not a fabricated screenshot or placeholder dashboard.
- `umbrel.local` is advertised only when mDNS is verified; the displayed IP:port always works on the same LAN.
- Unsupported features are clearly labelled and never presented as working.
