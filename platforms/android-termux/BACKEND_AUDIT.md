# Umbrel backend compatibility audit for Android/Termux

This is a source-level audit of the upstream backend at the time of this commit.
It records integration points to adapt; it does not claim those modules have
already been made Android-compatible.

## Findings

### 1. System metrics and host control
File: `packages/umbreld/source/modules/system/system.ts`

The module directly creates a Dockerode client and uses Docker container
metadata, Docker systemd cgroup paths, and host files such as
`/sys/fs/cgroup`, `/sys/block/zram0/mm_stat`, `/proc/spl/kstat/zfs/arcstats`,
`/proc/meminfo`, and `/proc/cpuinfo`. It also exposes host shutdown/reboot
operations.

Termux adaptation:
- Keep portable memory/CPU information where Android exposes it.
- Make Docker-container attribution and Linux-specific cgroup/ZFS/zram metrics
  optional and report them as unavailable, not zero or successful.
- Disable host shutdown/reboot controls on Android; an ordinary Termux process
  must not pretend it can reboot or power off Android.
- Route metrics through a platform provider so the upstream Linux provider
  remains intact.

### 2. External storage and removable devices
File: `packages/umbreld/source/modules/files/external-storage.ts`

The upstream implementation shells out to `lsblk`, discovers block-device
partitions, and manages mount/unmount operations.

Termux adaptation:
- Do not invoke `lsblk` or mount/unmount host block devices from the Android
  compatibility layer.
- Use Android/Termux-visible storage paths and explicit user-granted storage
  access only.
- Mark automatic USB/block-device mounting as unsupported unless a separately
  verified Android API integration is implemented.

### 3. Network and machine virtualization
File: `packages/umbreld/source/modules/machines/machine-network.ts`

This module describes virtual machine networking and reserved address ranges,
including Docker network address pools.

Termux adaptation:
- Do not create host bridges, virtual interfaces, or assume Docker networks.
- Keep local web access on loopback by default.
- Treat LAN discovery and multicast as optional capabilities that require
  device-level tests; retain an IP-and-port fallback.
- Exclude VM networking features from the initial Android feature set.

### 4. D-Bus, systemd, and app lifecycle
The upstream backend starts host integrations that communicate with the
systemd D-Bus API. The apps subsystem manages Docker images, containers, and
networks.

Termux adaptation:
- Do not emulate a system D-Bus or claim systemd is running.
- Keep the Android process supervisor separate from Docker/container semantics.
- Before enabling app installation, define a runtime adapter and validate
  image architecture, kernel requirements, networking, storage, and permissions.
- Unsupported app lifecycle actions must return an explicit unsupported status.

### 5. Native dependencies
File: `packages/umbreld/package.json`

The backend includes native or platform-sensitive modules (including
`better-sqlite3`, `node-pty`, and `@napi-rs/blake-hash`) and a fork of
`systeminformation`.

Termux adaptation:
- Check each dependency on a clean aarch64 Termux install.
- Separate build/install failures from runtime incompatibilities.
- Do not assume that a package compiling on Ubuntu GitHub Actions proves it
  works under Android Bionic.

## Recommended implementation order

1. Introduce a small Android platform-provider boundary for system metrics and
   host actions.
2. Make host-only storage discovery/mounting opt-out on Android.
3. Keep VM, host networking, and host power controls explicitly unsupported.
4. Verify backend imports and native dependencies on the target Termux device.
5. Only then connect the original UI to the supported backend endpoints.

## Verification status

- Findings above were confirmed by reading the referenced upstream source.
- No upstream backend behavior was changed by this audit.
- No Docker replacement or Docker fork was created.
- Runtime compatibility still requires implementation and testing on Android.
