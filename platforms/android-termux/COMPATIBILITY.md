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

## Current implementation and remaining work

The Android branch now starts the original Umbreld HTTP/tRPC server and the original web UI in a restricted Termux profile. It loads installed app records without starting Docker, and runtime-component apps can be supervised independently as native Termux processes, PRoot Linux-userspace processes, or QEMU processes. The app settings UI exposes component status and start/stop controls. Apps without an explicit Termux runtime manifest remain unsupported and are rejected rather than silently sent to Docker.

This is still experimental. The runtime supervisor probes whether the required PRoot, QEMU image utility and architecture-specific QEMU executables are present before marking a component supported. This is executable-presence detection, not a complete compatibility test: it does not boot a guest, validate its image, prove network reachability or measure performance. QEMU guest provisioning, console access, VM recovery after Umbreld restarts, and on-device performance testing remain incomplete. Installation and updates now use compact signed GitHub Releases rather than Git clones: the updater checks Ed25519, branch/repository identity, test attestations, SHA-256 assets, ARM64 ELF identity and a monotonic release counter, then applies the package with backup and rollback. A separate certification workflow signs the source manifest; a second workflow runs tests, cross-compiles the Android ARM64 Termux Engine and publishes the signed package. The signing environment secret and first certified package release still need owner setup before installation/update can pass verification.

1. Validate fresh package installation, server startup, app restoration and process lifecycle on the target ARM64 Android device.
2. Extend runtime capability checks beyond executable presence: validate QEMU machine/architecture support, image format/readability, storage headroom, port conflicts and a bounded guest boot smoke test before enabling a VM component.
3. Complete QEMU guest provisioning, console, networking, persistent process supervision and restart recovery.
4. Configure the `android-termux-release-signing` environment secret, issue and merge the first signed source-manifest PR, approve the package publishing workflow, and validate release installation/update/recovery.
5. Audit all native Node dependencies against Android/Bionic and verify the complete startup path on-device.

## Acceptance criteria

- A fresh Termux install can install and remove UmbrelTermux without root.
- A single command starts the supported services; another stops them cleanly.
- Status and logs explain failures in plain language.
- The original Umbrel UI is used, not a fabricated screenshot or placeholder dashboard.
- `umbrel.local` is advertised only when mDNS is verified; the displayed IP:port always works on the same LAN.
- Unsupported features are clearly labelled and never presented as working.
