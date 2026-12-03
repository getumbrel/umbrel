# Android/Termux hybrid runtime architecture

## Goal

Keep the original Umbrel UI and tRPC API while selecting an execution backend per app or machine. Android/Termux must never report a workload as running unless its backend has actually started it.

## Execution classes

1. **Native Termux** — ARM64 command-line services that can run in the Termux userspace, use supported Termux packages, and do not require Docker, systemd, privileged mounts, host networking, or unavailable Android permissions.
2. **Linux userspace compatibility** — workloads that can run inside a managed proot-style Linux rootfs. This is process/userspace compatibility, not a virtual machine and not a security boundary.
3. **Virtual machine** — a guest OS started by a supported QEMU backend. Prefer KVM only when Android exposes a usable `/dev/kvm`; otherwise QEMU TCG is software emulation and may be too slow. Do not promise VM support until the binary, storage, networking, console, lifecycle, and resource limits are tested on-device.
4. **Unsupported** — Docker/Compose workloads or privileged workloads for which no compatible backend exists. Explain the missing capability in the UI and preserve the app's data.

## Required interfaces

- `RuntimeAdapter`: probe capabilities, validate a workload, install, start, stop, restart, uninstall, report state, and collect resource usage.
- `NativeTermuxAdapter`: launch supervised Termux processes and manage their logs, environment, data directory, and ports.
- `LinuxUserspaceAdapter`: manage a dedicated rootfs and run compatible userspace services without claiming kernel isolation.
- `QemuVmAdapter`: manage guest images, QEMU process lifecycle, console, networking, and resource usage.
- `RuntimeRouter`: classify a workload from an explicit runtime declaration and select only a backend that passes validation.

## App manifest contract

Runtime selection must be explicit and deterministic **per component**, not per app. The `runtimeComponents` manifest field can declare multiple independently routed components in one app. Each component declares an ID, runtime (`native-termux`, `linux-userspace`, or `qemu-vm`), architecture, entrypoint, arguments, dependencies, and ports. The runtime planner checks each component independently; an unavailable backend marks only that component unsupported and never moves sibling components into another runtime. Do not infer that a Docker Compose app can be translated into a native Termux app merely because its image is ARM64.

## Safety and data rules

- Probe capabilities at startup and expose them through tRPC.
- Validate before download or installation; unsupported workloads must fail early with a human-readable reason.
- Never run app-provided shell scripts outside the selected runtime.
- Keep each runtime's data in a separate managed directory.
- Back up before migration between runtimes; never silently delete or convert existing app data.
- Report CPU/memory only from a valid sampler; never display NaN as a measurement.
- Do not expose host reboot, privileged mounts, host firewall changes, or host filesystem mutation to Termux workloads.

## Delivery sequence

1. Stabilize Android CPU sampling and publish accurate capability reporting.
2. Add runtime adapters and a native Termux process supervisor; connect the per-component planner to install/start/stop lifecycle.
3. Define and test a small native app package format; do not claim compatibility with the full Umbrel Docker app catalog.
4. Add a proot Linux userspace backend for compatible Linux services.
5. Prototype QEMU system emulation and test a small ARM64 guest image; advertise VM support only after boot, console, storage, networking, stop, and restart pass on the target phone.
6. Integrate runtime selection and status into the existing Umbrel app and Machines UI.

## Implemented in the Android/Termux branch

- `AppRuntimeComponentsSchema` validates per-component runtime declarations, dependencies, cycles, and QEMU boot configuration.
- `AndroidTermuxRuntimeSupervisor.plan()` checks the Termux `PATH` for PRoot, QEMU binaries and `qemu-img`, then classifies each component independently against the device architecture. `planAppRuntime()` remains the pure planning helper.
- `AndroidTermuxRuntimeSupervisor` starts and stops native Termux processes, PRoot Linux-userspace processes, and QEMU system-emulation processes. It records process state and app-local logs.
- The app lifecycle uses runtime components for install/start/stop/restart/update/uninstall on Termux and avoids Docker Compose for those apps. Docker-only apps are rejected on Termux instead of being reported as installed or started.
- The original app settings UI exposes per-component capability, process status, and start/stop controls on Termux. Components whose required runtime executable is missing are shown as unavailable and cannot be started from that screen. Unsupported hosts receive an empty runtime component list.
- Termux startup now loads installed app records and auto-starts apps that declare runtime components, without starting the Docker app environment.
- QEMU uses persistent QCOW2 disks, user-mode NAT, optional port forwarding, and a package-supplied kernel/initrd or firmware. Paths for disks are constrained to app data; boot files are constrained to the app package directory.

## Current limitations

This is an experimental process supervisor, not a complete container or virtual-machine management platform. PRoot shares Android's kernel and is not a VM or security boundary. QEMU currently starts a process with a pre-provisioned boot source; it does not download or install guest operating systems, provide an integrated console, snapshots, bridged networking, KVM acceleration detection, resource quotas, or recovery of VM processes after Umbreld itself restarts. QEMU x86_64 emulation on ARM64 uses software emulation and may be very slow.

The capability probe currently checks executable availability and the Node process architecture only. It does not validate package assets, guest boot compatibility, Android resource limits, KVM availability, or port conflicts; some unsupported configurations can still be discovered only when a component starts. A partial app start may leave independent components running while failed components are shown as failed; this is intentional for per-component independence, but apps must not assume every component is healthy just because the app-level state is ready.

The full Umbrel Docker app catalog, Docker Compose translation, OCI image execution, and libvirt-based Machines UI are not supported on Termux. CI checks on GitHub-hosted Linux are not a substitute for installation, QEMU boot, performance, storage, and lifecycle tests on the target Android phone.
